import { NextResponse, connection } from 'next/server';
import { getSupabaseAdmin, getUserSession, requireAdminSession, hasAdminPermission } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req) {
    await connection();
    try {
        const supabase = getSupabaseAdmin();
        const adminAuth = await requireAdminSession(req);
        let pendaftarId = null;
        let isAdmin = false;

        if (adminAuth.authorized) {
            if (!['Super Admin', 'Admin Keuangan'].includes(adminAuth.admin?.role) || !hasAdminPermission(adminAuth.admin, 'dokumen.financial.read')) {
                return NextResponse.json({ success: false, message: 'Akses dokumen keuangan ditolak.' }, { status: 403 });
            }
            isAdmin = true;
            pendaftarId = new URL(req.url).searchParams.get('pendaftar_id');
        } else {
            const session = await getUserSession(req);
            if (!session?.sub) {
                return NextResponse.json({ success: false, message: 'Sesi tidak valid.' }, { status: 401 });
            }
            pendaftarId = session.sub;
        }

        if (!pendaftarId || !UUID_PATTERN.test(pendaftarId)) {
            return NextResponse.json({ success: false, message: 'ID pendaftar tidak valid.' }, { status: 400 });
        }

        const { data: documents, error } = await supabase
            .from('kdj_financial_documents')
            .select('id, document_type, document_number, amount_idr, currency, status, issued_at, due_at, paid_at, supersedes_document_id, rendered_at')
            .eq('pendaftar_id', pendaftarId)
            .order('issued_at', { ascending: false })
            .limit(100);

        if (error) throw error;

        const documentIds = (documents || []).map((item) => item.id);
        const replacementByDocument = new Map();
        if (documentIds.length > 0) {
            const { data: replacementRows, error: replacementError } = await supabase
                .from('kdj_financial_documents')
                .select('id, document_number, supersedes_document_id, issued_at')
                .eq('pendaftar_id', pendaftarId)
                .in('supersedes_document_id', documentIds)
                .order('issued_at', { ascending: false });
            if (replacementError) throw replacementError;
            for (const replacement of replacementRows || []) {
                if (!replacementByDocument.has(replacement.supersedes_document_id)) {
                    replacementByDocument.set(replacement.supersedes_document_id, replacement);
                }
            }
        }
        const voidDocumentIds = (documents || []).filter((item) => item.status === 'VOID').map((item) => item.id);
        const refundArchiveByDocument = new Map();
        if (voidDocumentIds.length > 0) {
            const { data: archiveRows, error: archiveError } = await supabase
                .from('kdj_financial_document_events')
                .select('document_id, metadata, created_at')
                .eq('event_type', 'VOIDED')
                .in('document_id', voidDocumentIds)
                .order('created_at', { ascending: false });
            if (archiveError) throw archiveError;
            for (const row of archiveRows || []) {
                const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
                const refundRequestId = typeof metadata.refund_request_id === 'string' ? metadata.refund_request_id : null;
                if (!refundRequestId || refundArchiveByDocument.has(row.document_id)) continue;
                refundArchiveByDocument.set(row.document_id, {
                    refund_request_id: refundRequestId,
                    refund_type: typeof metadata.refund_type === 'string' ? metadata.refund_type : null,
                    net_refund_amount_idr: Number.isSafeInteger(Number(metadata.net_refund_amount_idr)) ? Number(metadata.net_refund_amount_idr) : null,
                    created_at: row.created_at || null
                });
            }
        }
        let deliveryRows = [];
        if (isAdmin && documentIds.length > 0) {
            const { data, error: deliveryError } = await supabase
                .from('kdj_financial_document_outbox')
                .select('id, document_id, status, attempts, provider_message_id, last_error_code, last_error_message, queued_at, sent_at, recipient_phone')
                .in('document_id', documentIds)
                .order('queued_at', { ascending: false });
            if (deliveryError) throw deliveryError;
            deliveryRows = data || [];
        }

        const deliveryByDocument = new Map();
        for (const row of deliveryRows) {
            const current = deliveryByDocument.get(row.document_id) || [];
            current.push({
                id: row.id,
                status: row.status,
                attempts: row.attempts,
                provider_message_id: row.provider_message_id,
                last_error_code: row.last_error_code,
                last_error_message: row.last_error_message,
                queued_at: row.queued_at,
                sent_at: row.sent_at,
                recipient_phone_masked: row.recipient_phone
                    ? row.recipient_phone.slice(0, 4) + '******' + row.recipient_phone.slice(-3)
                    : null
            });
            deliveryByDocument.set(row.document_id, current);
        }

        return NextResponse.json({
            success: true,
            documents: (documents || []).map((item) => {
                const replacement = replacementByDocument.get(item.id) || null;
                return {
                    ...item,
                    replacement_document_id: replacement?.id || null,
                    replacement_document_number: replacement?.document_number || null,
                    refund_archive: refundArchiveByDocument.get(item.id) || null,
                    delivery: deliveryByDocument.get(item.id) || []
                };
            })
        }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
        console.error('[-] GET /api/financial-documents failed:', error?.message || error);
        return NextResponse.json({ success: false, message: 'Gagal mengambil dokumen keuangan.' }, { status: 500 });
    }
}
