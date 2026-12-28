import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession, hasAdminPermission } from '@/lib/security';

const ALLOWED_ROLES = new Set(['Super Admin', 'Admin Keuangan']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const response = (body, status = 200) => NextResponse.json(body, {
    status, headers: { 'Cache-Control': 'private, no-store, max-age=0' }
});

export async function POST(req, context) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return auth.response;
    if (!ALLOWED_ROLES.has(auth.admin?.role) || !hasAdminPermission(auth.admin, 'departure.payment.review')) {
        return response({ success: false, code: 'REFUND_ADMIN_ROLE_REQUIRED' }, 403);
    }
    const { id } = await context.params;
    if (!UUID.test(String(id || ''))) return response({ success: false, code: 'INVALID_REFUND_REQUEST_ID' }, 400);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || !['APPROVE', 'REJECT', 'CANCEL'].includes(body.action)) {
        return response({ success: false, code: 'INVALID_REFUND_DECISION_PARAMETERS' }, 400);
    }
    const reason = typeof body.decision_reason === 'string'
        ? body.decision_reason.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, 1000)
        : '';
    if (reason.length < 3) {
        return response({ success: false, code: 'REFUND_DECISION_REASON_REQUIRED',
            message: 'Alasan keputusan wajib diisi minimal 3 karakter untuk Approve, Reject, maupun Cancel.' }, 400);
    }
    try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.rpc('kdj_admin_decide_refund_request', {
            p_refund_request_id: id, p_action: body.action,
            p_decision_reason: reason || null, p_actor_admin_id: auth.admin.id
        });
        if (error) {
            const status = error.code === '42501' ? 403 : error.code === 'P0002' ? 404
                : ['22023', '23514', '23505', '40001'].includes(error.code) ? 409 : 500;
            return response({ success: false, code: error.message || error.code || 'REFUND_DECISION_FAILED',
                message: error.message || 'Keputusan refund tidak dapat diproses.' }, status);
        }
        return response({ success: true, result: data });
    } catch (error) {
        console.error('[-] Refund decision failed:', error?.message);
        return response({ success: false, message: 'Keputusan refund tidak dapat diproses.' }, 500);
    }
}
