import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINANCE_ROLES = new Set(['Super Admin', 'Admin Keuangan']);

async function authorize(req) {
  const auth = await requireAdminSession(req);
  if (!auth.authorized) return { ok: false, response: auth.response };
  if (!FINANCE_ROLES.has(auth.admin?.role)) {
    return {
      ok: false,
      response: NextResponse.json({
        success: false, code: 'DEPARTURE_CUSTOM_PRICE_FINANCE_ROLE_REQUIRED',
        message: 'Harga paket khusus hanya dapat dilihat dan diubah oleh Super Admin atau Admin Keuangan.'
      }, { status: 403 })
    };
  }
  return { ok: true, admin: auth.admin };
}

async function loadPriceState(supabase, pendaftarId) {
  const [selectionResult, orderResult, priceHistoryResult] = await Promise.all([
    supabase.from('kdj_departure_package_selections').select('*')
      .eq('pendaftar_id', pendaftarId).maybeSingle(),
    supabase.from('kdj_departure_orders').select('id, package_kind, package_id, package_name, total_amount_idr, base_amount_idr, discount_amount_idr, paid_amount_idr, is_locked, order_lifecycle_status')
      .eq('pendaftar_id', pendaftarId).eq('order_lifecycle_status', 'ACTIVE').maybeSingle(),
    supabase.from('kdj_departure_package_price_events')
      .select('id, previous_custom_price_idr, new_custom_price_idr, created_at')
      .eq('pendaftar_id', pendaftarId)
      .order('created_at', { ascending: false })
      .limit(50)
  ]);
  if (selectionResult.error) throw selectionResult.error;
  if (orderResult.error) throw orderResult.error;
  if (priceHistoryResult.error) throw priceHistoryResult.error;
  const selection = selectionResult.data || null;
  const order = orderResult.data || null;
  let locked = Boolean(order && (order.is_locked || Number(order.paid_amount_idr) > 0));
  if (order) {
    const [invoiceResult, installmentResult] = await Promise.all([
      supabase.from('kdj_financial_documents').select('id, status')
        .eq('departure_order_id', order.id).eq('document_type', 'INVOICE').limit(1),
      supabase.from('kdj_departure_installments').select('id')
        .eq('order_id', order.id).limit(1)
    ]);
    if (invoiceResult.error) throw invoiceResult.error;
    if (installmentResult.error) throw installmentResult.error;
    locked = locked || Boolean(invoiceResult.data?.length || installmentResult.data?.length);
  }
  const regular = selection?.selection_kind === 'REGULAR';
  const general = selection?.selection_kind === 'JURUSAN_UMUM';
  return {
    success: true,
    selection,
    order,
    selection_kind: selection?.selection_kind || order?.package_kind || null,
    regular,
    general,
    locked: locked || Boolean(order),
    custom_price_idr: selection?.custom_price_idr ?? null,
    base_amount_idr: selection?.base_amount_idr ?? order?.base_amount_idr ?? null,
    discount_amount_idr: selection?.departure_discount_amount_idr ?? order?.discount_amount_idr ?? 0,
    net_amount_idr: selection?.net_amount_idr ?? order?.total_amount_idr ?? null,
    package_name: selection?.package_name_snapshot || order?.package_name || null,
    referral_target_scope_snapshot: selection?.referral_target_scope_snapshot || null,
    referral_discount_type_snapshot: selection?.referral_discount_type_snapshot || null,
    referral_discount_value_snapshot: selection?.referral_discount_value_snapshot ?? null,
    referral_discount_apply_to_snapshot: selection?.referral_discount_apply_to_snapshot || null,
    price_history: priceHistoryResult.data || []
  };
}

export async function GET(req) {
  const auth = await authorize(req);
  if (!auth.ok) return auth.response;
  const pendaftarId = new URL(req.url).searchParams.get('pendaftar_id');
  if (!pendaftarId || !UUID_PATTERN.test(pendaftarId)) {
    return NextResponse.json({ success: false, message: 'ID pendaftar tidak valid.' }, { status: 400 });
  }
  try {
    const state = await loadPriceState(getSupabaseAdmin(), pendaftarId);
    return NextResponse.json(state, { headers: { 'Cache-Control': 'no-store, private' } });
  } catch (error) {
    console.error('[-] GET /api/admin/departure-package-price:', error?.code || 'DB_ERROR');
    return NextResponse.json({ success: false, message: 'Gagal memuat harga paket khusus.' }, { status: 500 });
  }
}

export async function POST(req) {
  const auth = await authorize(req);
  if (!auth.ok) return auth.response;
  const body = await req.json().catch(() => null);
  const pendaftarId = body?.pendaftar_id;
  const price = body?.custom_price_idr;
  if (!UUID_PATTERN.test(String(pendaftarId || '')) || !Number.isSafeInteger(price) || price <= 0) {
    return NextResponse.json({
      success: false, code: 'CUSTOM_PRICE_MUST_BE_POSITIVE_INTEGER',
      message: 'Nominal harga wajib berupa bilangan Rupiah bulat lebih besar dari Rp0.'
    }, { status: 400 });
  }
  try {
    const { data, error } = await getSupabaseAdmin().rpc('kdj_admin_set_departure_custom_price', {
      p_pendaftar_id: pendaftarId,
      p_custom_price_idr: price,
      p_actor_admin_id: auth.admin.id
    });
    if (error) {
      const status = error.code === '42501' ? 403
        : error.code === 'P0002' ? 404
          : ['22023', '23514', '22P02'].includes(error.code) ? 409 : 500;
      console.error('[-] Admin custom package price RPC failed:', error.code || 'DB_ERROR');
      return NextResponse.json({
        success: false, code: error.message || 'CUSTOM_PRICE_SAVE_FAILED',
        message: status === 403 ? 'Role Admin tidak diizinkan menyimpan harga khusus.'
          : status === 409 ? 'Harga tidak dapat disimpan karena pilihan, nilai, atau status invoice/cicilan tidak memenuhi syarat.'
            : 'Gagal menyimpan harga paket khusus.'
      }, { status });
    }
    if (data?.success !== true) {
      return NextResponse.json({ success: false, message: 'Database belum mengonfirmasi penyimpanan harga.' }, { status: 409 });
    }
    const state = await loadPriceState(getSupabaseAdmin(), pendaftarId);
    return NextResponse.json({ ...state, saved: true, invoice_result: data.invoice_result || null });
  } catch (error) {
    console.error('[-] POST /api/admin/departure-package-price:', error?.code || 'DB_ERROR');
    return NextResponse.json({ success: false, message: 'Gagal menyimpan harga paket khusus.' }, { status: 500 });
  }
}
