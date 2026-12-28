import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { isSmtpConfigured, normalizeEmail, sendOtpEmail } from '@/lib/email';
import {
    checkSharedRateLimit,
    getClientIpAddress,
    getSupabaseAdmin,
    hashEmailOtpCode,
    hashEmailOtpIdentity,
    hashEmailOtpThrottleKey
} from '@/lib/security';

const UNCONFIGURED_MESSAGE = 'Layanan email OTP belum dikonfigurasi. Silakan hubungi Admin KDJ.';
const DELIVERY_ERROR_MESSAGE = 'Layanan email sedang mengalami gangguan. Silakan coba beberapa saat lagi.';

function rateLimitResponse(retryAfterSec) {
    const retryAfter = Math.max(1, Number(retryAfterSec) || 1);
    return NextResponse.json(
        { success: false, message: 'Terlalu banyak permintaan. Silakan coba lagi setelah beberapa saat.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
    );
}

export async function POST(req) {
    if (!isSmtpConfigured()) {
        return NextResponse.json(
            { success: false, message: UNCONFIGURED_MESSAGE },
            { status: 503 }
        );
    }

    try {
        const supabase = getSupabaseAdmin();
        const ipRateLimit = await checkSharedRateLimit(
            supabase,
            'email_otp_ip',
            getClientIpAddress(req),
            20,
            10 * 60 * 1000
        );
        if (!ipRateLimit.allowed) return rateLimitResponse(ipRateLimit.retryAfterSec);

        const body = await req.json().catch(() => null);
        const email = normalizeEmail(body?.email);
        if (!email) {
            return NextResponse.json(
                { success: false, message: 'Format email tidak valid. Periksa kembali alamat email Anda.' },
                { status: 400 }
            );
        }

        const otp = crypto.randomInt(100000, 1000000).toString();
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
        const { data: issueResult, error: issueError } = await supabase.rpc(
            'kdj_email_otp_request_atomic',
            {
                p_email: email,
                p_email_hash: hashEmailOtpIdentity(email),
                p_otp_hash: hashEmailOtpCode(email, otp),
                p_expires_at: expiresAt,
                p_throttle_key_hash: hashEmailOtpThrottleKey('email', email)
            }
        );
        if (issueError) throw issueError;

        if (issueResult?.allowed !== true) {
            return rateLimitResponse(
                issueResult?.retry_after_seconds ?? issueResult?.retry_after_sec
            );
        }

        const otpId = issueResult?.otp_id;
        if (!otpId) {
            return NextResponse.json(
                { success: false, message: 'Gagal memproses permintaan OTP.' },
                { status: 500 }
            );
        }

        try {
            await sendOtpEmail({ to: email, otp, expiresMinutes: 5 });
        } catch (deliveryError) {
            const { data: invalidation, error: invalidationError } = await supabase.rpc(
                'kdj_email_otp_invalidate',
                { p_otp_id: otpId }
            );
            if (invalidationError || invalidation?.invalidated !== true) {
                console.error(
                    '[-] Email OTP invalidation after SMTP failure failed:',
                    invalidationError?.code || 'EMAIL_OTP_INVALIDATION_FAILED'
                );
            }
            console.error('[-] Email OTP delivery failed:', deliveryError?.code || 'SMTP_SEND_ERROR');
            return NextResponse.json(
                { success: false, message: DELIVERY_ERROR_MESSAGE },
                { status: 503 }
            );
        }

        return NextResponse.json({
            success: true,
            message: 'Kode OTP 6 digit telah dikirim ke email Anda. Periksa kotak masuk atau folder Spam.'
        });
    } catch (error) {
        console.error('[-] Email OTP request failed:', error?.code || 'EMAIL_OTP_REQUEST_ERROR');
        return NextResponse.json(
            { success: false, message: 'Terjadi kesalahan internal pada layanan email OTP.' },
            { status: 500 }
        );
    }
}
