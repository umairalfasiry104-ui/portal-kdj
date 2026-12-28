import { getSupabaseAdmin } from '@/lib/security';
import {
  isValidArchivePendaftarId,
  isValidArchiveReason
} from '@/lib/archive-contract.mjs';
import {
  archiveRpcErrorResponse,
  authorizeArchiveRequest,
  noStore
} from '../../_shared';

export async function POST(req, context) {
  const auth = await authorizeArchiveRequest(req, { mutation: true });
  if (!auth.authorized) return auth.response;

  const params = await context.params;
  const pendaftarId = params?.id;
  if (!isValidArchivePendaftarId(pendaftarId)) {
    return noStore({ success: false, message: 'ID pendaftar arsip tidak valid.' }, 400);
  }

  const body = await req.json().catch(() => null);
  if (
    !body
    || typeof body !== 'object'
    || Array.isArray(body)
    || !isValidArchiveReason(body.reason)
  ) {
    return noStore({
      success: false,
      message: 'Alasan Restore wajib berupa teks minimal 3 karakter dan maksimal 1.000 karakter.'
    }, 400);
  }

  try {
    const { data, error } = await getSupabaseAdmin().rpc(
      'kdj_admin_restore_archived_pendaftar',
      {
        p_pendaftar_id: pendaftarId,
        p_actor_admin_id: auth.admin.id,
        p_actor_role: auth.admin.role,
        p_reason: body.reason.trim()
      }
    );

    if (error) return archiveRpcErrorResponse(error, 'Restore akun terarsip gagal diproses.');
    if (data?.success !== true || data?.pendaftar_id !== pendaftarId) {
      return noStore({
        success: false,
        message: 'RPC Restore tidak mengonfirmasi pemulihan akun.'
      }, 409);
    }

    return noStore({
      success: true,
      pendaftar_id: data.pendaftar_id,
      restored_at: data.restored_at
    });
  } catch (error) {
    console.error('[-] POST /api/admin/archive/[id]/restore:', error?.code || 'DB_ERROR');
    return noStore({ success: false, message: 'Restore akun terarsip gagal diproses.' }, 500);
  }
}
