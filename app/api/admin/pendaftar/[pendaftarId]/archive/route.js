import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message, status, code) {
  return NextResponse.json({ success: false, code, message }, {
    status,
    headers: { 'Cache-Control': 'no-store' }
  });
}

export async function POST(req, context) {
  const auth = await requireAdminSession(req);
  if (!auth.authorized) return auth.response;
  if (auth.admin?.role !== 'Super Admin'
      || auth.admin?.is_active !== true
      || auth.admin?.disabled_at) {
    return fail('Arsip manual hanya dapat dilakukan Super Admin aktif.', 403, 'MANUAL_ARCHIVE_FORBIDDEN');
  }

  try {
    const params = await context.params;
    const pendaftarId = String(params?.pendaftarId || '');
    if (!UUID_PATTERN.test(pendaftarId)) {
      return fail('ID pendaftar tidak valid.', 400, 'INVALID_PENDAFTAR_ID');
    }
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return fail('Payload arsip tidak valid.', 400, 'INVALID_MANUAL_ARCHIVE_PAYLOAD');
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 10 || reason.length > 500) {
      return fail('Alasan arsip wajib 10–500 karakter.', 400, 'INVALID_MANUAL_ARCHIVE_REASON');
    }

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('kdj_admin_manual_archive_pendaftar', {
      p_actor_admin_id: auth.admin.id,
      p_pendaftar_id: pendaftarId,
      p_reason: reason
    });
    if (error) {
      if (error.code === '42501') return fail('Aksi ditolak oleh otorisasi Super Admin.', 403, 'MANUAL_ARCHIVE_FORBIDDEN');
      if (error.code === '22023') return fail('Alasan arsip tidak valid.', 400, 'INVALID_MANUAL_ARCHIVE_REASON');
      throw error;
    }
    if (data?.status === 'NOT_FOUND') return fail('Data pendaftar tidak ditemukan.', 404, 'PENDAFTAR_NOT_FOUND');
    if (data?.status === 'ALREADY_ARCHIVED') return fail('Akun sudah berada di arsip.', 409, 'PENDAFTAR_ALREADY_ARCHIVED');
    if (data?.success !== true || data?.status !== 'ARCHIVED') {
      return fail('Hasil pengarsipan tidak dapat dipastikan.', 500, 'MANUAL_ARCHIVE_RESULT_INVALID');
    }

    return NextResponse.json({
      success: true,
      status: 'ARCHIVED',
      archive_source: 'MANUAL_ADMIN',
      message: 'Akun diarsipkan. Histori finansial dan dokumen tetap utuh dan akun dapat dipulihkan di /admin/arsip.'
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[-] Manual applicant-archive failed:', error?.code || 'MANUAL_ARCHIVE_FAILED');
    return fail('Arsip manual gagal diproses.', 500, 'MANUAL_ARCHIVE_FAILED');
  }
}
