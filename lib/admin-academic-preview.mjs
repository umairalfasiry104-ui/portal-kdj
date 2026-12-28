const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ACADEMIC_DOCUMENT_TYPES = new Set([
  'pasfoto',
  'paspor',
  'ijazah',
  'transkrip',
  'akta_kelahiran'
]);

export const ACADEMIC_DOCUMENT_MIME_TYPES = Object.freeze({
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png'
});

function inferMimeTypeFromPath(filePath) {
  if (typeof filePath !== 'string') return null;
  const cleanPath = filePath.split(/[?#]/, 1)[0];
  const extension = cleanPath.slice(cleanPath.lastIndexOf('.') + 1).toLowerCase();
  return ACADEMIC_DOCUMENT_MIME_TYPES[extension] || null;
}

/**
 * Viewer receives only document metadata and an internal same-origin preview route.
 * Storage object paths and signed URLs are intentionally never copied to this DTO.
 */
export function toViewerAcademicDocumentDto(document, pendaftarId) {
  return {
    id: document.id,
    jenis_dokumen: document.jenis_dokumen,
    status_dokumen: document.status_dokumen ?? null,
    created_at: document.created_at ?? null,
    updated_at: document.updated_at ?? null,
    mime_type: inferMimeTypeFromPath(document.file_path),
    preview_url:
      `/api/admin/pendaftar/${encodeURIComponent(pendaftarId)}/dokumen/${encodeURIComponent(document.id)}/preview`
  };
}

function jsonError(status, code, message) {
  return Response.json(
    { success: false, code, message },
    {
      status,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        'X-Content-Type-Options': 'nosniff'
      }
    }
  );
}

function hasViewerActionIntent(url) {
  return (
    ['download', 'print', 'export'].some((key) => url.searchParams.has(key)) ||
    url.searchParams.get('mode')?.toLowerCase() === 'attachment'
  );
}

function hasValidMagicBytes(bytes, mimeType) {
  if (mimeType === 'application/pdf') {
    return bytes.length >= 4 &&
      bytes[0] === 0x25 && bytes[1] === 0x50 &&
      bytes[2] === 0x44 && bytes[3] === 0x46;
  }

  if (mimeType === 'image/jpeg') {
    return bytes.length >= 3 &&
      bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }

  if (mimeType === 'image/png') {
    return bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 &&
      bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a &&
      bytes[6] === 0x1a && bytes[7] === 0x0a;
  }

  return false;
}

export async function createAdminAcademicPreviewResponse({
  request,
  pendaftarId,
  documentId,
  admin,
  hasAdminPermission,
  getSupabaseAdmin,
  storageBucket,
  extractStorageObjectPath
}) {
  if (!admin) {
    return jsonError(401, 'ADMIN_SESSION_REQUIRED', 'Sesi Admin tidak valid atau telah kedaluwarsa.');
  }

  if (
    typeof hasAdminPermission !== 'function' ||
    !hasAdminPermission(admin.role, 'dokumen.academic.read')
  ) {
    return jsonError(403, 'FORBIDDEN_ROLE_PERMISSION', 'Peran Admin tidak memiliki izin membaca dokumen akademik.');
  }

  if (
    typeof pendaftarId !== 'string' || !UUID_PATTERN.test(pendaftarId) ||
    typeof documentId !== 'string' || !UUID_PATTERN.test(documentId)
  ) {
    return jsonError(400, 'INVALID_DOCUMENT_REFERENCE', 'Referensi dokumen tidak valid.');
  }

  const url = new URL(request.url);
  if (admin.role === 'Admin Viewer' && hasViewerActionIntent(url)) {
    return jsonError(403, 'VIEWER_PREVIEW_ONLY', 'Admin Viewer hanya diizinkan melihat preview dokumen.');
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data: document, error: documentError } = await supabase
      .from('dokumen_pendaftar')
      .select('id, pendaftar_id, jenis_dokumen, file_path, status_dokumen')
      .eq('id', documentId)
      .eq('pendaftar_id', pendaftarId)
      .maybeSingle();

    if (documentError) {
      return jsonError(500, 'DOCUMENT_LOOKUP_FAILED', 'Dokumen tidak dapat diperiksa saat ini.');
    }

    // Filtering both IDs in the database prevents cross-applicant document IDOR.
    if (!document || !ACADEMIC_DOCUMENT_TYPES.has(document.jenis_dokumen)) {
      return jsonError(404, 'DOCUMENT_NOT_FOUND', 'Dokumen akademik tidak ditemukan.');
    }

    const objectPath = extractStorageObjectPath(document.file_path);
    if (!objectPath) {
      return jsonError(404, 'DOCUMENT_NOT_FOUND', 'Dokumen akademik tidak ditemukan.');
    }

    const { data: file, error: downloadError } = await supabase
      .storage
      .from(storageBucket)
      .download(objectPath);

    if (downloadError || !file || typeof file.stream !== 'function') {
      return jsonError(404, 'DOCUMENT_FILE_NOT_FOUND', 'File dokumen tidak ditemukan.');
    }

    const storedMimeType = typeof file.type === 'string'
      ? file.type.split(';', 1)[0].trim().toLowerCase()
      : '';
    const mimeType = storedMimeType || inferMimeTypeFromPath(document.file_path);

    if (!Object.values(ACADEMIC_DOCUMENT_MIME_TYPES).includes(mimeType)) {
      return jsonError(415, 'UNSUPPORTED_DOCUMENT_MIME', 'Format dokumen tidak diizinkan untuk preview.');
    }

    const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (!hasValidMagicBytes(signature, mimeType)) {
      return jsonError(415, 'INVALID_DOCUMENT_CONTENT', 'Isi file tidak sesuai dengan MIME dokumen yang diizinkan.');
    }

    return new Response(file.stream(), {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Disposition': 'inline',
        'Content-Length': String(file.size),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store, no-cache, must-revalidate, private',
        'X-Frame-Options': 'SAMEORIGIN',
        'Content-Security-Policy': "frame-ancestors 'self'"
      }
    });
  } catch {
    return jsonError(500, 'DOCUMENT_PREVIEW_FAILED', 'Preview dokumen gagal dimuat.');
  }
}
