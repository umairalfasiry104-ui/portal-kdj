import { createHash, randomUUID } from 'node:crypto';
import {
    APPLICANT_DOCUMENT_MIME_EXTENSIONS,
    MAX_APPLICANT_DOCUMENT_SIZE_BYTES,
    hasApplicantDocumentMagicBytes,
    validateApplicantDocumentMetadata
} from './applicant-document-validation.js';

export const REFUND_EVIDENCE_BUCKET = 'kdj-refund-evidence';
export const REFUND_EVIDENCE_MAX_SIZE_BYTES = MAX_APPLICANT_DOCUMENT_SIZE_BYTES;
export const REFUND_EVIDENCE_SIGNED_URL_TTL_SECONDS = 120;

function digest(buffer) {
    return createHash('sha256').update(buffer).digest('hex');
}

function safeFilename(name) {
    const value = String(name || 'evidence')
        .replace(/[\\u0000-\\u001f\\u007f]/g, '')
        .replace(/[\\/\\\\]/g, '-')
        .trim()
        .slice(0, 255);
    return value || 'evidence';
}

export function validateRefundEvidenceMetadata(file) {
    const result = validateApplicantDocumentMetadata(file);
    if (!result.ok) return result;
    if (file.size > REFUND_EVIDENCE_MAX_SIZE_BYTES) {
        return { ok: false, code: 'FILE_TOO_LARGE', message: 'Ukuran bukti refund maksimal 5 MB.' };
    }
    return result;
}

export async function uploadRefundEvidence(supabase, {
    file,
    pendaftarId,
    refundRequestId,
    evidenceType
}) {
    if (!supabase?.storage?.from) throw new TypeError('Supabase Storage client is required.');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(pendaftarId || ''))
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(refundRequestId || ''))
        || !['DEDUCTION', 'TRANSFER'].includes(evidenceType)) {
        throw new TypeError('Refund evidence owner, request or evidence type is invalid.');
    }

    const validation = validateRefundEvidenceMetadata(file);
    if (!validation.ok) {
        const error = new TypeError(validation.message);
        error.code = validation.code;
        throw error;
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.length !== file.size
        || !hasApplicantDocumentMagicBytes(new Uint8Array(buffer), file.type)) {
        const error = new TypeError('Isi file tidak cocok dengan MIME type yang diizinkan.');
        error.code = 'FILE_MAGIC_BYTES_INVALID';
        throw error;
    }

    const filename = safeFilename(file.name);
    const objectPath = `${pendaftarId}/${refundRequestId}/${evidenceType}/${randomUUID()}.${APPLICANT_DOCUMENT_MIME_EXTENSIONS[file.type]}`;
    const sha256 = digest(buffer);
    const { error } = await supabase.storage
        .from(REFUND_EVIDENCE_BUCKET)
        .upload(objectPath, buffer, {
            contentType: file.type,
            cacheControl: '0',
            upsert: false
        });

    if (error) {
        throw new Error('REFUND_EVIDENCE_UPLOAD_FAILED: ' + error.message);
    }

    return {
        storagePath: objectPath,
        originalFilename: filename,
        mimeType: file.type,
        sizeBytes: buffer.length,
        sha256
    };
}

export async function createRefundEvidenceSignedUrl(supabase, objectPath) {
    if (typeof objectPath !== 'string'
        || !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/(DEDUCTION|TRANSFER)\/[0-9a-f-]{36}\.(pdf|jpg|png)$/i.test(objectPath)) {
        throw new TypeError('Refund evidence storage path is invalid.');
    }

    const { data, error } = await supabase.storage
        .from(REFUND_EVIDENCE_BUCKET)
        .createSignedUrl(objectPath, REFUND_EVIDENCE_SIGNED_URL_TTL_SECONDS);
    if (error || !data?.signedUrl) {
        throw new Error('REFUND_EVIDENCE_SIGNED_URL_FAILED');
    }
    return data.signedUrl;
}
