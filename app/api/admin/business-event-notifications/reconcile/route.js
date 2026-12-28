import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAINS = new Set(['DEPARTURE_DOCUMENT', 'REFUND']);
const ACTIONS = new Set(['RETRY', 'MARK_SENT', 'MARK_FAILED_RETRYABLE', 'CANCEL']);
const noStore = (body, status = 200) => NextResponse.json(body, {
    status, headers: { 'Cache-Control': 'private, no-store, max-age=0' }
});
const clean = (value, max = 1000) => typeof value === 'string'
    ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max)
    : '';

function canAccessDomain(role, domain) {
    if (role === 'Super Admin') return true;
    if (domain === 'DEPARTURE_DOCUMENT') return role === 'Admin Verifikator';
    if (domain === 'REFUND') return role === 'Admin Keuangan';
    return false;
}
function rpcStatus(error) {
    if (error?.code === '42501') return 403;
    if (error?.code === 'P0002') return 404;
    if (['22023', '23505', '23514', '40001'].includes(error?.code)) return 409;
    return 500;
}

export async function POST(req) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return auth.response;

    const body = await req.json().catch(() => null);
    const notificationId = String(body?.notification_id || '');
    const eventDomain = String(body?.event_domain || '');
    const action = String(body?.action || '');
    const reason = clean(body?.reason, 1000);
    const providerMessageId = clean(body?.provider_message_id, 240);

    if (!UUID.test(notificationId) || !DOMAINS.has(eventDomain) || !ACTIONS.has(action)
        || reason.length < 3 || (action === 'MARK_SENT' && providerMessageId.length < 1)) {
        return noStore({ success: false, code: 'INVALID_BUSINESS_EVENT_RECONCILIATION' }, 400);
    }
    if (!canAccessDomain(auth.admin?.role, eventDomain)) {
        return noStore({ success: false, code: 'BUSINESS_EVENT_DOMAIN_FORBIDDEN' }, 403);
    }

    try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.rpc('kdj_admin_reconcile_business_event_notification', {
            p_notification_id: notificationId,
            p_event_domain: eventDomain,
            p_action: action,
            p_reason: reason,
            p_actor_admin_id: auth.admin.id,
            p_provider_message_id: providerMessageId || null
        });
        if (error) {
            return noStore({
                success: false,
                code: error?.code || 'BUSINESS_EVENT_RECONCILIATION_FAILED'
            }, rpcStatus(error));
        }
        if (data?.success !== true) {
            return noStore({
                success: false,
                code: data?.reason || 'BUSINESS_EVENT_RECONCILIATION_REJECTED'
            }, 409);
        }
        return noStore({ success: true, result: data });
    } catch (error) {
        console.error('[-] Business-event notification reconciliation failed:', error?.code, error?.message);
        return noStore({ success: false, code: 'BUSINESS_EVENT_RECONCILIATION_FAILED' }, 500);
    }
}
