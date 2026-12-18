import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession, hasAdminPermission } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function maskPhone(value) {
    const digits = String(value || '').replace(/\D/g, '');
    if (!digits) return null;
    if (digits.length < 7) return '••••';
    return digits.slice(0, 4) + '••••' + digits.slice(-3);
}

function isValidDate(value) {
    if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
    const parsed = new Date(value + 'T00:00:00.000Z');
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function schemaNotReady(error) {
    return error?.code === 'PGRST202' || error?.code === 'PGRST205' || error?.code === '42883' || error?.code === '42P01';
}

function jakartaDate() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    const day = parts.find((part) => part.type === 'day')?.value;
    return year && month && day ? year + '-' + month + '-' + day : '';
}

async function authorizeFinance(req, permission) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return { error: auth.response };
    if (!hasAdminPermission(auth.admin, permission)) {
        return {
            error: NextResponse.json(
                { success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message: 'Aksi tidak diizinkan untuk akun Admin ini.' },
                { status: 403 }
            )
        };
    }
    if (process.env.KDJ_DEPARTURE_BATCH_FEATURE_ENABLED !== 'true') {
        return {
            error: NextResponse.json(
                { success: false, code: 'DEPARTURE_FOLLOWUP_FEATURE_DISABLED', message: 'Pengelolaan H-45 belum diaktifkan pada environment ini.' },
                { status: 503 }
            )
        };
    }
    return { auth };
}

export async function GET(req) {
    const access = await authorizeFinance(req, 'pendaftar.finance.read');
    if (access.error) return access.error;

    try {
        const supabase = getSupabaseAdmin();
        const [{ data, error }, { data: exceptions, error: exceptionError }] = await Promise.all([
            supabase.rpc('kdj_admin_list_departure_h45_followups'),
            supabase
                .from('kdj_departure_h45_exceptions')
                .select('id, order_id, pendaftar_id, confirmed_departure_date, original_h45_deadline, approved_due_date, special_schedule, reason, status, approved_by, approved_role, approved_at')
                .eq('status', 'APPROVED')
                .order('approved_at', { ascending: false })
        ]);

        if (error) {
            console.error('[-] Departure follow-up read model failed:', error.code);
            if (schemaNotReady(error)) {
                return NextResponse.json(
                    { success: false, code: 'DEPARTURE_FOLLOWUP_SCHEMA_NOT_READY', message: 'Database monitoring belum tersedia. Pastikan migration gelombang sudah diterapkan.' },
                    { status: 503 }
                );
            }
            throw error;
        }

        if (exceptionError) {
            console.error('[-] Departure H-45 exception read failed:', exceptionError.code);
            if (schemaNotReady(exceptionError)) {
                return NextResponse.json(
                    { success: false, code: 'H45_EXCEPTION_SCHEMA_NOT_READY', message: 'Pengaturan pengecualian H-45 belum tersedia di database.' },
                    { status: 503 }
                );
            }
            throw exceptionError;
        }

        const exceptionByOrder = new Map();
        for (const exception of Array.isArray(exceptions) ? exceptions : []) {
            if (!exceptionByOrder.has(exception.order_id)) exceptionByOrder.set(exception.order_id, exception);
        }

        const rows = (Array.isArray(data) ? data : []).map((row) => {
            const { whatsapp, ...safeRow } = row;
            return {
                ...safeRow,
                phone_masked: maskPhone(whatsapp),
                h45_exception: exceptionByOrder.get(row.order_id) || null
            };
        });

        const determined = rows.filter((row) => row.h45_followup_determinable === true);
        const triggered = determined.filter((row) => row.h45_followup_triggered === true);
        const today = jakartaDate();

        return NextResponse.json({
            success: true,
            generated_at: new Date().toISOString(),
            summary: {
                outstanding_orders: rows.length,
                h45_followup: triggered.length,
                h30_target: determined.filter((row) => Number(row.days_until_departure) <= 30).length,
                h7_urgent: determined.filter((row) => Number(row.days_until_departure) <= 7).length,
                departure_date_pending: rows.length - determined.length,
                pending_payment_proofs: rows.reduce((sum, row) => sum + (Number(row.pending_verification_count) || 0), 0),
                active_h45_exceptions: rows.filter((row) => row.h45_exception && row.h45_exception.approved_due_date >= today).length
            },
            orders: rows
        }, {
            headers: {
                'Cache-Control': 'private, no-store, max-age=0'
            }
        });
    } catch (error) {
        console.error('[-] Error GET /api/admin/departure-followups:', error?.code, error?.message);
        return NextResponse.json(
            { success: false, message: 'Gagal memuat monitoring pelunasan.' },
            { status: 500 }
        );
    }
}

export async function POST(req) {
    const access = await authorizeFinance(req, 'pendaftar.finance.h45_exception.approve');
    if (access.error) return access.error;

    try {
        const body = await req.json();
        const action = String(body?.action || '').trim().toUpperCase();
        const orderId = String(body?.order_id || '').trim();
        const reason = String(body?.reason || '').trim();
        const specialSchedule = String(body?.special_schedule || '').trim();
        const newDueDate = body?.new_due_date;

        if (!UUID_PATTERN.test(orderId) || !['APPROVE', 'REVOKE'].includes(action) || reason.length < 5 || reason.length > 1000) {
            return NextResponse.json(
                { success: false, code: 'INVALID_H45_EXCEPTION_PAYLOAD', message: 'Data pengecualian H-45 tidak valid. Alasan wajib 5–1.000 karakter.' },
                { status: 400 }
            );
        }
        if (action === 'APPROVE' && (!isValidDate(newDueDate) || specialSchedule.length < 5 || specialSchedule.length > 1000)) {
            return NextResponse.json(
                { success: false, code: 'INVALID_H45_EXCEPTION_SCHEDULE', message: 'Tanggal baru dan jadwal khusus wajib diisi dengan benar.' },
                { status: 400 }
            );
        }

        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.rpc('kdj_admin_manage_departure_h45_exception', {
            p_order_id: orderId,
            p_actor_admin_id: access.auth.admin.id,
            p_actor_session_version: access.auth.admin.session_version,
            p_action: action,
            p_new_due_date: action === 'APPROVE' ? newDueDate : null,
            p_special_schedule: action === 'APPROVE' ? specialSchedule : null,
            p_reason: reason
        });

        if (error) {
            console.error('[-] H-45 exception mutation failed:', error.code, error.message);
            if (error.code === '42501') {
                return NextResponse.json(
                    { success: false, code: 'H45_EXCEPTION_FORBIDDEN', message: 'Pengecualian H-45 hanya dapat disetujui Admin Keuangan atau Super Admin.' },
                    { status: 403 }
                );
            }
            if (error.code === '22023' || error.code === '23514') {
                return NextResponse.json(
                    { success: false, code: error.message, message: error.message || 'Data pengecualian H-45 tidak sesuai aturan.' },
                    { status: 409 }
                );
            }
            if (schemaNotReady(error)) {
                return NextResponse.json(
                    { success: false, code: 'H45_EXCEPTION_SCHEMA_NOT_READY', message: 'Database pengecualian H-45 belum tersedia.' },
                    { status: 503 }
                );
            }
            throw error;
        }

        return NextResponse.json({ success: true, result: data }, {
            headers: {
                'Cache-Control': 'private, no-store, max-age=0'
            }
        });
    } catch (error) {
        console.error('[-] Error POST /api/admin/departure-followups:', error?.code, error?.message);
        return NextResponse.json(
            { success: false, message: 'Gagal menyimpan pengecualian H-45.' },
            { status: 500 }
        );
    }
}
