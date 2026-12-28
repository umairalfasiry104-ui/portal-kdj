import { NextResponse } from 'next/server';
import { hasAdminPermission, requireAdminSession } from '@/lib/security';
import { isSameOriginRequest } from '@/lib/archive-contract.mjs';

export function noStore(body, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store, private, max-age=0',
      Pragma: 'no-cache'
    }
  });
}

export async function authorizeArchiveRequest(req, { mutation = false } = {}) {
  if (mutation && !isSameOriginRequest(req)) {
    return {
      authorized: false,
      response: noStore({
        success: false,
        code: 'SAME_ORIGIN_REQUIRED',
        message: 'Permintaan harus berasal dari origin Portal yang sama.'
      }, 403)
    };
  }

  const auth = await requireAdminSession(req);
  if (!auth.authorized) return auth;

  if (
    auth.admin?.role !== 'Super Admin'
    || !hasAdminPermission(auth.admin, 'archive.manage')
  ) {
    return {
      authorized: false,
      response: noStore({
        success: false,
        code: 'ARCHIVE_SUPER_ADMIN_REQUIRED',
        message: 'Modul Arsip hanya dapat diakses oleh Super Admin.'
      }, 403)
    };
  }

  return { authorized: true, admin: auth.admin };
}

export function archiveRpcErrorResponse(error, fallbackMessage) {
  const code = error?.code || 'ARCHIVE_RPC_FAILED';
  const status = code === '42501' ? 403
    : code === 'P0002' ? 404
      : code === '22023' || code === '22P02' ? 400
        : code === 'PGRST202' || code === '42883' ? 503
          : 500;
  const message = code === '42501'
    ? 'Database menolak aksi arsip. Pastikan sesi Super Admin masih aktif.'
    : code === 'P0002'
      ? 'Akun terarsip tidak ditemukan atau sudah dipulihkan.'
      : code === '22023' || code === '22P02'
        ? 'Parameter arsip tidak valid. Periksa kembali hari, batas data, ID, dan alasan.'
        : code === 'PGRST202' || code === '42883'
          ? 'RPC arsip belum tersedia. Pastikan migrasi #17 sudah diterapkan pada database tujuan.'
          : fallbackMessage;

  return noStore({ success: false, code, message }, status);
}
