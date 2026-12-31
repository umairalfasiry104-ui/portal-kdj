import { NextResponse } from 'next/server';
import { createHash, randomUUID } from 'node:crypto';
import {
    ADMIN_COOKIE_NAME,
    getSupabaseAdmin,
    getUserSession,
    hasAdminPermission,
    requireAdminSession,
    STORAGE_BUCKET
} from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const DOCUMENT_TYPES = Object.freeze({
    SUKETMAH: { extension: 'pdf', mime: 'application/pdf' },
    LOA: { extension: 'pdf', mime: 'application/pdf' },
    VISA: { extension: 'pdf', mime: 'application/pdf' },
    TICKET: { extension: 'pdf', mime: 'application/pdf' }
});

function hasValidMagicBytes(buffer, mimeType) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;
    if (mimeType === 'application/pdf') return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    if (mimeType === 'image/png') {
        return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    }
    if (mimeType === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    return false;
}

async function getAdminContext(req, permission) {
    const adminCookie = req.cookies?.get(ADMIN_COOKIE_NAME)?.value;
    if (!adminCookie) {
        return {
            response: NextResponse.json(
                { success: false, message: 'Sesi Admin diperlukan.' },
                { status: 401 }
            )
        };
    }

    const result = await requireAdminSession(req);
    if (!result?.authorized) return { response: result?.response || NextResponse.json({ success: false }, { status: 401 }) };
    if (!hasAdminPermission(result.admin, permission)) {
        return {
            response: NextResponse.json(
                { success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message: 'Peran Admin Anda tidak memiliki izin dokumen keberangkatan.' },
                { status: 403 }
            )
        };
    }
    return { admin: result.admin };
}

function rpcErrorResponse(error, actionLabel) {
    if (error?.code === '42501') {
        return NextResponse.json({ success: false, message: 'Akses pengelolaan dokumen keberangkatan ditolak.' }, { status: 403 });
    }
    if (error?.code === 'P0002') {
        return NextResponse.json({ success: false, message: 'Dokumen atau data pendaftar tidak ditemukan.' }, { status: 404 });
    }
    if (String(error?.message || '').includes('UNPAID_WARNING_ACK_REQUIRED')) {
        return NextResponse.json({
            success: false,
            code: 'UNPAID_WARNING_ACK_REQUIRED',
            message: 'Paket keberangkatan belum lunas. Konfirmasi peringatan wajib dilakukan sebelum menerbitkan Visa/Tiket.'
        }, { status: 409 });
    }
    if (error?.code === '22023') {
        return NextResponse.json({ success: false, message: error.message || ('Aksi ' + actionLabel + ' tidak valid.') }, { status: 409 });
    }
    return null;
}

