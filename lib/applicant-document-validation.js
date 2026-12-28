// Shared applicant-document validation used by browser and server routes.
export const MAX_APPLICANT_DOCUMENT_SIZE_BYTES = 5 * 1024 * 1024;

export const APPLICANT_DOCUMENT_MIME_EXTENSIONS = Object.freeze({
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png'
});

export function validateApplicantDocumentMetadata(file) {
  if (!file || typeof file.size !== 'number' || file.size < 1) {
    return { ok: false, code: 'FILE_EMPTY', message: 'File kosong atau tidak valid.' };
  }
  if (file.size > MAX_APPLICANT_DOCUMENT_SIZE_BYTES) {
    return { ok: false, code: 'FILE_TOO_LARGE', message: 'Ukuran file maksimal 5 MB.' };
  }
  if (!Object.prototype.hasOwnProperty.call(APPLICANT_DOCUMENT_MIME_EXTENSIONS, file.type)) {
    return { ok: false, code: 'FILE_MIME_NOT_ALLOWED', message: 'Format file harus PDF, JPEG, atau PNG.' };
  }
  return { ok: true, extension: APPLICANT_DOCUMENT_MIME_EXTENSIONS[file.type] };
}

export function hasApplicantDocumentMagicBytes(bytes, mimeType) {
  if (!bytes || typeof bytes.length !== 'number') return false;
  const value = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (mimeType === 'application/pdf') {
    return value.length >= 5
      && value[0] === 0x25 && value[1] === 0x50
      && value[2] === 0x44 && value[3] === 0x46
      && value[4] === 0x2d;
  }
  if (mimeType === 'image/jpeg') {
    return value.length >= 3 && value[0] === 0xff && value[1] === 0xd8 && value[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return value.length >= 8
      && value[0] === 0x89 && value[1] === 0x50
      && value[2] === 0x4e && value[3] === 0x47
      && value[4] === 0x0d && value[5] === 0x0a
      && value[6] === 0x1a && value[7] === 0x0a;
  }
  return false;
}

export function normalizeApplicantDocumentType(rawType) {
  if (typeof rawType !== 'string') return '';
  const normalized = rawType.trim().toLowerCase();
  if (normalized === 'passport' || normalized === 'paspor') return 'paspor';
  return normalized;
}

export const APPLICANT_IMAGE_EXTENSIONS = Object.freeze(['jpg', 'jpeg', 'png', 'pdf']);
