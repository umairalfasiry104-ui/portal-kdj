import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
function isDate(value) {
    if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
    const date = new Date(value + 'T00:00:00.000Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
async function authorize(req) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return { ok: false, response: auth.response };
    if (auth.admin?.role !== 'Super Admin') return {
        ok: false,
        response: NextResponse.json({ success: false, code: 'REFERRAL_CODE_SUPER_ADMIN_REQUIRED', message: 'Hanya Super Admin yang dapat mengelola kode promo.' }, { status: 403 })
    };
    return { ok: true, admin: auth.admin };
}
function validate(body, action) {
    if (action === 'TOGGLE_ACTIVE') return typeof body.is_active === 'boolean'
        ? { valid: true, payload: { is_active: body.is_active, reason: body.reason || null } }
        : { valid: false, message: 'Status aktif harus ditentukan.' };
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    const label = typeof body.label === 'string' ? body.label.trim() : '';
    const periodMonth = body.period_month === '' || body.period_month === null ? null : body.period_month;
    const targetScope = body.target_scope || 'BOTH';
    const registrationType = body.registration_discount_type || 'FIXED';
    const registrationValue = body.registration_discount_value === undefined ? Number(body.registration_discount_amount_idr ?? 500000) : Number(body.registration_discount_value);
    const departureType = body.departure_discount_type || 'FIXED';
    const departureValue = body.departure_discount_value === undefined ? Number(body.platinum_extra_discount_amount_idr ?? 2000000) : Number(body.departure_discount_value);
    const departureApplyTo = body.departure_discount_apply_to || 'PLATINUM_ONLY';
    const registrationDiscount = targetScope === 'DEPARTURE_ONLY' ? 0 : Math.min(1999999, Math.round(registrationType === 'PERCENT' ? 2000000 * registrationValue / 100 : registrationValue));
    const platinumDiscount = targetScope === 'REGISTRATION_ONLY' || departureApplyTo !== 'PLATINUM_ONLY' || departureType !== 'FIXED' ? 0 : Math.round(departureValue);
    const quotaLimit = body.quota_limit === '' || body.quota_limit === null || body.quota_limit === undefined ? null : Number(body.quota_limit);
    if (!/^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(code)) return { valid: false, message: 'Kode harus 3–40 karakter dan hanya berisi huruf, angka, garis bawah, atau tanda hubung.' };
    if (label.length > 160) return { valid: false, message: 'Label maksimal 160 karakter.' };
    if (periodMonth !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(periodMonth)) return { valid: false, message: 'Periode bulan harus berformat YYYY-MM.' };
    if (!isDate(body.valid_from) || !isDate(body.valid_until) || body.valid_until < body.valid_from) return { valid: false, message: 'Periode aktif WIB tidak valid.' };
    if (!['REGISTRATION_ONLY', 'DEPARTURE_ONLY', 'BOTH'].includes(targetScope)) return { valid: false, message: 'Target diskon referral tidak valid.' };
    if (!['FIXED', 'PERCENT'].includes(registrationType) || !['FIXED', 'PERCENT'].includes(departureType)) return { valid: false, message: 'Tipe diskon referral tidak valid.' };
    if (!Number.isFinite(registrationValue) || registrationValue < 0 || (registrationType === 'PERCENT' && registrationValue > 100) || (registrationType === 'FIXED' && !Number.isSafeInteger(registrationValue))) return { valid: false, message: 'Nilai diskon pendaftaran tidak valid.' };
    if (!Number.isFinite(departureValue) || departureValue < 0 || (departureType === 'PERCENT' && departureValue > 100) || (departureType === 'FIXED' && !Number.isSafeInteger(departureValue))) return { valid: false, message: 'Nilai diskon paket tidak valid.' };
    if (!['ALL', 'PLATINUM_ONLY'].includes(departureApplyTo)) return { valid: false, message: 'Cakupan paket referral tidak valid.' };
    if (!Number.isSafeInteger(registrationDiscount) || registrationDiscount < 0 || registrationDiscount >= 2000000) return { valid: false, message: 'Potongan pendaftaran harus menyisakan tagihan positif.' };
    if (!Number.isSafeInteger(platinumDiscount) || platinumDiscount < 0) return { valid: false, message: 'Potongan tambahan Platinum tidak valid.' };
    if (quotaLimit !== null && (!Number.isSafeInteger(quotaLimit) || quotaLimit <= 0)) return { valid: false, message: 'Kuota harus bilangan bulat positif atau kosong untuk tanpa batas.' };
    return { valid: true, payload: {
        code, code_type: 'GENERAL_PROMO', label: label || null, period_month: periodMonth,
        registration_discount_amount_idr: registrationDiscount,
        platinum_extra_discount_amount_idr: platinumDiscount,
        target_scope: targetScope, registration_discount_type: registrationType,
        registration_discount_value: registrationValue, departure_discount_type: departureType,
        departure_discount_value: departureValue, departure_discount_apply_to: departureApplyTo,
        valid_from: body.valid_from, valid_until: body.valid_until, quota_limit: quotaLimit,
        ...(typeof body.is_active === 'boolean' ? { is_active: body.is_active } : {}),
        reason: typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : null
    }};
}
function rpcStatus(error) {
    if (error?.code === '42501') return 403;
    if (error?.code === 'P0002') return 404;
    if (error?.code === '23505') return 409;
    if (['22023', '23514', '22P02'].includes(error?.code)) return 400;
    return 500;
}
export async function GET(req) {
    const auth = await authorize(req);
    if (!auth.ok) return auth.response;
    try {
        const { data, error } = await getSupabaseAdmin().from('referral_codes')
            .select('id, code, code_type, label, period_month, registration_discount_amount_idr, platinum_extra_discount_amount_idr, target_scope, registration_discount_type, registration_discount_value, departure_discount_type, departure_discount_value, departure_discount_apply_to, valid_from, valid_until, quota_limit, quota_used, is_active, created_by_admin_id, updated_by_admin_id, created_at, updated_at')
            .order('created_at', { ascending: false }).limit(200);
        if (error) throw error;
        return NextResponse.json({ success: true, referral_codes: data || [] }, { headers: { 'Cache-Control': 'no-store, private' } });
    } catch (error) {
        console.error('[-] GET /api/admin/referral-codes:', error?.code || 'DB_ERROR');
        return NextResponse.json({ success: false, message: 'Gagal memuat daftar kode promo.' }, { status: 500 });
    }
}
async function save(req, action) {
    const auth = await authorize(req);
    if (!auth.ok) return auth.response;
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ success: false, message: 'Payload kode promo tidak valid.' }, { status: 400 });
    if (!['CREATE', 'UPDATE', 'TOGGLE_ACTIVE'].includes(action)) return NextResponse.json({ success: false, message: 'Aksi kode promo tidak dikenal.' }, { status: 400 });
    const codeId = body.id || null;
    if ((action === 'CREATE' && codeId !== null) || (action !== 'CREATE' && (typeof codeId !== 'string' || !UUID_PATTERN.test(codeId)))) return NextResponse.json({ success: false, message: 'ID kode promo tidak valid.' }, { status: 400 });
    const validated = validate(body, action);
    if (!validated.valid) return NextResponse.json({ success: false, message: validated.message }, { status: 400 });
    try {
        const { data, error } = await getSupabaseAdmin().rpc('kdj_admin_upsert_referral_code', {
            p_action: action, p_code_id: codeId, p_payload: validated.payload, p_actor_admin_id: auth.admin.id
        });
        if (error) {
            const status = rpcStatus(error);
            const message = error.code === '23505' ? 'Kode promo tersebut sudah digunakan.'
                : error.message?.includes('QUOTA_GUARD') ? 'Kuota tidak boleh lebih kecil dari jumlah penggunaan yang sudah tercatat.'
                    : status === 403 ? 'Hanya Super Admin yang dapat mengelola kode promo.'
                        : 'Perubahan kode promo ditolak oleh database.';
            console.error('[-] Referral code RPC failed:', action, error?.code || 'DB_ERROR');
            return NextResponse.json({ success: false, code: error.code || 'REFERRAL_CODE_RPC_FAILED', message }, { status });
        }
        if (data?.success !== true || !data?.referral_code?.id) return NextResponse.json({ success: false, message: 'Database belum mengonfirmasi perubahan kode promo.' }, { status: 409 });
        if (action !== 'TOGGLE_ACTIVE') {
            const scopeResult = await getSupabaseAdmin().rpc('kdj_admin_update_referral_code_scopes', {
                p_code_id: data.referral_code.id, p_target_scope: validated.payload.target_scope,
                p_registration_discount_type: validated.payload.registration_discount_type,
                p_registration_discount_value: validated.payload.registration_discount_value,
                p_departure_discount_type: validated.payload.departure_discount_type,
                p_departure_discount_value: validated.payload.departure_discount_value,
                p_departure_discount_apply_to: validated.payload.departure_discount_apply_to,
                p_actor_admin_id: auth.admin.id
            });
            if (scopeResult.error) {
                console.error('[-] Referral scope RPC failed:', scopeResult.error.code || 'DB_ERROR');
                return NextResponse.json({ success: false, code: scopeResult.error.code || 'REFERRAL_SCOPE_UPDATE_FAILED', message: 'Aturan diskon referral belum dapat disimpan.' }, { status: rpcStatus(scopeResult.error) });
            }
        }
        const { data: savedReferral, error: savedError } = await getSupabaseAdmin().from('referral_codes')
            .select('*').eq('id', data.referral_code.id).single();
        if (savedError) throw savedError;
        return NextResponse.json({ success: true, referral_code: savedReferral });
    } catch (error) {
        console.error('[-] POST/PATCH /api/admin/referral-codes:', error?.code || 'DB_ERROR');
        return NextResponse.json({ success: false, message: 'Gagal menyimpan kode promo.' }, { status: 500 });
    }
}
export async function POST(req) { return save(req, 'CREATE'); }
export async function PATCH(req) {
    const body = await req.clone().json().catch(() => null);
    return save(req, body?.action === 'TOGGLE_ACTIVE' ? 'TOGGLE_ACTIVE' : 'UPDATE');
}
