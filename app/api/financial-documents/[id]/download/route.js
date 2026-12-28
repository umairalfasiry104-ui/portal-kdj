import { NextResponse } from 'next/server';
import { getSupabaseAdmin, getUserSession, requireAdminSession, hasAdminPermission } from '@/lib/security';
import { ensureFinancialDocumentPdf } from '@/lib/financial-document-storage.mjs';
import { createHash } from 'node:crypto';


const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req, context) {
    try {
        const { id } = await context.params;
        if (!UUID_PATTERN.test(String(id || ''))) {
            return NextResponse.json({ success: false, message: 'ID dokumen tidak valid.' }, { status: 400 });
        }

        const supabase = getSupabaseAdmin();
        const adminAuth = await requireAdminSession(req);
        let ownerId = null;
        let isAdmin = false;
        let archiveDownloadAllowed = false;

        if (adminAuth.authorized) {
            if (!hasAdminPermission(adminAuth.admin, 'dokumen.financial.read')) {
                return NextResponse.json({ success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message: 'Akses dokumen keuangan tidak diizinkan untuk peran Admin ini.' }, { status: 403 });
            }
            isAdmin = true;
            archiveDownloadAllowed = ['Super Admin', 'Admin Keuangan'].includes(adminAuth.admin?.role);
        } else {
            const session = await getUserSession(req);
            if (!session?.sub) {
                return NextResponse.json({ success: false, message: 'Sesi tidak valid.' }, { status: 401 });
            }
            ownerId = session.sub;
        }

        let query = supabase
            .from('kdj_financial_documents')
            .select('id, pendaftar_id, document_type, document_number, amount_idr, status, issued_at, due_at, paid_at, document_snapshot, storage_path, sha256, departure_order_id, registration_payment_id, supersedes_document_id')
            .eq('id', id);
        if (ownerId) query = query.eq('pendaftar_id', ownerId);

        const { data: document, error } = await query.maybeSingle();
        if (error) throw error;
        if (!document) {
            return NextResponse.json({ success: false, message: 'Dokumen tidak ditemukan.' }, { status: 404 });
        }

        const isVoid = document.status === 'VOID';
        const isSupersededInvoice = document.document_type === 'INVOICE' && document.status === 'SUPERSEDED';
        const isArchive = isVoid || isSupersededInvoice;

        if (isAdmin && isArchive && !archiveDownloadAllowed) {
            return NextResponse.json({
                success: false,
                code: 'ARCHIVED_FINANCIAL_DOCUMENT_ADMIN_FORBIDDEN',
                message: 'Arsip invoice SUPERSEDED/VOID hanya dapat diunduh oleh Super Admin atau Admin Keuangan.'
            }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
        }

        if (ownerId && isArchive) {
            let replacementInvoice = null;
            let replacementQuery = supabase
                .from('kdj_financial_documents')
                .select('id, document_number, status')
                .eq('document_type', 'INVOICE')
                .in('status', ['ISSUED', 'PAID']);

            if (document.departure_order_id) {
                replacementQuery = replacementQuery.eq('departure_order_id', document.departure_order_id);
            } else if (document.registration_payment_id) {
                replacementQuery = replacementQuery.eq('registration_payment_id', document.registration_payment_id);
            } else {
                replacementQuery = null;
            }

            if (replacementQuery) {
                const { data: replacement, error: replacementError } = await replacementQuery
                    .order('issued_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();
                if (replacementError) throw replacementError;
                replacementInvoice = replacement || null;
            }

            return NextResponse.json({
                success: false,
                code: 'FINANCIAL_DOCUMENT_ARCHIVED',
                message: isSupersededInvoice
                    ? 'Invoice ini sudah digantikan dan tidak berlaku. Gunakan invoice aktif penggantinya.'
                    : 'Dokumen ini berstatus VOID dan tidak dapat diunduh.',
                document: { id: document.id, document_number: document.document_number, status: document.status },
                replacement_invoice: replacementInvoice
            }, { status: 409, headers: { 'Cache-Control': 'private, no-store' } });
        }

        const rendered = await ensureFinancialDocumentPdf(supabase, document);
        const { data: file, error: downloadError } = await supabase.storage
            .from('kdj-financial-documents')
            .download(rendered.storagePath);

        if (downloadError || !file) throw downloadError || new Error('PDF object not available.');
        const buffer = Buffer.from(await file.arrayBuffer());
        if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
            throw new Error('Stored document is not a valid PDF.');
        }
        const actualHash = createHash('sha256').update(buffer).digest('hex');
        if (actualHash !== rendered.sha256) {
            throw new Error('Downloaded PDF checksum does not match the financial document ledger.');
        }

        const safeName = document.document_number.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 100);
        return new Response(buffer, {
            status: 200,
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Length': String(buffer.length),
                'Content-Disposition': 'attachment; filename="' + safeName + '.pdf"',
                'Cache-Control': 'private, no-store, max-age=0',
                'X-Content-Type-Options': 'nosniff'
            }
        });
    } catch (error) {
        const code = String(error?.message || '');
        if (code === 'KDJ_ISSUER_SIGNATURE_HASH_MISMATCH' || code === 'KDJ_LOGO_ASSET_HASH_MISMATCH') {
            console.warn('[FIN-DOC] Immutable issuer asset hash does not match this document snapshot.');
            return NextResponse.json({ success: false, code: 'ISSUER_ASSET_VERSION_MISMATCH', message: 'Aset tanda tangan/identitas penerbit untuk dokumen ini berbeda dari versi saat diterbitkan. Hubungi Admin KDJ.' }, { status: 409, headers: { 'Cache-Control': 'private, no-store' } });
        }
        if (code === 'KDJ_ISSUER_SIGNATURE_NOT_CONFIGURED') {
            console.warn('[FIN-DOC] PDF generation is blocked until the verified issuer signature is configured.');
            return NextResponse.json({ success: false, code: 'ISSUER_SIGNATURE_NOT_CONFIGURED', message: 'Dokumen resmi belum siap. Hubungi Admin KDJ.' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
        }
        console.error('[-] Financial document download failed:', error?.message || error);
        return NextResponse.json({ success: false, message: 'Dokumen belum dapat diunduh.' }, { status: 500, headers: { 'Cache-Control': 'private, no-store' } });
    }
}
