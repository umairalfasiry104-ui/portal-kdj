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
    const registrationDiscount = body.registration_discount_amount_idr === undefined ? 500000 : Number(body.registration_discount_amount_idr);
    const platinumDiscount = body.platinum_extra_discount_amount_idr === undefined ? 2000000 : Number(body.platinum_extra_discount_amount_idr);
    const quotaLimit = body.quota_limit === '' || body.quota_limit === null || body.quota_limit === undefined ? null : Number(body.quota_limit);
    if (!/^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(code)) return { valid: false, message: 'Kode harus 3–40 karakter dan hanya berisi huruf, angka, garis bawah, atau tanda hubung.' };
    if (label.length > 160) return { valid: false, message: 'Label maksimal 160 karakter.' };
    if (periodMonth !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(periodMonth)) return { valid: false, message: 'Periode bulan harus berformat YYYY-MM.' };
    if (!isDate(body.valid_from) || !isDate(body.valid_until) || body.valid_until < body.valid_from) return { valid: false, message: 'Periode aktif WIB tidak valid.' };
    if (!Number.isSafeInteger(registrationDiscount) || registrationDiscount < 0 || registrationDiscount >= 2000000) return { valid: false, message: 'Potongan pendaftaran harus 0 sampai Rp1.999.999.' };
    if (!Number.isSafeInteger(platinumDiscount) || platinumDiscount < 0) return { valid: false, message: 'Potongan tambahan Platinum tidak valid.' };
    if (quotaLimit !== null && (!Number.isSafeInteger(quotaLimit) || quotaLimit <= 0)) return { valid: false, message: 'Kuota harus bilangan bulat positif atau kosong untuk tanpa batas.' };
    return { valid: true, payload: {
        code, code_type: 'GENERAL_PROMO', label: label || null, period_month: periodMonth,
        registration_discount_amount_idr: registrationDiscount,
        platinum_extra_discount_amount_idr: platinumDiscount,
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
            .select('id, code, code_type, label, period_month, registration_discount_amount_idr, platinum_extra_discount_amount_idr, valid_from, valid_until, quota_limit, quota_used, is_active, created_by_admin_id, updated_by_admin_id, created_at, updated_at')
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
        return NextResponse.json({ success: true, referral_code: data.referral_code });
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
