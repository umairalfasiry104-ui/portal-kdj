import nodemailer from 'nodemailer';
import { isSmtpConfigured, normalizeEmail } from './email.js';
import { buildRegistrationStatusEmailMessage } from './registration-status-email-template.mjs';

function safeEmailError(code) {
  const error = new Error(code);
  error.safeCode = code;
  return error;
}

export async function sendRegistrationStatusEmail(
  { to, applicantName, statusLabel, campus, note },
  createTransport = nodemailer.createTransport,
  { timeoutMs = 3500 } = {}
) {
  const recipient = normalizeEmail(to);
  if (!recipient) throw safeEmailError('RECIPIENT_EMAIL_MISSING');
  if (!isSmtpConfigured()) throw safeEmailError('SMTP_CONFIG_MISSING');

  const port = Number(process.env.SMTP_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw safeEmailError('SMTP_CONFIG_MISSING');
  }
  const boundedTimeout = Number.isInteger(timeoutMs)
    ? Math.max(250, Math.min(5000, timeoutMs))
    : 3500;
  const message = buildRegistrationStatusEmailMessage({ applicantName, statusLabel, campus, note });
  let transporter;
  let timeoutHandle;
  try {
    transporter = createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE
        ? process.env.SMTP_SECURE === 'true'
        : port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: boundedTimeout,
      greetingTimeout: boundedTimeout,
      socketTimeout: boundedTimeout
    });
    const sendPromise = transporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: recipient,
      ...message
    });
    const timeoutPromise = new Promise((resolve, reject) => {
      timeoutHandle = setTimeout(() => reject(safeEmailError('SMTP_TIMEOUT')), boundedTimeout);
    });
    return await Promise.race([sendPromise, timeoutPromise]);
  } catch (error) {
    if (error?.safeCode === 'SMTP_TIMEOUT') throw error;
    throw safeEmailError('SMTP_SEND_FAILED');
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    try {
      transporter?.close();
    } catch {
      // Never log SMTP transport teardown details.
    }
  }
}
