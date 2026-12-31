import { createHash } from 'node:crypto';

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function dispatchError(code) {
    const error = new Error(code);
    error.safeCode = code;
    return error;
}

export function createFinancialDocumentEmailAttachment(buffer, expectedSha256, documentNumber) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 5
        || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
        throw dispatchError('ARTIFACT_NOT_RENDERED');
    }

    if (typeof expectedSha256 !== 'string' || !SHA256_PATTERN.test(expectedSha256)) {
        throw dispatchError('ARTIFACT_CHECKSUM_MISMATCH');
    }

    const actualSha256 = createHash('sha256').update(buffer).digest('hex');
    if (actualSha256 !== expectedSha256) {
        throw dispatchError('ARTIFACT_CHECKSUM_MISMATCH');
    }

    const safeDocumentNumber = String(documentNumber || '')
        .replace(/[^A-Z0-9_-]/gi, '-')
        .slice(0, 100);
    if (!safeDocumentNumber) {
        throw dispatchError('DOCUMENT_NOT_DELIVERABLE');
    }

    return {
        filename: safeDocumentNumber + '.pdf',
        content: buffer,
        contentType: 'application/pdf'
    };
}

export function sanitizeFinancialDocumentEmailError(error) {
    const allowed = new Set([
        'RECIPIENT_EMAIL_MISSING',
        'ARTIFACT_NOT_RENDERED',
        'ARTIFACT_CHECKSUM_MISMATCH',
        'SMTP_CONFIG_MISSING',
        'SMTP_SEND_FAILED',
        'DOCUMENT_NOT_DELIVERABLE',
        'SUPERSEDED_DOCUMENT',
        'OUTBOX_FAILED',
        'DISPATCH_ALREADY_CLAIMED',
        'ALREADY_SENT',
        'DELIVERY_OUTCOME_UNKNOWN',
        'FINANCIAL_DOCUMENT_NOT_FOUND'
    ]);
    const code = String(error?.safeCode || error?.code || error?.message || '');
    return allowed.has(code) ? code : 'SMTP_SEND_FAILED';
}

export function selectReadyFinancialDocumentEmailItems(items, limit = 5) {
  const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(5, limit)) : 1;
  return (Array.isArray(items) ? items : [])
    .filter((item) => item
      && typeof item.document_id === 'string'
      && ['ISSUED', 'PAID'].includes(item.document_status)
      && item.has_email === true
      && item.rendered === true
      && !['SENT', 'FAILED', 'UNKNOWN', 'PROCESSING'].includes(item.outbox_status)
      && !item.last_error_code)
    .slice(0, safeLimit);
}
