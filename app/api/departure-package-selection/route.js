import { NextResponse } from 'next/server';
import { getSupabaseAdmin, getUserSession } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req) {
  try {
    const session = await getUserSession(req);
    const pendaftarId = session?.sub;
    if (typeof pendaftarId !== 'string' || !UUID_PATTERN.test(pendaftarId)) {
      return NextResponse.json({ success: false, message: 'Sesi tidak valid.' }, { status: 401 });
    }

    const supabase = getSupabaseAdmin();
    const [studentResult, selectionResult, orderResult, packageResult] = await Promise.all([
      supabase.from('pendaftar')
        .select('id, pilihan_kampus, pilihan_jurusan, status_pendaftaran')
        .eq('id', pendaftarId).maybeSingle(),
      supabase.from('kdj_departure_package_selections')
        .select('*').eq('pendaftar_id', pendaftarId).maybeSingle(),
      supabase.from('kdj_departure_orders')
        .select('*').eq('pendaftar_id', pendaftarId)
        .eq('order_lifecycle_status', 'ACTIVE').maybeSingle(),
      supabase.from('kdj_departure_packages')
        .select('id, name, base_price_idr, description, includes_ticket_visa, is_platinum')
        .eq('is_active', true).order('sort_order', { ascending: true })
        .order('base_price_idr', { ascending: true })
    ]);
    for (const result of [studentResult, selectionResult, orderResult, packageResult]) {
      if (result.error) throw result.error;
    }
    if (!studentResult.data) {
      return NextResponse.json({ success: false, message: 'Data pendaftar tidak ditemukan.' }, { status: 404 });
    }

    const student = studentResult.data;
    const url = new URL(req.url);
    const campusInput = url.searchParams.get('campus');
    const majorProvided = url.searchParams.has('major');
    const majorInput = url.searchParams.get('major');
    const campus = String(url.searchParams.has('campus') ? (campusInput || '') : (student.pilihan_kampus || '')).trim();
    const major = (majorProvided ? majorInput : student.pilihan_jurusan) && String(majorProvided ? majorInput : student.pilihan_jurusan).trim()
      ? String(majorProvided ? majorInput : student.pilihan_jurusan).trim() : null;
    if (campus.length > 120 || (major && major.length > 120)) return NextResponse.json({ success: false, message: 'Pilihan pendidikan tidak valid.' }, { status: 400 });
    const isGeneral = major?.toLowerCase() === 'umum';
    const packageRows = packageResult.data || [];
    const packageIds = packageRows.map((item) => item.id);
    let eligibilityRows = [];
    if (packageIds.length) {
      const result = await supabase.from('kdj_departure_package_eligibility')
        .select('package_id, campus, major, all_majors').in('package_id', packageIds);
      if (result.error) throw result.error;
      eligibilityRows = result.data || [];
    }
    const eligibleIds = new Set(eligibilityRows.filter((rule) =>
      !isGeneral && rule.campus === campus
      && (major !== null || campus === 'Markaz Lughah (WISE University)')
      && (rule.all_majors === true || (rule.major || null) === major)
    ).map((rule) => rule.package_id));
    const packages = packageRows.filter((item) => eligibleIds.has(item.id)).map((item) => ({
      ...item,
      estimated_base_amount_idr: Number(item.base_price_idr)
    }));

    const order = orderResult.data || null;
    const selectionCurrent = Boolean(order || (selectionResult.data && selectionResult.data.campus_snapshot === campus && selectionResult.data.major_snapshot === major));
    let locked = Boolean(order);
    let lockReason = null;
    if (order) {
      const [invoiceResult, installmentResult] = await Promise.all([
        supabase.from('kdj_financial_documents').select('id, status')
          .eq('departure_order_id', order.id).eq('document_type', 'INVOICE').limit(1),
        supabase.from('kdj_departure_installments').select('id')
          .eq('order_id', order.id).limit(1)
      ]);
      if (invoiceResult.error) throw invoiceResult.error;
      if (installmentResult.error) throw installmentResult.error;
      locked = true;
      if (locked) lockReason = invoiceResult.data?.length ? 'INVOICE_ISSUED'
        : installmentResult.data?.length ? 'INSTALLMENT_EXISTS' : 'ORDER_PAID_OR_LOCKED';
    }

    let selection = selectionResult.data || null;
    if (!selection && order) {
      selection = {
        pendaftar_id: pendaftarId,
        selection_kind: order.package_kind || 'REGULAR',
        package_id: order.package_id,
        package_name_snapshot: order.package_name_snapshot || order.package_name,
        base_amount_idr: order.base_amount_idr ?? order.total_amount_idr,
        custom_price_idr: order.package_kind === 'JURUSAN_UMUM' ? order.base_amount_idr : null,
        departure_discount_amount_idr: order.discount_amount_idr || 0,
        net_amount_idr: order.total_amount_idr,
        legacy_order: true
      };
      locked = true;
      lockReason = lockReason || 'LEGACY_ORDER_EXISTS';
    }

    return NextResponse.json({
      success: true,
      campus,
      major,
      is_general_major: isGeneral,
      major_required: campus !== 'Markaz Lughah (WISE University)',
      packages,
      selection: selectionCurrent ? selection : null,
      locked,
      selection_current: selectionCurrent,
      lock_reason: lockReason,
      status_pendaftaran: student.status_pendaftaran
    }, { headers: { 'Cache-Control': 'no-store, private' } });
  } catch (error) {
    console.error('[-] GET /api/departure-package-selection:', error?.code || 'DB_ERROR');
    return NextResponse.json({ success: false, message: 'Gagal memuat pilihan paket H2.' }, { status: 500 });
  }
}