export async function GET(req) {
    try {
        const supabase = getSupabaseAdmin();
        const hasAdminCookie = Boolean(req.cookies?.get(ADMIN_COOKIE_NAME)?.value);
        let admin = null;
        let pendaftarId = null;

        if (hasAdminCookie) {
            const adminContext = await getAdminContext(req, 'departure.documents.read');
            if (adminContext.response) return adminContext.response;
            admin = adminContext.admin;
            pendaftarId = new URL(req.url).searchParams.get('pendaftar_id');
        } else {
            const session = await getUserSession(req);
            if (!session?.sub) {
                return NextResponse.json({ success: false, message: 'Sesi pendaftar tidak valid.' }, { status: 401 });
            }
            pendaftarId = session.sub;
        }

        if (!UUID_PATTERN.test(String(pendaftarId || ''))) {
            return NextResponse.json({ success: false, message: 'ID pendaftar tidak valid.' }, { status: 400 });
        }

        const { data: applicant, error: applicantError } = await supabase
            .from('pendaftar')
            .select('id, status_pendaftaran')
            .eq('id', pendaftarId)
            .maybeSingle();

        if (applicantError) throw applicantError;
        if (!applicant) {
            return NextResponse.json({ success: false, message: 'Data pendaftar tidak ditemukan.' }, { status: 404 });
        }
        if (applicant.status_pendaftaran !== 'Approved') {
            return NextResponse.json({
                success: true,
                progress: null,
                documents: [],
                message: 'Progres lanjutan tersedia setelah berkas akademik disetujui.'
            });
        }

        const { data: progress, error: progressError } = await supabase
            .from('kdj_student_progress')
            .select('pendaftar_id, progress_status, created_at, updated_at')
            .eq('pendaftar_id', pendaftarId)
            .maybeSingle();
        if (progressError) throw progressError;

        const { data: departureOrder, error: departureOrderError } = await supabase
            .from('kdj_departure_orders')
            .select('payment_status, total_amount_idr, paid_amount_idr, remaining_amount_idr')
            .eq('pendaftar_id', pendaftarId)
            .maybeSingle();
        if (departureOrderError) throw departureOrderError;

        const packageTotalAmount = Number(departureOrder?.total_amount_idr);
        const packagePaidAmount = Number(departureOrder?.paid_amount_idr);
        const packageRemainingAmount = Number(departureOrder?.remaining_amount_idr);
        const isPackagePaid = departureOrder?.payment_status === 'PAID'
            && Number.isSafeInteger(packageTotalAmount) && packageTotalAmount > 0
            && Number.isSafeInteger(packagePaidAmount) && packagePaidAmount >= packageTotalAmount
            && Number.isSafeInteger(packageRemainingAmount) && packageRemainingAmount <= 0;
        let documentsQuery = supabase
            .from('kdj_student_progress_documents')
            .select('id, pendaftar_id, document_type, version_no, original_filename, mime_type, size_bytes, uploaded_at, note, document_status, is_current, published_by, published_at, unpublish_reason, unpaid_warning_ack')
            .eq('pendaftar_id', pendaftarId)
            .order('document_type', { ascending: true })
            .order('version_no', { ascending: false });

        if (!admin) {
            documentsQuery = documentsQuery
                .eq('document_status', 'PUBLISHED')
                .eq('is_current', true);
        }

        const { data: documents, error: documentsError } = await documentsQuery;
        if (documentsError) throw documentsError;

        const requiredDepartureTypes = ['LOA', 'SUKETMAH', 'VISA', 'TICKET'];
        const publishedDepartureTypes = new Set((documents || []).filter((document) => document.is_current === true && document.document_status === 'PUBLISHED').map((document) => document.document_type));
        const allRequiredDocumentsPublished = requiredDepartureTypes.every((type) => publishedDepartureTypes.has(type));
        const safeDocuments = (documents || []).map((document) => {
            const downloadLocked = !admin && !isPackagePaid;
            const proxyUrl = '/api/student-progress/' + document.id + '/download';
            return {
                id: document.id,
                pendaftar_id: document.pendaftar_id,
                document_type: document.document_type,
                version_no: document.version_no,
                original_filename: document.original_filename,
                mime_type: document.mime_type,
                size_bytes: document.size_bytes,
                uploaded_at: document.uploaded_at,
                note: document.note,
                document_status: document.document_status,
                is_current: document.is_current,
                published_by: document.published_by,
                published_at: document.published_at,
                unpublish_reason: document.unpublish_reason,
                unpaid_warning_ack: document.unpaid_warning_ack,
                download_locked: downloadLocked,
                lock_reason: downloadLocked ? 'Dokumen dapat diunduh setelah pembayaran paket keberangkatan LUNAS 100%.' : null,
                preview_url: admin ? proxyUrl : null,
                download_url: downloadLocked ? null : proxyUrl
            };
        });

        return NextResponse.json({
            success: true,
            progress,
            is_package_paid: isPackagePaid,
            all_required_documents_published: allRequiredDocumentsPublished,
            documents: safeDocuments,
            departure_payment: {
                is_paid: isPackagePaid,
                status: departureOrder?.payment_status || 'UNPAID',
                paid_amount_idr: departureOrder?.paid_amount_idr || 0,
                remaining_amount_idr: departureOrder?.remaining_amount_idr || 0,
                total_amount_idr: departureOrder?.total_amount_idr || 0
            }
        });
    } catch (error) {
        console.error('[-] Error /api/student-progress GET:', error?.code, error?.message);
        return NextResponse.json(
            { success: false, message: 'Gagal memuat progres mahasiswa.' },
            { status: 500 }
        );
    }
}

