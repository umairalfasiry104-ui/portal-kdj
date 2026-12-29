import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONFIRMATION_PHRASE = 'HAPUS PERMANEN';
const STORAGE_BUCKET_ALLOWLIST = new Set(['berkas_kdj']);

function fail(message, status, code, extra = {}) {
  return NextResponse.json({ success: false, code, message, ...extra }, {
    status,
    headers: { 'Cache-Control': 'no-store' }
  });
}

async function authorize(req) {
  const auth = await requireAdminSession(req);
  if (!auth.authorized) return { ok: false, response: auth.response };
  if (auth.admin?.role !== 'Super Admin'
      || auth.admin?.is_active !== true
      || auth.admin?.disabled_at) {
    return {
      ok: false,
      response: fail('Aksi ini hanya dapat dilakukan Super Admin aktif.', 403, 'MANUAL_DELETE_FORBIDDEN')
    };
  }
  return { ok: true, admin: auth.admin };
}

async function getPendaftarId(context) {
  const params = await context.params;
  const id = String(params?.pendaftarId || '');
  return UUID_PATTERN.test(id) ? id : null;
}

function mapRpcError(error) {
  if (error?.code === '42501') return fail('Aksi ditolak oleh otorisasi Super Admin.', 403, 'MANUAL_DELETE_FORBIDDEN');
  if (error?.code === '22023') return fail('Alasan atau frasa konfirmasi tidak memenuhi ketentuan.', 400, 'INVALID_MANUAL_DELETE_CONFIRMATION');
  if (error?.code === 'P0002') return fail('Data pendaftar tidak ditemukan.', 404, 'PENDAFTAR_NOT_FOUND');
  return null;
}

export async function GET(req, context) {
  const auth = await authorize(req);
  if (!auth.ok) return auth.response;
  const pendaftarId = await getPendaftarId(context);
  if (!pendaftarId) return fail('ID pendaftar tidak valid.', 400, 'INVALID_PENDAFTAR_ID');

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('kdj_admin_preview_manual_delete_pendaftar', {
      p_actor_admin_id: auth.admin.id,
      p_pendaftar_id: pendaftarId
    });
    if (error) {
      const mapped = mapRpcError(error);
      if (mapped) return mapped;
      throw error;
    }
    return NextResponse.json({
      success: true,
      eligible: data?.eligible === true,
      status: data?.eligible === true ? 'ELIGIBLE' : 'BLOCKED',
      status_pendaftaran: data?.status_pendaftaran ?? null,
      age_days: Number(data?.age_days || 0),
      is_strict_empty: data?.is_strict_empty === true,
      blockers: Array.isArray(data?.blockers) ? data.blockers : [],
      will_delete_counts: data?.will_delete_counts && typeof data.will_delete_counts === 'object'
        ? data.will_delete_counts
        : {},
      storage_file_count: Number(data?.storage_file_count || 0)
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[-] Manual applicant-delete preview failed:', error?.code || 'MANUAL_DELETE_PREVIEW_FAILED');
    return fail('Pre-check Hapus Permanen gagal dimuat.', 500, 'MANUAL_DELETE_PREVIEW_FAILED');
  }
}

export async function POST(req, context) {
  const auth = await authorize(req);
  if (!auth.ok) return auth.response;
  const pendaftarId = await getPendaftarId(context);
  if (!pendaftarId) return fail('ID pendaftar tidak valid.', 400, 'INVALID_PENDAFTAR_ID');

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return fail('Payload penghapusan tidak valid.', 400, 'INVALID_MANUAL_DELETE_PAYLOAD');
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 10 || reason.length > 500) {
    return fail('Alasan penghapusan wajib 10–500 karakter.', 400, 'INVALID_MANUAL_DELETE_REASON');
  }
  if (body.confirmation !== CONFIRMATION_PHRASE) {
    return fail('Ketik tepat "HAPUS PERMANEN" untuk mengonfirmasi.', 400, 'MANUAL_DELETE_CONFIRMATION_REQUIRED');
  }
  if (body.include_wa_schedules !== undefined && typeof body.include_wa_schedules !== 'boolean') {
    return fail('Pilihan penghapusan jadwal WhatsApp tidak valid.', 400, 'INVALID_WA_SCHEDULE_OPTION');
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('kdj_admin_manual_delete_pendaftar', {
      p_actor_admin_id: auth.admin.id,
      p_pendaftar_id: pendaftarId,
      p_reason: reason,
      p_confirmation_phrase: CONFIRMATION_PHRASE,
      p_include_wa_schedules: body.include_wa_schedules === true
    });
    if (error) {
      const mapped = mapRpcError(error);
      if (mapped) return mapped;
      throw error;
    }

    if (data?.status === 'BLOCKED') {
      return fail('Data memiliki LEGAL_HOLD atau histori finansial. Gunakan Arsipkan; histori finansial dan dokumen akan tetap utuh.', 409, 'MANUAL_DELETE_BLOCKED', {
        blockers: Array.isArray(data.blockers) ? data.blockers : [],
        archive_path: '/admin/arsip'
      });
    }
    if (data?.status === 'NOT_FOUND') {
      return fail('Data pendaftar tidak ditemukan.', 404, 'PENDAFTAR_NOT_FOUND');
    }
    if (data?.status !== 'DELETED' || data?.success !== true) {
      return fail('Hasil penghapusan tidak dapat dipastikan.', 500, 'MANUAL_DELETE_RESULT_INVALID');
    }

    // Storage object paths are handled after the database commit and never
    // exposed to the browser or emitted in logs.
    const storageTargets = Array.isArray(data.storage_targets) ? data.storage_targets : [];
    const expectedStorageFileCount = Number(data.storage_file_count || storageTargets.length);
    let storageCleanupFailedCount = Math.max(0, expectedStorageFileCount - storageTargets.length);
    for (const bucket of STORAGE_BUCKET_ALLOWLIST) {
      const paths = storageTargets
        .filter((target) => target?.bucket === bucket
          && typeof target.path === 'string'
          && target.path.trim()
          && !target.path.startsWith('/')
          && !target.path.includes('?'))
        .map((target) => target.path);
      if (paths.length === 0) continue;
      try {
        const { error: storageError } = await supabase.storage.from(bucket).remove(paths);
        if (storageError) storageCleanupFailedCount += paths.length;
      } catch {
        storageCleanupFailedCount += paths.length;
      }
    }
    storageCleanupFailedCount += storageTargets.filter((target) => (
      !STORAGE_BUCKET_ALLOWLIST.has(target?.bucket)
      || typeof target?.path !== 'string'
      || !target.path.trim()
      || target.path.startsWith('/')
      || target.path.includes('?')
    )).length;

    return NextResponse.json({
      success: true,
      status: 'DELETED',
      age_days: Number(data.age_days || 0),
      deleted_counts: data.deleted_counts && typeof data.deleted_counts === 'object' ? data.deleted_counts : {},
      storage_cleanup_failed_count: storageCleanupFailedCount
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[-] Manual applicant-delete failed:', error?.code || 'MANUAL_DELETE_FAILED');
    return fail('Hapus Permanen gagal diproses.', 500, 'MANUAL_DELETE_FAILED');
  }
}
