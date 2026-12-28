import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAINS = new Set(['DEPARTURE_DOCUMENT', 'REFUND']);
const noStore = (body, status = 200) => NextResponse.json(body, {
    status, headers: { 'Cache-Control': 'private, no-store, max-age=0' }
});

function canAccessDomain(role, domain) {
    if (role === 'Super Admin') return true;
    if (domain === 'DEPARTURE_DOCUMENT') return role === 'Admin Verifikator';
    if (domain === 'REFUND') return role === 'Admin Keuangan';
    return false;
}

export async function GET(req) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return auth.response;

    const params = new URL(req.url).searchParams;
    const pendaftarId = params.get('pendaftar_id') || '';
    const eventDomain = params.get('event_domain') || '';
    if (!UUID.test(pendaftarId) || !DOMAINS.has(eventDomain)) {
        return noStore({ success: false, code: 'INVALID_BUSINESS_EVENT_FILTER' }, 400);
    }
    if (!canAccessDomain(auth.admin?.role, eventDomain)) {
        return noStore({ success: false, code: 'BUSINESS_EVENT_DOMAIN_FORBIDDEN' }, 403);
    }

    try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase
            .from('kdj_business_event_notification_outbox')
            .select('id,event_domain,event_type,status,attempt_count,max_attempts,next_attempt_at,sent_at,last_error_code,reconciled_at,created_at,updated_at')
            .eq('pendaftar_id', pendaftarId)
            .eq('event_domain', eventDomain)
            .order('created_at', { ascending: false })
            .limit(10);
        if (error) throw error;
        return noStore({ success: true, notifications: data || [] });
    } catch (error) {
        console.error('[-] Business-event notification list failed:', error?.code, error?.message);
        return noStore({ success: false, code: 'BUSINESS_EVENT_NOTIFICATION_READ_FAILED' }, 500);
    }
}
