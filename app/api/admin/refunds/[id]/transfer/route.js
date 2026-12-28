import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession, hasAdminPermission } from '@/lib/security';

const ALLOWED_ROLES = new Set(['Super Admin', 'Admin Keuangan']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req, context) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return auth.response;
    if (!ALLOWED_ROLES.has(auth.admin?.role) || !hasAdminPermission(auth.admin, 'departure.payment.review')) {
        return NextResponse.json({ success: false, code: 'REFUND_ADMIN_ROLE_REQUIRED' }, {
            status: 403, headers: { 'Cache-Control': 'private, no-store' }
        });
    }
    const { id } = await context.params;
    if (!UUID.test(String(id || ''))) {
        return NextResponse.json({ success: false, code: 'INVALID_REFUND_REQUEST_ID' }, { status: 400 });
    }
    try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.rpc('kdj_admin_complete_refund_transfer', {
            p_refund_request_id: id, p_actor_admin_id: auth.admin.id
        });
        if (error) {
            const status = error.code === '42501' ? 403 : error.code === 'P0002' ? 404
                : ['22023', '23514', '23505', '40001'].includes(error.code) ? 409 : 500;
            return NextResponse.json({ success: false, code: error.message || error.code || 'REFUND_TRANSFER_FAILED',
                message: error.message || 'Pencatatan transfer refund tidak dapat diselesaikan.' }, {
                status, headers: { 'Cache-Control': 'private, no-store' }
            });
        }
        return NextResponse.json({ success: true, result: data }, {
            headers: { 'Cache-Control': 'private, no-store' }
        });
    } catch (error) {
        console.error('[-] Refund transfer failed:', error?.message);
        return NextResponse.json({ success: false, message: 'Pencatatan transfer refund gagal.' }, { status: 500 });
    }
}
