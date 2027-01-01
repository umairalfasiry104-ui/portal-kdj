import { NextResponse } from 'next/server';
import { checkSharedRateLimit, getSupabaseAdmin } from '@/lib/security';

function jakartaTodayIso() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return values.year + '-' + values.month + '-' + values.day;
}
function invalid(code, message, status = 400) {
    return NextResponse.json({ valid: false, code, message }, { status, headers: { 'Cache-Control': 'no-store' } });
}
export async function POST(req) {
    try {
        const body = await req.json().catch(() => null);
        const code = typeof body?.code === 'string' ? body.code.trim().toUpperCase() : '';
        if (!code || !/^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(code)) return invalid('REFERRAL_CODE_INVALID', 'Masukkan kode promo yang valid.');
        const forwarded = req.headers.get('x-forwarded-for') || '';
        const ip = forwarded.split(',').map((value) => value.trim()).filter(Boolean).at(-1) || req.headers.get('x-real-ip') || 'unknown';
        const supabase = getSupabaseAdmin();
        const limit = await checkSharedRateLimit(supabase, 'referral-code-validation-ip', ip, 12, 10 * 60 * 1000);
        if (!limit.allowed) return NextResponse.json({
            valid: false, code: 'RATE_LIMITED', message: 'Terlalu banyak percobaan. Silakan coba kembali beberapa saat lagi.'
        }, { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(limit.retryAfterSec || 60) } });
        const { data: referral, error } = await supabase.from('referral_codes')
            .select('code, registration_discount_amount_idr, platinum_extra_discount_amount_idr, target_scope, registration_discount_type, registration_discount_value, departure_discount_type, departure_discount_value, departure_discount_apply_to, valid_from, valid_until, is_active, quota_limit, quota_used')
            .eq('code', code).maybeSingle();
        if (error) throw error;
        if (!referral) return invalid('REFERRAL_CODE_INVALID', 'Kode promo tidak ditemukan.');
        if (!referral.is_active) return invalid('REFERRAL_CODE_INACTIVE', 'Kode promo sedang tidak aktif.');
        const today = jakartaTodayIso();
        if (today < referral.valid_from || today > referral.valid_until) return invalid('REFERRAL_CODE_EXPIRED', 'Kode promo belum berlaku atau sudah kedaluwarsa.');
        if (referral.quota_limit !== null && Number(referral.quota_used) >= Number(referral.quota_limit)) return invalid('REFERRAL_CODE_QUOTA_EXHAUSTED', 'Kuota kode promo sudah habis.');
        return NextResponse.json({
            valid: true,
            code: referral.code,
            registration_discount_amount_idr: ['REGISTRATION_ONLY', 'BOTH'].includes(referral.target_scope) ? Math.min(1999999, Math.round(referral.registration_discount_type === 'PERCENT' ? 2000000 * Number(referral.registration_discount_value) / 100 : Number(referral.registration_discount_value))) : 0,
            platinum_extra_discount_amount_idr: Number(referral.platinum_extra_discount_amount_idr) || 0,
            target_scope: referral.target_scope,
            registration_discount_type: referral.registration_discount_type,
            registration_discount_value: Number(referral.registration_discount_value),
            departure_discount_type: referral.departure_discount_type,
            departure_discount_value: Number(referral.departure_discount_value),
            departure_discount_apply_to: referral.departure_discount_apply_to
        }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        console.error('[-] POST /api/referral-codes/validate:', error?.code || 'DB_ERROR');
        return NextResponse.json({
            valid: false, code: 'REFERRAL_CODE_VALIDATION_UNAVAILABLE',
            message: 'Validasi kode promo belum tersedia. Coba kembali atau lanjut tanpa kode.'
        }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
}
