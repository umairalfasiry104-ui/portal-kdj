import { getSupabaseAdmin } from '@/lib/security';
import {
  ARCHIVE_PREVIEW_LIMIT,
  isArchiveRunConfirmed,
  isValidArchiveInactiveDays,
  isValidArchiveLimit
} from '@/lib/archive-contract.mjs';
import {
  archiveRpcErrorResponse,
  authorizeArchiveRequest,
  noStore
} from '../_shared';

export async function POST(req) {
  const auth = await authorizeArchiveRequest(req, { mutation: true });
  if (!auth.authorized) return auth.response;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return noStore({ success: false, message: 'Payload eksekusi Auto-Archive tidak valid.' }, 400);
  }

  const inactiveDays = body.inactiveDays;
  const limit = body.limit === undefined ? ARCHIVE_PREVIEW_LIMIT : body.limit;
  if (
    !isArchiveRunConfirmed(body)
    || !isValidArchiveInactiveDays(inactiveDays)
    || !isValidArchiveLimit(limit)
  ) {
    return noStore({
      success: false,
      message: 'Konfirmasi eksplisit wajib diberikan; inactiveDays minimal 30 dan limit harus 1–100.'
    }, 400);
  }

  try {
    const { data, error } = await getSupabaseAdmin().rpc('kdj_run_auto_archive', {
      p_inactive_days: inactiveDays,
      p_limit: limit,
      p_actor_admin_id: auth.admin.id,
      p_actor_role: auth.admin.role,
      p_reason: 'Auto-Archive whitelist dijalankan manual oleh Super Admin melalui Portal Admin.'
    });

    if (error) return archiveRpcErrorResponse(error, 'Eksekusi Auto-Archive ditolak oleh database.');
    if (data?.success !== true || !Number.isSafeInteger(Number(data?.archived_count))) {
      return noStore({
        success: false,
        message: 'RPC Auto-Archive tidak mengembalikan ringkasan hasil yang diharapkan.'
      }, 502);
    }

    return noStore({
      success: true,
      archived_count: Number(data.archived_count),
      archive_source: data.archive_source || 'MANUAL_ADMIN'
    });
  } catch (error) {
    console.error('[-] POST /api/admin/archive/run:', error?.code || 'DB_ERROR');
    return noStore({ success: false, message: 'Eksekusi Auto-Archive gagal dijalankan.' }, 500);
  }
}
