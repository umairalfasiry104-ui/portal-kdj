import nodemailer from 'nodemailer';

const BASIC_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export function normalizeEmail(raw) {
    if (typeof raw !== 'string') return null;
    if (/[\r\n]/.test(raw)) return null;

    const email = raw.trim().toLowerCase();
    if (
        email.length < 3 ||
        email.length > 254 ||
        !BASIC_EMAIL_PATTERN.test(email)
    ) {
        return null;
    }
    return email;
}

export function isSmtpConfigured() {
    return Boolean(
        typeof process.env.SMTP_HOST === 'string' && process.env.SMTP_HOST.trim() &&
        typeof process.env.SMTP_PORT === 'string' && process.env.SMTP_PORT.trim() &&
        typeof process.env.SMTP_USER === 'string' && process.env.SMTP_USER.trim() &&
        typeof process.env.SMTP_PASS === 'string' && process.env.SMTP_PASS.length
    );
}

export async function sendOtpEmail({ to, otp, expiresMinutes = 5 }) {
    const recipient = normalizeEmail(to);
    if (!recipient || typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
        throw new Error('EMAIL_OTP_ARGUMENT_INVALID');
    }
    if (!isSmtpConfigured()) {
        throw new Error('SMTP_NOT_CONFIGURED');
    }

    const port = Number(process.env.SMTP_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('SMTP_PORT_INVALID');
    }

    const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: process.env.SMTP_SECURE
            ? process.env.SMTP_SECURE === 'true'
            : port === 465,
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS
        },
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000
    });

    const safeExpiresMinutes = Number.isFinite(Number(expiresMinutes))
        ? Math.max(1, Math.min(15, Math.floor(Number(expiresMinutes))))
        : 5;

    try {
        return await transporter.sendMail({
            from: process.env.SMTP_FROM || process.env.SMTP_USER,
            to: recipient,
            subject: 'Kode OTP Login Portal Kuliah di Jordan',
            text: [
                'Assalamu’alaikum,',
                '',
                'Gunakan kode OTP berikut untuk masuk ke Portal Kuliah di Jordan:',
                '',
                otp,
                '',
                'Kode ini berlaku selama ' + safeExpiresMinutes + ' menit.',
                'Jangan bagikan kode OTP ini kepada siapa pun, termasuk pihak yang mengaku sebagai Admin KDJ.',
                '',
                'Apabila Anda tidak meminta kode ini, abaikan email ini.',
                '',
                'Tim Kuliah di Jordan'
            ].join('\n'),
            html: [
                '<div style="font-family:Arial,sans-serif;color:#0f172a;line-height:1.6;max-width:560px;margin:0 auto">',
                '<h2 style="color:#06315b">Verifikasi Login Portal KDJ</h2>',
                '<p>Assalamu’alaikum,</p>',
                '<p>Gunakan kode OTP berikut untuk masuk ke Portal Kuliah di Jordan:</p>',
                '<div style="font-size:30px;font-weight:700;letter-spacing:8px;text-align:center;padding:18px;background:#f1f5f9;border-radius:12px;color:#06315b">',
                otp,
                '</div>',
                '<p>Kode ini berlaku selama <strong>' + safeExpiresMinutes + ' menit</strong>.</p>',
                '<p style="color:#b45309"><strong>Jangan bagikan kode OTP ini kepada siapa pun</strong>, termasuk pihak yang mengaku sebagai Admin KDJ.</p>',
                '<p>Apabila Anda tidak meminta kode ini, abaikan email ini.</p>',
                '<p>Tim Kuliah di Jordan</p>',
                '</div>'
            ].join('')
        });
    } finally {
        try {
            transporter.close();
        } catch {
            // Closing a failed SMTP connection must not leak transport details.
        }
    }
}

