import { isSmtpConfigured, normalizeEmail } from './email.js';
import { sendRegistrationStatusEmail } from './registration-status-email-smtp.mjs';

const SAFE_ERROR_CODES = new Set([
  'RECIPIENT_EMAIL_MISSING', 'SMTP_CONFIG_MISSING', 'SMTP_TIMEOUT', 'SMTP_SEND_FAILED'
]);

function report(logger, event, code) {
  logger(event, { code });
}

export async function sendRegistrationStatusEmailSafely(payload = {}, dependencies = {}) {
  const logger = typeof dependencies.logger === 'function'
    ? dependencies.logger
    : (event, details) => console.error(event, JSON.stringify(details));
  const recipient = normalizeEmail(payload.email);
  if (!recipient) {
    report(logger, 'REGISTRATION_STATUS_EMAIL_SKIPPED', 'RECIPIENT_EMAIL_MISSING');
    return { sent: false, code: 'RECIPIENT_EMAIL_MISSING' };
  }

  try {
    const smtpCheck = typeof dependencies.isSmtpConfigured === 'function'
      ? dependencies.isSmtpConfigured
      : isSmtpConfigured;
    if (!smtpCheck()) {
      report(logger, 'REGISTRATION_STATUS_EMAIL_SKIPPED', 'SMTP_CONFIG_MISSING');
      return { sent: false, code: 'SMTP_CONFIG_MISSING' };
    }
    const sendEmail = typeof dependencies.sendEmail === 'function'
      ? dependencies.sendEmail
      : (message) => sendRegistrationStatusEmail(
        message,
        dependencies.createTransport,
        { timeoutMs: dependencies.timeoutMs ?? 3500 }
      );
    await sendEmail({
      to: recipient,
      applicantName: payload.applicantName,
      statusLabel: payload.statusLabel,
      campus: payload.campus,
      note: payload.note
    });
    return { sent: true, code: null };
  } catch (error) {
    const code = SAFE_ERROR_CODES.has(error?.safeCode) ? error.safeCode : 'SMTP_SEND_FAILED';
    report(logger, 'REGISTRATION_STATUS_EMAIL_FAILED', code);
    return { sent: false, code };
  }
}
