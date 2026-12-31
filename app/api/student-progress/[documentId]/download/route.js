import { NextResponse } from 'next/server';
import {
    ADMIN_COOKIE_NAME,
    extractStorageObjectPath,
    getSupabaseAdmin,
    getUserSession,
    hasAdminPermission,
    requireAdminSession,
    STORAGE_BUCKET
} from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);

function isValidMagicBytes(bytes, mimeType) {
    if (!Buffer.isBuffer(bytes)) return false;
    if (mimeType === 'application/pdf') return bytes.subarray(0, 5).toString('ascii') === '%PDF-';
    if (mimeType === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (mimeType === 'image/png') {
        return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    }
    return false;
}

function errorResponse(status, message) {
    return NextResponse.json({ success: false, message }, {
        status,
        headers: {
            'Cache-Control': 'no-store, no-cache, must-revalidate, private',
            'X-Content-Type-Options': 'nosniff'
        }
    });
}

export async function GET(request, context) {
    try {
        const params = await context?.params;
        const documentId = params?.documentId;
        if (typeof documentId !== 'string' || !UUID_PATTERN.test(documentId)) {
            return errorResponse(404, 'Dokumen tidak ditemukan.');
        }

        const hasAdminCookie = Boolean(request.cookies?.get(ADMIN_COOKIE_NAME)?.value);
        let admin = null;
        let applicantSession = null;

        if (hasAdminCookie) {
            const auth = await requireAdminSession(request);
            if (!auth?.authorized) return auth?.response || errorResponse(401, 'Sesi Admin tidak valid.');
            if (!hasAdminPermission(auth.admin, 'departure.documents.read')) {
                return errorResponse(403, 'Peran Admin Anda tidak memiliki izin membaca dokumen keberangkatan.');
            }
            admin = auth.admin;
        } else {
            applicantSession = await getUserSession(request);
            if (!applicantSession?.sub) return errorResponse(401, 'Sesi pendaftar tidak valid.');
            if (!UUID_PATTERN.test(String(applicantSession.sub))) return errorResponse(401, 'Identitas pendaftar tidak valid.');
        }

        const supabase = getSupabaseAdmin();
        let documentQuery = supabase
            .from('kdj_student_progress_documents')
            .select('id, pendaftar_id, document_type, object_path, original_filename, mime_type, size_bytes, document_status, is_current')
            .eq('id', documentId);

        // Ownership is included in the database predicate, not checked only in JS.
        if (applicantSession) documentQuery = documentQuery.eq('pendaftar_id', applicantSession.sub);

        const { data: document, error: documentError } = await documentQuery.maybeSingle();
        if (documentError) throw documentError;
        if (!document) return errorResponse(404, 'Dokumen tidak ditemukan.');

        if (applicantSession) {
            if (document.document_status !== 'PUBLISHED' || document.is_current !== true) {
                return errorResponse(404, 'Dokumen tidak tersedia.');
            }

            const { data: departureOrder, error: paymentError } = await supabase
                .from('kdj_departure_orders')
                .select('payment_status, total_amount_idr, paid_amount_idr, remaining_amount_idr')
                .eq('pendaftar_id', applicantSession.sub)
                .maybeSingle();
            if (paymentError) throw paymentError;
            const totalAmount = Number(departureOrder?.total_amount_idr);
            const paidAmount = Number(departureOrder?.paid_amount_idr);
            const remainingAmount = Number(departureOrder?.remaining_amount_idr);
            const isFullyPaid = departureOrder?.payment_status === 'PAID'
                && Number.isSafeInteger(totalAmount) && totalAmount > 0
                && Number.isSafeInteger(paidAmount) && paidAmount >= totalAmount
                && Number.isSafeInteger(remainingAmount) && remainingAmount <= 0;
            if (!isFullyPaid) {
                return errorResponse(403, 'Dokumen dapat diunduh setelah pembayaran paket keberangkatan lunas 100%.');
            }
        }

        if (
            !ALLOWED_MIME_TYPES.has(document.mime_type) ||
            !Number.isSafeInteger(Number(document.size_bytes)) ||
            Number(document.size_bytes) < 1 ||
            Number(document.size_bytes) > MAX_FILE_SIZE
        ) {
            return errorResponse(415, 'Format atau ukuran dokumen tidak didukung.');
        }

        const objectPath = extractStorageObjectPath(document.object_path);
        const expectedPrefix = 'progress/' + document.pendaftar_id + '/' + String(document.document_type).toLowerCase() + '/';
        if (!objectPath || !objectPath.startsWith(expectedPrefix) || objectPath.includes('..')) {
            return errorResponse(404, 'Dokumen tidak ditemukan.');
        }

        const { data: file, error: storageError } = await supabase.storage
            .from(STORAGE_BUCKET)
            .download(objectPath);
        if (storageError || !file) return errorResponse(404, 'File dokumen tidak tersedia.');

        const fileBytes = Buffer.from(await file.slice(0, 8).arrayBuffer());
        if (!isValidMagicBytes(fileBytes, document.mime_type)) {
            return errorResponse(415, 'Isi file tidak sesuai dengan format dokumen yang terdaftar.');
        }
        if (file.size > MAX_FILE_SIZE || (document.size_bytes && file.size !== Number(document.size_bytes))) {
            return errorResponse(415, 'Ukuran file tidak sesuai dengan metadata dokumen.');
        }

        const requestedDownload = new URL(request.url).searchParams.get('download') === '1';
        const disposition = requestedDownload ? 'attachment' : 'inline';
        const originalName = String(document.original_filename || 'dokumen.pdf').replace(/[\r\n"]/g, '_').slice(0, 180);
        const fallbackName = originalName.replace(/[^\x20-\x7E]/g, '_');
        const headers = {
            'Content-Type': document.mime_type,
            'Content-Length': String(file.size),
            'Content-Disposition': disposition + '; filename="' + fallbackName + '"; filename*=UTF-8\'\'' + encodeURIComponent(originalName),
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store, no-cache, must-revalidate, private',
            'X-Frame-Options': 'SAMEORIGIN',
            'Content-Security-Policy': "frame-ancestors 'self'"
        };

        return new Response(file.stream(), { status: 200, headers });
    } catch (error) {
        console.error('[-] Error student progress document proxy:', error?.code, error?.message);
        return errorResponse(500, 'Gagal memuat dokumen keberangkatan.');
    }
}
