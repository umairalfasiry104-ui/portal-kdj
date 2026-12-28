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
            if (!hasAdminPermission(adminAuth.admin, 'dokumen.financial.read')) {
                return NextResponse.json({ success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message: 'Akses dokumen keuangan tidak diizinkan untuk peran Admin ini.' }, { status: 403 });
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
            .select('id, document_type, document_number, amount_idr, currency, status, issued_at, due_at, paid_at, supersedes_document_id, rendered_at, departure_order_id, registration_payment_id, document_snapshot')
            .eq('pendaftar_id', pendaftarId)
            .order('issued_at', { ascending: false })
            .limit(100);

        if (error) throw error;

        const departureOrderIds = [...new Set((documents || [])
            .map((item) => item.departure_order_id)
            .filter(Boolean))];
        const registrationPaymentIds = [...new Set((documents || [])
            .map((item) => item.registration_payment_id)
            .filter(Boolean))];
        const replacementBySource = new Map();

        if (departureOrderIds.length > 0) {
            const { data: activeDepartureInvoices, error: replacementError } = await supabase
                .from('kdj_financial_documents')
                .select('id, document_number, departure_order_id, issued_at')
                .eq('document_type', 'INVOICE')
                .in('status', ['ISSUED', 'PAID'])
                .in('departure_order_id', departureOrderIds)
                .order('issued_at', { ascending: false });
            if (replacementError) throw replacementError;
            for (const invoice of activeDepartureInvoices || []) {
                if (!replacementBySource.has('departure:' + invoice.departure_order_id)) {
                    replacementBySource.set('departure:' + invoice.departure_order_id, invoice);
                }
            }
        }

        if (registrationPaymentIds.length > 0) {
            const { data: activeRegistrationInvoices, error: replacementError } = await supabase
                .from('kdj_financial_documents')
                .select('id, document_number, registration_payment_id, issued_at')
                .eq('document_type', 'INVOICE')
                .in('status', ['ISSUED', 'PAID'])
                .in('registration_payment_id', registrationPaymentIds)
                .order('issued_at', { ascending: false });
            if (replacementError) throw replacementError;
            for (const invoice of activeRegistrationInvoices || []) {
                if (!replacementBySource.has('registration:' + invoice.registration_payment_id)) {
                    replacementBySource.set('registration:' + invoice.registration_payment_id, invoice);
                }
            }
        }

        const documentIds = (documents || []).map((item) => item.id);
        const voidInvoiceIds = (documents || [])
            .filter((item) => item.document_type === 'INVOICE' && item.status === 'VOID')
            .map((item) => item.id);
        let voidArchiveByDocument = new Map();
        if (voidInvoiceIds.length > 0) {
            const { data: voidEvents, error: voidEventsError } = await supabase
                .from('kdj_financial_document_events')
                .select('document_id,reason,metadata,created_at')
                .eq('event_type', 'VOIDED')
                .in('document_id', voidInvoiceIds)
                .order('created_at', { ascending: false });
            if (voidEventsError) throw voidEventsError;
            for (const event of voidEvents || []) {
                if (!voidArchiveByDocument.has(event.document_id)) {
                    const metadata = event.metadata && typeof event.metadata === 'object' ? event.metadata : {};
                    voidArchiveByDocument.set(event.document_id, {
                        refund_request_id: typeof metadata.refund_request_id === 'string' ? metadata.refund_request_id : null,
                        refund_type: typeof metadata.refund_type === 'string' ? metadata.refund_type : null,
                        net_refund_amount_idr: Number.isSafeInteger(Number(metadata.net_refund_amount_idr))
                            ? Number(metadata.net_refund_amount_idr) : null,
                        reason: typeof event.reason === 'string' ? event.reason : null,
                        voided_at: event.created_at || null
                    });
                }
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
                const sourceKey = item.departure_order_id
                    ? 'departure:' + item.departure_order_id
                    : item.registration_payment_id
                        ? 'registration:' + item.registration_payment_id
                        : null;
                const replacement = sourceKey ? replacementBySource.get(sourceKey) : null;
                const isArchivedInvoice = item.document_type === 'INVOICE'
                    && ['SUPERSEDED', 'VOID'].includes(item.status);
                const snapshot = item.document_snapshot && typeof item.document_snapshot === 'object'
                    ? item.document_snapshot : {};
                const packageDiscount = Number(snapshot.package_discount_amount_idr) || 0;
                const registrationDiscount = Number(snapshot.discount_amount_idr) || 0;
                const discountAmount = packageDiscount > 0 ? packageDiscount : registrationDiscount;
                const baseAmount = packageDiscount > 0
                    ? Number(snapshot.package_base_amount_idr)
                    : Number(snapshot.base_amount_idr);
                const discountSummary = discountAmount > 0 ? {
                    kind: packageDiscount > 0 ? 'PLATINUM' : 'REGISTRATION',
                    code: snapshot.package_referral_code_snapshot || snapshot.referral_code_snapshot || null,
                    base_amount_idr: Number.isSafeInteger(baseAmount) ? baseAmount : null,
                    discount_amount_idr: discountAmount,
                    net_amount_idr: packageDiscount > 0
                        ? Number(snapshot.package_net_amount_idr) || null
                        : Number(snapshot.net_amount_idr) || Number(item.amount_idr)
                } : null;
                return {
                    ...item,
                    document_snapshot: undefined,
                    discount_summary: discountSummary,
                    replacement_document_id: isArchivedInvoice ? replacement?.id || null : null,
                    replacement_document_number: isArchivedInvoice ? replacement?.document_number || null : null,
                    refund_archive: item.document_type === 'INVOICE' && item.status === 'VOID'
                        ? voidArchiveByDocument.get(item.id) || null : null,
                    delivery: deliveryByDocument.get(item.id) || []
                };
            })
        }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
        console.error('[-] GET /api/financial-documents failed:', error?.message || error);
        return NextResponse.json({ success: false, message: 'Gagal mengambil dokumen keuangan.' }, { status: 500 });
    }
}