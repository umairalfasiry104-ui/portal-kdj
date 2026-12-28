import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession, hasAdminPermission } from '@/lib/security';

const ALLOWED_ROLES = new Set(['Super Admin', 'Admin Keuangan']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const noStore = (body, status = 200) => NextResponse.json(body, {
    status, headers: { 'Cache-Control': 'private, no-store, max-age=0' }
});
const clean = (value, max = 1000) => typeof value === 'string'
    ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max)
    : '';

function authorize(auth, permission) {
    if (!auth.authorized) return auth.response;
    if (!ALLOWED_ROLES.has(auth.admin?.role) || !hasAdminPermission(auth.admin, permission)) {
        return noStore({ success: false, code: 'REFUND_ADMIN_ROLE_REQUIRED' }, 403);
    }
    return null;
}
function rpcStatus(error) {
    if (error?.code === '42501') return 403;
    if (error?.code === 'P0002') return 404;
    if (['22023', '23505', '23514', '40001'].includes(error?.code)) return 409;
    return 500;
}

export async function GET(req) {
    const auth = await requireAdminSession(req);
    const denied = authorize(auth, 'departure.payment.read');
    if (denied) return denied;
    try {
        const params = new URL(req.url).searchParams;
        const status = params.get('status');
        const orderId = params.get('order_id');
        const pendaftarId = params.get('pendaftar_id');
        if (status && !['REQUESTED', 'APPROVED', 'TRANSFERRED', 'REJECTED', 'CANCELLED'].includes(status)) {
            return noStore({ success: false, code: 'INVALID_REFUND_STATUS_FILTER' }, 400);
        }
        if (orderId && !UUID.test(orderId)) return noStore({ success: false, code: 'INVALID_ORDER_ID' }, 400);
        if (pendaftarId && !UUID.test(pendaftarId)) return noStore({ success: false, code: 'INVALID_PENDAFTAR_ID' }, 400);
        const supabase = getSupabaseAdmin();
        let query = supabase.from('refund_requests')
            .select('id,order_id,pendaftar_id,refund_type,exception_category,status,source_package_id,source_package_name,target_package_id,target_package_name,gross_amount_idr,deduction_amount_idr,net_amount_idr,request_reason,deduction_reason,decision_reason,deduction_evidence_filename,deduction_evidence_mime,deduction_evidence_size_bytes,transfer_proof_filename,transfer_proof_mime,transfer_proof_size_bytes,requested_by_admin_id,requested_at,decided_by_admin_id,decided_at,transferred_by_admin_id,transferred_at,idempotency_key,created_at,updated_at')
            .order('requested_at', { ascending: false }).limit(100);
        if (status) query = query.eq('status', status);
        if (orderId) query = query.eq('order_id', orderId);
        if (pendaftarId) query = query.eq('pendaftar_id', pendaftarId);
        const { data, error } = await query;
        if (error) throw error;

        const orderIds = [...new Set((data || []).map((item) => item.order_id).filter(Boolean))];
        let lifecycleByOrder = new Map();
        if (orderIds.length > 0) {
            const { data: orders, error: orderError } = await supabase.from('kdj_departure_orders')
                .select('id,order_lifecycle_status,cancelled_at,cancelled_reason,cancelled_refund_request_id')
                .in('id', orderIds);
            if (orderError) throw orderError;
            lifecycleByOrder = new Map((orders || []).map((item) => [item.id, item]));
        }

        return noStore({ success: true, refunds: (data || []).map((item) => {
            const lifecycle = lifecycleByOrder.get(item.order_id) || {};
            return {
                ...item,
                order_lifecycle_status: lifecycle.order_lifecycle_status || null,
                order_cancelled_at: lifecycle.cancelled_at || null,
                order_cancelled_reason: lifecycle.cancelled_reason || null,
                deduction_evidence_available: Boolean(item.deduction_evidence_filename),
                transfer_proof_available: Boolean(item.transfer_proof_filename)
            };
        }) });
    } catch (error) {
        console.error('[-] Admin refund list failed:', error?.code, error?.message);
        return noStore({ success: false, message: 'Daftar refund belum dapat dimuat.' }, 500);
    }
}

export async function POST(req) {
    const auth = await requireAdminSession(req);
    const denied = authorize(auth, 'departure.payment.review');
    if (denied) return denied;
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return noStore({ success: false, code: 'INVALID_REFUND_PAYLOAD' }, 400);
    }
    const orderId = String(body.order_id || '');
    const refundType = body.refund_type;
    const exceptionCategory = body.exception_category;
    const targetPackageId = refundType === 'PACKAGE_PRICE_DIFFERENCE' ? clean(body.target_package_id, 64) : null;
    const deduction = Number(body.deduction_amount_idr ?? 0);
    const deductionReason = clean(body.deduction_reason, 1000);
    const requestReason = clean(body.request_reason, 1000);
    const idempotencyKey = clean(body.idempotency_key, 128);
    if (!UUID.test(orderId)
        || !['FULL_PACKAGE', 'PACKAGE_PRICE_DIFFERENCE'].includes(refundType)
        || !['KDJ_ERROR', 'APPROVED_EXCEPTION'].includes(exceptionCategory)
        || (refundType === 'PACKAGE_PRICE_DIFFERENCE' && !targetPackageId)
        || !Number.isSafeInteger(deduction) || deduction < 0
        || (deduction > 0 && deductionReason.length < 3)
        || requestReason.length < 3 || idempotencyKey.length < 8) {
        return noStore({ success: false, code: 'INVALID_REFUND_REQUEST_PARAMETERS',
            message: 'Order, jenis refund, kategori pengecualian, nominal potongan, alasan, dan idempotency key wajib valid.' }, 400);
    }
    try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.rpc('kdj_admin_create_refund_request', {
            p_order_id: orderId, p_refund_type: refundType,
            p_exception_category: exceptionCategory, p_target_package_id: targetPackageId,
            p_deduction_amount_idr: deduction, p_deduction_reason: deductionReason || null,
            p_request_reason: requestReason, p_idempotency_key: idempotencyKey,
            p_actor_admin_id: auth.admin.id
        });
        if (error) {
            console.error('[-] Admin create refund RPC failed:', error?.code, error?.message);
            return noStore({ success: false, code: String(error?.message || error?.code || 'REFUND_CREATE_FAILED'),
                message: error?.message || 'Pengajuan refund tidak dapat dibuat.' }, rpcStatus(error));
        }
        return noStore({ success: true, result: data });
    } catch (error) {
        console.error('[-] Admin create refund failed:', error?.message);
        return noStore({ success: false, message: 'Pengajuan refund tidak dapat dibuat.' }, 500);
    }
}
