import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession, hasAdminPermission } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(value) {
    if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function todayJakarta() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return values.year && values.month && values.day
        ? `${values.year}-${values.month}-${values.day}`
        : null;
}

async function authorize(req, requiredPermission) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return { ok: false, response: auth.response };
    if (!hasAdminPermission(auth.admin, requiredPermission)) {
        return {
            ok: false,
            response: NextResponse.json(
                { success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message: 'Hanya Super Admin dan Admin Keuangan yang dapat mengelola exception H-45.' },
                { status: 403 }
            )
        };
    }
    return { ok: true, admin: auth.admin };
}

function mapRpcError(error) {
    if (error?.code === '42501') return 403;
    if (error?.code === 'P0002') return 404;
    if (error?.code === '22023') return 409;
    return 500;
}

export async function GET(req) {
    const auth = await authorize(req, 'departure.payment.read');
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const orderId = searchParams.get('order_id');
    if (!UUID_PATTERN.test(String(orderId || ''))) {
        return NextResponse.json({ success: false, message: 'order_id tidak valid.' }, { status: 400 });
    }

    try {
        const supabase = getSupabaseAdmin();
        const { data: order, error: orderError } = await supabase
            .from('kdj_departure_orders')
            .select('id, departure_batch_id')
            .eq('id', orderId)
            .maybeSingle();
        if (orderError) throw orderError;
        if (!order) return NextResponse.json({ success: false, message: 'Order keberangkatan tidak ditemukan.' }, { status: 404 });

        let batch = null;
        if (order.departure_batch_id) {
            const { data, error } = await supabase
                .from('kdj_departure_batches')
                .select('status, confirmed_departure_date')
                .eq('id', order.departure_batch_id)
                .maybeSingle();
            if (error) throw error;
            batch = data || null;
        }

        const { data: exception, error: exceptionError } = await supabase
            .from('kdj_departure_h45_exceptions')
            .select('id, order_id, bound_confirmed_departure_date, exception_due_date, reason, approved_by_admin_id, approved_by_role, approved_at, status, revoked_at, invalidated_at')
            .eq('order_id', orderId)
            .order('approved_at', { ascending: false })
            .limit(1)
            .maybeSingle();
        if (exceptionError) throw exceptionError;

        let effectiveStatus = exception?.status || 'NONE';
        const today = todayJakarta();
        if (exception?.status === 'ACTIVE') {
            if (exception.bound_confirmed_departure_date !== batch?.confirmed_departure_date || batch?.status !== 'CONFIRMED') {
                effectiveStatus = 'INVALIDATED_BY_DATE_CHANGE';
            } else if (today && today > exception.exception_due_date) {
                effectiveStatus = 'EXPIRED';
            }
        }

        return NextResponse.json({
            success: true,
            order: {
                id: order.id,
                departure_batch_id: order.departure_batch_id,
                batch_status: batch?.status || null,
                confirmed_departure_date: batch?.status === 'CONFIRMED' ? batch.confirmed_departure_date : null
            },
            exception: exception ? {
                id: exception.id,
                bound_confirmed_departure_date: exception.bound_confirmed_departure_date,
                exception_due_date: exception.exception_due_date,
                reason: exception.reason,
                approved_by_admin_id: exception.approved_by_admin_id,
                approved_by_role: exception.approved_by_role,
                approved_at: exception.approved_at,
                revoked_at: exception.revoked_at,
                invalidated_at: exception.invalidated_at,
                stored_status: exception.status,
                status: effectiveStatus,
                active: effectiveStatus === 'ACTIVE'
            } : null
        });
    } catch (error) {
        console.error('[-] Error GET H-45 exception:', error?.code, error?.message);
        return NextResponse.json({ success: false, message: 'Gagal memuat exception H-45.' }, { status: 500 });
    }
}

export async function POST(req) {
    const auth = await authorize(req, 'pendaftar.finance.h45_exception.approve');
    if (!auth.ok) return auth.response;

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return NextResponse.json({ success: false, message: 'Payload exception H-45 tidak valid.' }, { status: 400 });
    }

    const orderId = body.order_id;
    const action = body.action;
    const reason = typeof body.reason === 'string'
        ? body.reason.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
        : '';

    if (!UUID_PATTERN.test(String(orderId || '')) || !['APPROVE', 'REVOKE'].includes(action) || reason.length < 3 || reason.length > 1000) {
        return NextResponse.json({ success: false, message: 'Order, aksi, dan alasan minimal 3 karakter wajib valid.' }, { status: 400 });
    }

    if (action === 'APPROVE') {
        const today = todayJakarta();
        if (!isCalendarDate(body.exception_due_date) || !today || body.exception_due_date < today) {
            return NextResponse.json({ success: false, message: 'Tanggal akhir exception harus tanggal kalender yang valid dan tidak boleh sebelum hari ini (WIB).' }, { status: 400 });
        }
    }

    try {
        const supabase = getSupabaseAdmin();
        const functionName = action === 'APPROVE'
            ? 'kdj_admin_set_departure_h45_exception'
            : 'kdj_admin_revoke_departure_h45_exception';
        const params = action === 'APPROVE'
            ? {
                p_order_id: orderId,
                p_exception_due_date: body.exception_due_date,
                p_reason: reason,
                p_actor_admin_id: auth.admin.id
            }
            : {
                p_order_id: orderId,
                p_reason: reason,
                p_actor_admin_id: auth.admin.id
            };
        const { data, error } = await supabase.rpc(functionName, params);
        if (error) {
            const status = mapRpcError(error);
            console.error('[-] H-45 exception RPC failed:', functionName, error.code);
            return NextResponse.json({
                success: false,
                code: error.message || error.code || 'H45_EXCEPTION_RPC_FAILED',
                message: error.code === '42501'
                    ? 'Akses ditolak.'
                    : error.code === 'P0002'
                        ? 'Order keberangkatan tidak ditemukan.'
                        : error.message || 'Exception H-45 tidak dapat diproses.'
            }, { status });
        }
        if (data?.success !== true) {
            return NextResponse.json({ success: false, message: 'Database belum mengonfirmasi perubahan exception H-45.' }, { status: 409 });
        }
        return NextResponse.json({ success: true, action, result: data });
    } catch (error) {
        console.error('[-] Error POST H-45 exception:', error?.code, error?.message);
        return NextResponse.json({ success: false, message: 'Gagal memproses exception H-45.' }, { status: 500 });
    }
}