export async function sendFinancialDocumentEmail(
    { to, documentNumber, documentType, attachment },
    createTransport = nodemailer.createTransport
) {
    const recipient = normalizeEmail(to);
    if (!recipient) {
        const error = new Error('RECIPIENT_EMAIL_MISSING');
        error.safeCode = 'RECIPIENT_EMAIL_MISSING';
        throw error;
    }

    if (!isSmtpConfigured()) {
        const error = new Error('SMTP_CONFIG_MISSING');
        error.safeCode = 'SMTP_CONFIG_MISSING';
        throw error;
    }

    const port = Number(process.env.SMTP_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        const error = new Error('SMTP_CONFIG_MISSING');
        error.safeCode = 'SMTP_CONFIG_MISSING';
        throw error;
    }

    const safeDocumentNumber = String(documentNumber || '')
        .replace(/[^A-Z0-9_-]/gi, '-')
        .slice(0, 100);
    const documentLabel = documentType === 'INVOICE' ? 'Invoice' : 'Kuitansi';
    if (!safeDocumentNumber || !['INVOICE', 'RECEIPT'].includes(documentType)
        || !attachment || attachment.contentType !== 'application/pdf'
        || !Buffer.isBuffer(attachment.content)
        || attachment.filename !== safeDocumentNumber + '.pdf') {
        const error = new Error('DOCUMENT_NOT_DELIVERABLE');
        error.safeCode = 'DOCUMENT_NOT_DELIVERABLE';
        throw error;
    }

    let transporter;
    try {
        transporter = createTransport({
            host: process.env.SMTP_HOST,
            port,
            secure: process.env.SMTP_SECURE
                ? process.env.SMTP_SECURE === 'true'
                : port === 465,
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS
            },
            connectionTimeout: 10000,
            greetingTimeout: 10000,
            socketTimeout: 15000
        });

        const info = await transporter.sendMail({
            from: process.env.SMTP_FROM || process.env.SMTP_USER,
            to: recipient,
            subject: documentLabel + ' Kuliah di Jordan - ' + safeDocumentNumber,
            text: [
                'Assalamu’alaikum,',
                '',
                'Bersama email ini kami sampaikan dokumen keuangan resmi dari Kuliah di Jordan.',
                'Terlampir ' + documentLabel.toLowerCase() + ' dalam format PDF.',
                '',
                'Mohon simpan dokumen ini sebagai arsip pembayaran Anda.',
                'Apabila terdapat pertanyaan, silakan menghubungi Admin Kuliah di Jordan melalui kanal layanan resmi.',
                '',
                'Wassalamu’alaikum warahmatullahi wabarakatuh.',
                'Tim Kuliah di Jordan'
            ].join('\n'),
            html: [
                '<div style="font-family:Arial,sans-serif;color:#0f172a;line-height:1.7;max-width:620px;margin:0 auto">',
                '<h2 style="color:#06315b">Dokumen Keuangan Kuliah di Jordan</h2>',
                '<p>Assalamu’alaikum,</p>',
                '<p>Bersama email ini kami sampaikan dokumen keuangan resmi dari Kuliah di Jordan.</p>',
                '<p>Terlampir <strong>' + documentLabel.toLowerCase() + '</strong> dalam format PDF.</p>',
                '<p>Mohon simpan dokumen ini sebagai arsip pembayaran Anda.</p>',
                '<p>Apabila terdapat pertanyaan, silakan menghubungi Admin Kuliah di Jordan melalui kanal layanan resmi.</p>',
                '<p>Wassalamu’alaikum warahmatullahi wabarakatuh.</p>',
                '<p><strong>Tim Kuliah di Jordan</strong></p>',
                '</div>'
            ].join(''),
            attachments: [{
                filename: attachment.filename,
                content: attachment.content,
                contentType: 'application/pdf'
            }]
        });

        return {
            messageId: typeof info?.messageId === 'string'
                ? info.messageId.slice(0, 255)
                : null
        };
    } catch {
        const error = new Error('SMTP_SEND_FAILED');
        error.safeCode = 'SMTP_SEND_FAILED';
        throw error;
    } finally {
        try {
            transporter?.close();
        } catch {
            // Do not emit transport details while closing a failed SMTP connection.
        }
    }
}