export async function POST(req) {
    let uploadedObjectPath = null;

    try {
        const adminContext = await getAdminContext(req, 'departure.documents.manage');
        if (adminContext.response) return adminContext.response;
        if (!adminContext.admin?.id) {
            return NextResponse.json({ success: false, message: 'Sesi Admin tidak valid.' }, { status: 401 });
        }

        const supabase = getSupabaseAdmin();
        const contentType = req.headers.get('content-type') || '';

        if (contentType.includes('application/json')) {
            const body = await req.json().catch(() => null);
            if (!body || typeof body !== 'object' || Array.isArray(body)) {
                return NextResponse.json({ success: false, message: 'Payload aksi dokumen tidak valid.' }, { status: 400 });
            }

            if (body.action === 'transition') {
                if (adminContext.admin.role !== 'Super Admin') {
                    return NextResponse.json({ success: false, message: 'Perubahan milestone hanya dapat dilakukan Super Admin.' }, { status: 403 });
                }
                if (
                    typeof body.pendaftar_id !== 'string' ||
                    !UUID_PATTERN.test(body.pendaftar_id) ||
                    typeof body.progress_status !== 'string' ||
                    typeof body.reason !== 'string' ||
                    body.reason.trim().length < 3 ||
                    body.reason.length > 1000
                ) {
                    return NextResponse.json({ success: false, message: 'Data transisi progres tidak valid.' }, { status: 400 });
                }
                if (['WAITING_DEPARTURE', 'DEPARTED'].includes(body.progress_status)) {
                    const { data: departureOrder, error: departureOrderError } = await supabase
                        .from('kdj_departure_orders')
                        .select('payment_status, total_amount_idr, paid_amount_idr, remaining_amount_idr')
                        .eq('pendaftar_id', body.pendaftar_id)
                        .maybeSingle();
                    if (departureOrderError) throw departureOrderError;

                    const totalAmount = Number(departureOrder?.total_amount_idr);
                    const paidAmount = Number(departureOrder?.paid_amount_idr);
                    const remainingAmount = Number(departureOrder?.remaining_amount_idr);
                    const isFullyPaid = departureOrder?.payment_status === 'PAID'
                        && Number.isSafeInteger(totalAmount) && totalAmount > 0
                        && Number.isSafeInteger(paidAmount) && paidAmount >= totalAmount
                        && Number.isSafeInteger(remainingAmount) && remainingAmount <= 0;
                    if (!isFullyPaid) {
                        const remainingLabel = Number.isSafeInteger(remainingAmount) && remainingAmount > 0
                            ? ' Sisa tagihan: ' + new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(remainingAmount) + '.'
                            : '';
                        return NextResponse.json({
                            success: false,
                            code: 'DEPARTURE_PACKAGE_NOT_FULLY_PAID',
                            message: 'Transisi ke ' + body.progress_status + ' ditolak. Pembayaran paket harus LUNAS 100% dan status pembayaran harus PAID sebelum keberangkatan.' + remainingLabel
                        }, { status: 409 });
                    }

                    const requiredDepartureDocuments = [
                        { type: 'LOA', label: 'LOA' },
                        { type: 'SUKETMAH', label: 'Suketmah' },
                        { type: 'VISA', label: 'Visa' },
                        { type: 'TICKET', label: 'Tiket keberangkatan' }
                    ];
                    const { data: publishedDocuments, error: publishedDocumentsError } = await supabase
                        .from('kdj_student_progress_documents')
                        .select('document_type')
                        .eq('pendaftar_id', body.pendaftar_id)
                        .in('document_type', requiredDepartureDocuments.map((item) => item.type))
                        .eq('is_current', true)
                        .eq('document_status', 'PUBLISHED')
                        .not('published_at', 'is', null);
                    if (publishedDocumentsError) throw publishedDocumentsError;

                    const publishedTypes = new Set((publishedDocuments || []).map((item) => item.document_type));
                    const missingDepartureDocuments = requiredDepartureDocuments
                        .filter((item) => !publishedTypes.has(item.type));
                    if (missingDepartureDocuments.length > 0) {
                        return NextResponse.json({
                            success: false,
                            code: 'DEPARTURE_DOCUMENTS_NOT_PUBLISHED',
                            missing_documents: missingDepartureDocuments.map((item) => item.type),
                            message: 'Transisi ke ' + body.progress_status + ' ditolak. Dokumen wajib berikut belum lengkap atau belum dipublikasikan Admin: '
                                + missingDepartureDocuments.map((item) => item.label).join(', ') + '.'
                        }, { status: 409 });
                    }
                }

                const { data, error } = await supabase.rpc('kdj_admin_transition_student_progress', {
                    p_pendaftar_id: body.pendaftar_id,
                    p_new_status: body.progress_status,
                    p_reason: body.reason.trim(),
                    p_actor_admin_id: adminContext.admin.id
                });
                if (error) {
                    const response = rpcErrorResponse(error, 'transisi progres');
                    if (response) return response;
                    throw error;
                }
                return NextResponse.json({ success: true, progress: data });
            }

            if (body.action === 'publish') {
                if (typeof body.document_id !== 'string' || !UUID_PATTERN.test(body.document_id)) {
                    return NextResponse.json({ success: false, message: 'ID dokumen tidak valid.' }, { status: 400 });
                }
                const { data, error } = await supabase.rpc('kdj_admin_publish_student_progress_document', {
                    p_document_id: body.document_id,
                    p_actor_admin_id: adminContext.admin.id,
                    p_unpaid_warning_ack: body.unpaid_warning_ack === true
                });
                if (error) {
                    const response = rpcErrorResponse(error, 'publish dokumen');
                    if (response) return response;
                    throw error;
                }
                return NextResponse.json({ success: true, document: data });
            }

            if (body.action === 'unpublish') {
                if (
                    typeof body.document_id !== 'string' ||
                    !UUID_PATTERN.test(body.document_id) ||
                    typeof body.reason !== 'string' ||
                    body.reason.trim().length < 3 ||
                    body.reason.length > 1000
                ) {
                    return NextResponse.json({ success: false, message: 'ID dokumen dan alasan Unpublish (minimal 3 karakter) wajib diisi.' }, { status: 400 });
                }
                const { data, error } = await supabase.rpc('kdj_admin_unpublish_student_progress_document', {
                    p_document_id: body.document_id,
                    p_actor_admin_id: adminContext.admin.id,
                    p_reason: body.reason.trim()
                });
                if (error) {
                    const response = rpcErrorResponse(error, 'unpublish dokumen');
                    if (response) return response;
                    throw error;
                }
                return NextResponse.json({ success: true, document: data });
            }

            return NextResponse.json({ success: false, message: 'Aksi dokumen tidak dikenal.' }, { status: 400 });
        }

        const formData = await req.formData();
        const pendaftarId = formData.get('pendaftar_id');
        const documentType = String(formData.get('document_type') || '').toUpperCase();
        const note = String(formData.get('note') || '').trim();
        const file = formData.get('file');

        if (
            typeof pendaftarId !== 'string' ||
            !UUID_PATTERN.test(pendaftarId) ||
            !Object.hasOwn(DOCUMENT_TYPES, documentType) ||
            !(file instanceof File) ||
            file.size < 1 ||
            file.size > MAX_FILE_SIZE ||
            file.type !== DOCUMENT_TYPES[documentType].mime ||
            note.length > 1000
        ) {
            return NextResponse.json(
                { success: false, message: 'Jenis dokumen, ukuran, tipe file, atau data pendaftar tidak valid.' },
                { status: 400 }
            );
        }

        const { data: applicant, error: applicantError } = await supabase
            .from('pendaftar')
            .select('id, status_pendaftaran')
            .eq('id', pendaftarId)
            .maybeSingle();

        if (applicantError) throw applicantError;
        if (!applicant || applicant.status_pendaftaran !== 'Approved') {
            return NextResponse.json(
                { success: false, message: 'Dokumen lanjutan hanya dapat diunggah untuk pendaftar berstatus Approved.' },
                { status: 409 }
            );
        }

        const { data: departureOrder, error: departureOrderError } = await supabase
            .from('kdj_departure_orders')
            .select('payment_status, total_amount_idr, paid_amount_idr, remaining_amount_idr')
            .eq('pendaftar_id', pendaftarId)
            .maybeSingle();
        if (departureOrderError) throw departureOrderError;
        const isPackagePaid = departureOrder?.payment_status === 'PAID';

        const buffer = Buffer.from(await file.arrayBuffer());
        if (!hasValidMagicBytes(buffer, file.type)) {
            return NextResponse.json(
                { success: false, message: 'Isi file tidak sesuai dengan deklarasi PDF.' },
                { status: 415 }
            );
        }

        const extension = DOCUMENT_TYPES[documentType].extension;
        uploadedObjectPath = 'progress/' + pendaftarId + '/' + documentType.toLowerCase() + '/' + randomUUID() + '.' + extension;
        const sha256 = createHash('sha256').update(buffer).digest('hex');

        const { error: storageError } = await supabase.storage
            .from(STORAGE_BUCKET)
            .upload(uploadedObjectPath, buffer, {
                contentType: file.type,
                cacheControl: '3600',
                upsert: false
            });
        if (storageError) throw storageError;

        const { data, error } = await supabase.rpc('kdj_admin_record_student_progress_document', {
            p_pendaftar_id: pendaftarId,
            p_document_type: documentType,
            p_object_path: uploadedObjectPath,
            p_original_filename: String(file.name || (documentType + '.' + extension)).slice(0, 255),
            p_mime_type: file.type,
            p_size_bytes: file.size,
            p_sha256: sha256,
            p_actor_admin_id: adminContext.admin.id,
            p_note: note || null
        });

        if (error || data?.success !== true) {
            const { error: cleanupError } = await supabase.storage.from(STORAGE_BUCKET).remove([uploadedObjectPath]);
            if (cleanupError) console.error('[-] Failed to clean orphaned student progress document:', cleanupError.message);
            uploadedObjectPath = null;
            if (error) {
                const response = rpcErrorResponse(error, 'upload dokumen');
                if (response) return response;
                throw error;
            }
            return NextResponse.json({ success: false, message: 'Metadata dokumen belum berhasil disimpan.' }, { status: 409 });
        }

        uploadedObjectPath = null;
        return NextResponse.json({
            success: true,
            document: data,
            payment_warning: {
                is_paid: isPackagePaid,
                required_ack_before_publish: ['VISA', 'TICKET'].includes(documentType) && !isPackagePaid,
                payment_status: departureOrder?.payment_status || 'UNPAID',
                remaining_amount_idr: departureOrder?.remaining_amount_idr || 0
            }
        });
    } catch (error) {
        if (uploadedObjectPath) {
            try {
                const supabase = getSupabaseAdmin();
                await supabase.storage.from(STORAGE_BUCKET).remove([uploadedObjectPath]);
            } catch (cleanupError) {
                console.error('[-] Student progress orphan cleanup failed:', cleanupError?.message);
            }
        }
        console.error('[-] Error /api/student-progress POST:', error?.code, error?.message);
        return NextResponse.json(
            { success: false, message: 'Gagal menyimpan dokumen atau progres mahasiswa.' },
            { status: 500 }
        );
    }
}
