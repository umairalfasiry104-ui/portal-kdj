import {
  getSupabaseAdmin,
  requireAdminSession,
  hasAdminPermission,
  STORAGE_BUCKET,
  extractStorageObjectPath
} from '@/lib/security';
import { createAdminAcademicPreviewResponse } from '@/lib/admin-academic-preview.mjs';

export async function GET(request, context) {
  const authCheck = await requireAdminSession(request);
  if (!authCheck.authorized) return authCheck.response;

  const { pendaftarId, documentId } = await context.params;

  return createAdminAcademicPreviewResponse({
    request,
    pendaftarId,
    documentId,
    admin: authCheck.admin,
    hasAdminPermission,
    getSupabaseAdmin,
    storageBucket: STORAGE_BUCKET,
    extractStorageObjectPath
  });
}
