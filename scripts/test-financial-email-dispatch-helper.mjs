import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
    createFinancialDocumentEmailAttachment,
    sanitizeFinancialDocumentEmailError
} from '../lib/financial-document-email-dispatch.mjs';
import { sendFinancialDocumentEmail } from '../lib/email.js';

const envKeys = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
const fakePdf = Buffer.from('%PDF-1.4\n% test-only PDF bytes\n%%EOF', 'ascii');
const digest = createHash('sha256').update(fakePdf).digest('hex');

let smtpCalls = 0;
let closeCalls = 0;
let capturedMessage = null;
const fakeTransport = {
    async sendMail(message) {
        smtpCalls += 1;
        capturedMessage = message;
        return { messageId: 'test-message-id' };
    },
    close() {
        closeCalls += 1;
    }
};
const createTransport = () => fakeTransport;

try {
    process.env.SMTP_HOST = 'smtp.test.invalid';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_USER = 'test-sender@example.invalid';
    process.env.SMTP_PASS = 'test-only-placeholder';
    process.env.SMTP_FROM = 'Kuliah di Jordan <test-sender@example.invalid>';

    const attachment = createFinancialDocumentEmailAttachment(fakePdf, digest, 'INV-TEST-001');
    assert.equal(attachment.filename, 'INV-TEST-001.pdf');
    assert.equal(attachment.contentType, 'application/pdf');
    assert.equal(attachment.content, fakePdf);

    await assert.rejects(
        async () => createFinancialDocumentEmailAttachment(fakePdf, '0'.repeat(64), 'INV-TEST-001'),
        (error) => error.safeCode === 'ARTIFACT_CHECKSUM_MISMATCH'
    );
    assert.equal(smtpCalls, 0, 'A checksum mismatch must stop before transporter sendMail.');

    const sent = await sendFinancialDocumentEmail({
        to: 'student@example.invalid',
        documentNumber: 'INV-TEST-001',
        documentType: 'INVOICE',
        attachment
    }, createTransport);
    assert.deepEqual(sent, { messageId: 'test-message-id' });
    assert.equal(smtpCalls, 1);
    assert.equal(closeCalls, 1);
    assert.equal(capturedMessage.subject, 'Invoice Kuliah di Jordan - INV-TEST-001');
    assert.equal(capturedMessage.attachments.length, 1);
    assert.equal(capturedMessage.attachments[0].filename, 'INV-TEST-001.pdf');
    assert.equal(capturedMessage.attachments[0].contentType, 'application/pdf');
    assert.ok(capturedMessage.text.includes('Kuliah di Jordan'));

    let failedCloseCalls = 0;
    await assert.rejects(
        () => sendFinancialDocumentEmail({
            to: 'student@example.invalid',
            documentNumber: 'KWT-TEST-002',
            documentType: 'RECEIPT',
            attachment: createFinancialDocumentEmailAttachment(fakePdf, digest, 'KWT-TEST-002')
        }, () => ({
            async sendMail() {
                throw new Error('sensitive provider detail must not escape');
            },
            close() {
                failedCloseCalls += 1;
            }
        })),
        (error) => error.safeCode === 'SMTP_SEND_FAILED'
            && error.message === 'SMTP_SEND_FAILED'
            && !error.message.includes('sensitive')
    );
    assert.equal(failedCloseCalls, 1);

    await assert.rejects(
        () => sendFinancialDocumentEmail({
            to: null,
            documentNumber: 'INV-TEST-003',
            documentType: 'INVOICE',
            attachment
        }, createTransport),
        (error) => error.safeCode === 'RECIPIENT_EMAIL_MISSING'
    );
    assert.equal(smtpCalls, 1, 'Missing recipients must not invoke SMTP.');

    assert.equal(
        sanitizeFinancialDocumentEmailError({ safeCode: 'ARTIFACT_CHECKSUM_MISMATCH' }),
        'ARTIFACT_CHECKSUM_MISMATCH'
    );
    assert.equal(
        sanitizeFinancialDocumentEmailError({ message: 'raw SMTP password and address must never surface' }),
        'SMTP_SEND_FAILED'
    );

    console.log('[PASS] PDF SHA-256 must match before attachment can reach sendMail.');
    console.log('[PASS] Fake SMTP verifies Indonesian invoice/receipt attachment metadata and success path.');
    console.log('[PASS] SMTP failure is sanitized and transporter.close runs in finally.');
    console.log('[PASS] Missing recipient is rejected without SMTP; no live SMTP connection is created.');
} finally {
    for (const key of envKeys) delete process.env[key];
}
