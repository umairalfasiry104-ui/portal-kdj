import { NextResponse } from 'next/server';
import { getSupabaseAdmin, getUserSession } from '@/lib/security';

// Read-only applicant endpoint. There is intentionally no POST handler.
export async function GET(req) {
    const session = await getUserSession(req);
    if (!session?.sub) {
        return NextResponse.json({ success: false, message: 'Sesi pendaftar tidak valid.' }, {
            status: 401, headers: { 'Cache-Control': 'private, no-store' }
        });
    }
    try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.from('refund_requests')
            .select('id,order_id,refund_type,exception_category,status,source_package_name,target_package_name,gross_amount_idr,deduction_amount_idr,net_amount_idr,requested_at,decided_at,transferred_at')
            .eq('pendaftar_id', session.sub)
            .order('requested_at', { ascending: false }).limit(50);
        if (error) throw error;

        const orderIds = [...new Set((data || []).map((item) => item.order_id).filter(Boolean))];
        let lifecycleByOrder = new Map();
        if (orderIds.length > 0) {
            const { data: orders, error: orderError } = await supabase.from('kdj_departure_orders')
                .select('id,order_lifecycle_status,cancelled_at')
                .in('id', orderIds);
            if (orderError) throw orderError;
            lifecycleByOrder = new Map((orders || []).map((item) => [item.id, item]));
        }

        // Never return evidence paths, hashes, storage URLs, signed URLs, admin identities,
        // internal decision text, or private cancellation notes to applicants.
        return NextResponse.json({ success: true, refunds: (data || []).map((item) => {
            const lifecycle = lifecycleByOrder.get(item.order_id) || {};
            const publicReason = item.status === 'TRANSFERRED'
                ? 'Refund pengecualian telah ditransfer oleh Admin.'
                : item.status === 'APPROVED'
                    ? 'Refund telah disetujui Admin dan menunggu transfer.'
                    : item.status === 'REQUESTED'
                        ? 'Pengajuan refund pengecualian sedang ditinjau oleh Admin.'
                        : item.status === 'REJECTED'
                            ? 'Pengajuan refund tidak disetujui.'
                            : 'Pengajuan refund dibatalkan.';
            return {
                id: item.id, refund_type: item.refund_type, exception_category: item.exception_category,
                status: item.status, source_package_name: item.source_package_name,
                target_package_name: item.target_package_name, gross_amount_idr: item.gross_amount_idr,
                deduction_amount_idr: item.deduction_amount_idr, net_amount_idr: item.net_amount_idr,
                public_reason: publicReason, order_lifecycle_status: lifecycle.order_lifecycle_status || null,
                order_cancelled_at: lifecycle.cancelled_at || null,
                requested_at: item.requested_at, decided_at: item.decided_at, transferred_at: item.transferred_at
            };
        }) }, { headers: { 'Cache-Control': 'private, no-store, max-age=0' } });
    } catch (error) {
        console.error('[-] Applicant refund status failed:', error?.code, error?.message);
        return NextResponse.json({ success: false, message: 'Status refund belum dapat dimuat.' }, {
            status: 500, headers: { 'Cache-Control': 'private, no-store' }
        });
    }
}
