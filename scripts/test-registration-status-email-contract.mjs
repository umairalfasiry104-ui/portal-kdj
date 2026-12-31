import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRegistrationStatusEmailMessage, getRegistrationStatusEmailLabel } from '../lib/registration-status-email-template.mjs';
import { sendRegistrationStatusEmailSafely } from '../lib/registration-status-notification.mjs';
import { selectReadyFinancialDocumentEmailItems } from '../lib/financial-document-email-dispatch.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n');

const adminRoute = read('app/api/admin/pendaftar/route.js');
const customerRoute = read('app/api/pendaftar/route.js');
const clientPage = read('app/page.js');
const installmentRoute = read('app/api/admin/departure-payments/review/route.js');
const dispatchRoute = read('app/api/admin/financial-documents/dispatch-email/route.js');
const dispatchHelper = read('lib/financial-document-email-dispatch.mjs');

assert.match(adminRoute, /\.select\('id, email, no_wa, nama_leads, nama_lengkap/);
assert.match(adminRoute, /registrationStatusChanged = finalStatusRegistration !== existing\.status_pendaftaran/);
assert.match(adminRoute, /paymentStatusChanged = finalStatusPayment !== existing\.status_pembayaran/);
assert.match(adminRoute, /if \(registrationStatusChanged \|\| paymentStatusChanged\)/);
assert.match(adminRoute, /sendRegistrationStatusEmailSafely/);
assert.match(adminRoute, /catch \(emailError\)/);

assert.match(customerRoute, /\.select\('id, no_wa, email, nama_lengkap/);
assert.match(customerRoute, /currentRecord\.status_pendaftaran !== responseUser\.status_pendaftaran/);
assert.match(customerRoute, /sendRegistrationStatusEmailSafely/);
assert.match(customerRoute, /catch \(emailError\)/);
const updateStart = customerRoute.indexOf('const updatePayload = {');
const updateEnd = customerRoute.indexOf('\n        };', updateStart);
assert.ok(updateStart >= 0 && updateEnd > updateStart, 'customer update payload must be present');
assert.doesNotMatch(customerRoute.slice(updateStart, updateEnd), /\bemail\s*:/,
  'customer payload must never overwrite the H1 email');

assert.match(clientPage, /id="registration-email"[\s\S]{0,350}readOnly/);
assert.match(clientPage, /value={formData\.email}/);

assert.match(installmentRoute, /callWaBotApi/);
assert.match(installmentRoute, /const recipientPhones = \[pendaftarPhone\]/);
assert.match(installmentRoute, /for \(const phone of recipientPhones\)/);
assert.match(installmentRoute, /\.select\('email'\)/);
assert.match(installmentRoute, /getRegistrationStatusEmailLabel\(notifyStatus\)/);
assert.match(installmentRoute, /sendRegistrationStatusEmailSafely/);
assert.match(installmentRoute, /catch \(emailError\)/);

assert.match(dispatchRoute, /if \(item\.has_email !== true\) return 'RECIPIENT_EMAIL_MISSING'/);
assert.match(dispatchRoute, /selectReadyFinancialDocumentEmailItems\(allItems, limit\)/);
assert.match(dispatchHelper, /item\.has_email === true/);

const eligible = selectReadyFinancialDocumentEmailItems([
  { document_id: 'wa-only', document_status: 'ISSUED', has_email: false, rendered: true, outbox_status: 'PENDING' },
  { document_id: 'email-ready', document_status: 'ISSUED', has_email: true, rendered: true, outbox_status: 'PENDING' },
  { document_id: 'no-render', document_status: 'PAID', has_email: true, rendered: false, outbox_status: 'PENDING' }
], 5);
assert.deepEqual(eligible.map((item) => item.document_id), ['email-ready'],
  'default invoice selection must prioritize only records with H1 email');
assert.equal((dispatchRoute.match(/RECIPIENT_EMAIL_MISSING/g) || []).length >= 1, true,
  'WA-only recipients remain classifiable as missing email in preview');

const htmlMessage = buildRegistrationStatusEmailMessage({
  applicantName: '<script>alert(1)</script>',
  statusLabel: '<img src=x onerror=alert(1)>',
  campus: '<b>Campus</b>',
  note: '<svg onload=alert(1)>\\nCatatan'
});
assert.ok(!htmlMessage.html.includes('<script>'));
assert.ok(!htmlMessage.html.includes('<img src=x'));
assert.ok(!htmlMessage.html.includes('<svg onload='));
assert.ok(htmlMessage.html.includes('&lt;script&gt;'));
assert.ok(htmlMessage.html.includes('&lt;img src=x'));
assert.ok(htmlMessage.html.includes('&lt;svg onload='));
assert.equal(typeof htmlMessage.text, 'string');
assert.equal(typeof htmlMessage.html, 'string');
assert.equal(getRegistrationStatusEmailLabel('CICILAN DIVERIFIKASI').length > 0, true);
assert.equal(getRegistrationStatusEmailLabel('PAKET KEBERANGKATAN LUNAS 100%').length > 0, true);
assert.equal(getRegistrationStatusEmailLabel('BUKTI CICILAN PERLU REVISI').length > 0, true);

process.env.SMTP_HOST = 'smtp.unit.test';
process.env.SMTP_PORT = '587';
process.env.SMTP_USER = 'unit@example.test';
process.env.SMTP_PASS = 'unit-test-only';
process.env.SMTP_FROM = 'unit@example.test';

const logEvents = [];
let successfulMail;
let successfulConfig;
let successfulClose = false;
const success = await sendRegistrationStatusEmailSafely({
  email: 'applicant@example.test',
  applicantName: 'Unit Applicant',
  statusLabel: 'Status diperbarui',
  note: 'Unit test'
}, {
  isSmtpConfigured: () => true,
  timeoutMs: 3500,
  createTransport: (config) => {
    successfulConfig = config;
    return {
      sendMail: async (mail) => {
        successfulMail = mail;
        return { accepted: [] };
      },
      close: () => { successfulClose = true; }
    };
  },
  logger: (event, details) => logEvents.push({ event, details })
});
assert.equal(success.sent, true);
assert.equal(successfulConfig.connectionTimeout, 3500);
assert.equal(successfulConfig.greetingTimeout, 3500);
assert.equal(successfulConfig.socketTimeout, 3500);
assert.equal(typeof successfulMail.text, 'string');
assert.equal(typeof successfulMail.html, 'string');
assert.equal(successfulClose, true);

let emptyTransportCalled = false;
const emptyEmail = await sendRegistrationStatusEmailSafely({ email: '' }, {
  createTransport: () => { emptyTransportCalled = true; },
  logger: (event, details) => logEvents.push({ event, details })
});
assert.equal(emptyEmail.code, 'RECIPIENT_EMAIL_MISSING');
assert.equal(emptyTransportCalled, false);

const failedLog = [];
const failed = await sendRegistrationStatusEmailSafely({
  email: 'applicant@example.test',
  applicantName: 'Sensitive Unit Name',
  statusLabel: 'Rejected',
  note: 'No real SMTP'
}, {
  isSmtpConfigured: () => true,
  createTransport: () => ({
    sendMail: async () => { throw new Error('unit failure containing no data to log'); },
    close: () => {}
  }),
  logger: (event, details) => failedLog.push({ event, details })
});
assert.equal(failed.sent, false);
assert.equal(failed.code, 'SMTP_SEND_FAILED');
assert.deepEqual(failedLog, [{ event: 'REGISTRATION_STATUS_EMAIL_FAILED', details: { code: 'SMTP_SEND_FAILED' } }]);
assert.ok(!JSON.stringify(failedLog).includes('applicant@example.test'));
assert.ok(!JSON.stringify(failedLog).includes('Sensitive Unit Name'));

let timeoutClosed = false;
const timeoutStart = Date.now();
const timedOut = await sendRegistrationStatusEmailSafely({
  email: 'applicant@example.test',
  applicantName: 'Unit Applicant',
  statusLabel: 'Approved'
}, {
  isSmtpConfigured: () => true,
  timeoutMs: 250,
  createTransport: () => ({
    sendMail: () => new Promise(() => {}),
    close: () => { timeoutClosed = true; }
  }),
  logger: (event, details) => logEvents.push({ event, details })
});
assert.equal(timedOut.sent, false);
assert.equal(timedOut.code, 'SMTP_TIMEOUT');
assert.equal(timeoutClosed, true);
assert.ok(Date.now() - timeoutStart < 2000, 'timeout should fail safely within a short bounded window');

assert.ok(!JSON.stringify([...logEvents, ...failedLog]).includes('unit@example.test'));
console.log('PASS registration status email contracts (mock SMTP only; no external email sent)');
