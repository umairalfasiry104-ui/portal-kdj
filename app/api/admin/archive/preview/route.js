import { getSupabaseAdmin } from '@/lib/security';
import {
  ARCHIVE_PREVIEW_LIMIT,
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
    return noStore({ success: false, message: 'Payload Preview Arsip tidak valid.' }, 400);
  }

  const inactiveDays = body.inactiveDays;
  const limit = body.limit === undefined ? ARCHIVE_PREVIEW_LIMIT : body.limit;
  if (!isValidArchiveInactiveDays(inactiveDays) || !isValidArchiveLimit(limit)) {
    return noStore({
      success: false,
      message: 'inactiveDays wajib berupa bilangan bulat minimal 30 dan limit harus 1–100.'
    }, 400);
  }

  try {
    const { data, error } = await getSupabaseAdmin().rpc(
      'kdj_preview_auto_archive_candidates',
      {
        p_inactive_days: inactiveDays,
        p_limit: limit
      }
    );

    if (error) return archiveRpcErrorResponse(error, 'Preview calon Auto-Archive gagal dijalankan.');
    if (data?.success !== true || !Array.isArray(data?.candidates)) {
      return noStore({
        success: false,
        message: 'RPC Preview tidak mengembalikan kontrak hasil yang diharapkan.'
      }, 502);
    }

    return noStore({ success: true, data });
  } catch (error) {
    console.error('[-] POST /api/admin/archive/preview:', error?.code || 'DB_ERROR');
    return noStore({ success: false, message: 'Preview calon Auto-Archive gagal dijalankan.' }, 500);
  }
}
