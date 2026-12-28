import { NextResponse } from 'next/server';
import { createHash, randomUUID } from 'node:crypto';
import {
    createSignedStorageUrl,
    getSupabaseAdmin,
    getUserSession,
    requireAdminSession,
    STORAGE_BUCKET,
    hasAdminPermission,
    callWaBotApi
} from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB

function hasValidMagicBytes(buffer, mimeType) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;
    if (mimeType === 'application/pdf') {
        return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    }
    if (mimeType === 'image/png') {
        return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    }
    if (mimeType === 'image/jpeg') {
        return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    return false;
}
function formatIdr(value) {
    return new Intl.NumberFormat('id-ID', {
        style: 'currency',
        currency: 'IDR',
        maximumFractionDigits: 0
    }).format(value);
}

// GET: Ambil daftar paket, pesanan aktif pendaftar, dan riwayat cicilan
export async function GET(req) {
    try {
        const supabase = getSupabaseAdmin();
        const adminAuth = await requireAdminSession(req);
        let pendaftarId = null;

        if (adminAuth.authorized) {
            if (!hasAdminPermission(adminAuth.admin, 'departure.payment.read')) {
                return NextResponse.json(
                    { success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message: 'Akses data pembayaran keberangkatan tidak diizinkan untuk peran Admin ini.' },
                    { status: 403 }
                );
            }
            const { searchParams } = new URL(req.url);
            pendaftarId = searchParams.get('pendaftar_id');
        } else {
            const session = await getUserSession(req);
            if (!session?.sub) {
                return NextResponse.json({ success: false, message: 'Sesi tidak valid.' }, { status: 401 });
            }
            pendaftarId = session.sub;
        }

        if (pendaftarId && !UUID_PATTERN.test(pendaftarId)) {
            return NextResponse.json({ success: false, message: 'ID pendaftar tidak valid.' }, { status: 400 });
        }

        let applicant = null;
        if (pendaftarId) {
            const { data, error } = await supabase
                .from('pendaftar')
                .select('pilihan_kampus, pilihan_jurusan')
                .eq('id', pendaftarId)
                .maybeSingle();
            if (error) throw error;
            if (!data) {
                return NextResponse.json({ success: false, message: 'Data pendaftar tidak ditemukan.' }, { status: 404 });
            }
            applicant = data;
        }

        // 1. Load active packages, then filter against the applicant's exact campus/major pair.
        const { data: activePackages, error: pkgErr } = await supabase
            .from('kdj_departure_packages')
            .select('id, name, base_price_idr, description, includes_ticket_visa, is_platinum')
            .eq('is_active', true)
            .order('sort_order', { ascending: true })
            .order('base_price_idr', { ascending: true });

        if (pkgErr) throw pkgErr;

        if (!pendaftarId) {
            return NextResponse.json({ success: true, packages: activePackages || [], order: null, installments: [] });
        }

        const packageIds = (activePackages || []).map((item) => item.id);
        let eligibilityRows = [];
        if (packageIds.length > 0) {
            const { data, error } = await supabase
                .from('kdj_departure_package_eligibility')
                .select('package_id, campus, major, all_majors')
                .in('package_id', packageIds);
            if (error) throw error;
            eligibilityRows = data || [];
        }

        const applicantMajor = typeof applicant.pilihan_jurusan === 'string' && applicant.pilihan_jurusan.trim()
            ? applicant.pilihan_jurusan.trim() : null;
        const eligiblePackageIds = new Set(
            eligibilityRows
                .filter((rule) => rule.campus === applicant.pilihan_kampus
                    && (applicantMajor !== null || applicant.pilihan_kampus === 'Markaz Lughah (WISE University)')
                    && applicantMajor?.toLowerCase() !== 'umum'
                    && (rule.all_majors === true
                        || (rule.all_majors !== true && (rule.major || null) === applicantMajor)))
                .map((rule) => rule.package_id)
        );
        const packages = (activePackages || []).filter((item) => eligiblePackageIds.has(item.id));
        const packageSelectionBlocked = packages.length === 0;
        const packageSelectionMessage = packageSelectionBlocked
            ? 'Paket khusus untuk pilihan kampus/jurusan Anda sedang disiapkan oleh Admin.'
            : null;

        const { data: registrationPayment, error: registrationPaymentError } = await supabase
            .from('kdj_registration_payments')
            .select('referral_code_snapshot, referral_platinum_extra_discount_snapshot_idr')
            .eq('pendaftar_id', pendaftarId)
            .maybeSingle();
        if (registrationPaymentError) throw registrationPaymentError;

        const platinumDiscountSnapshot = registrationPayment?.referral_code_snapshot
            ? Number(registrationPayment.referral_platinum_extra_discount_snapshot_idr) || 0
            : 0;
        const pricedPackages = (packages || []).map((item) => {
            const baseAmount = Number(item.base_price_idr);
            const discount = item.is_platinum === true ? platinumDiscountSnapshot : 0;
            if (!Number.isSafeInteger(baseAmount) || baseAmount <= 0 || discount >= baseAmount) {
                if (discount > 0) {
                    const configError = new Error('REFERRAL_PLATINUM_DISCOUNT_CONFIGURATION_INVALID');
                    configError.code = 'REFERRAL_PLATINUM_DISCOUNT_CONFIGURATION_INVALID';
                    throw configError;
                }
            }
            return {
                ...item,
                eligibility: eligibilityRows.filter((rule) => rule.package_id === item.id),
                estimated_base_amount_idr: baseAmount,
                estimated_discount_amount_idr: discount,
                estimated_net_amount_idr: baseAmount - discount,
                referral_code_snapshot: discount > 0 ? registrationPayment.referral_code_snapshot : null
            };
        });

        // 2. Ambil pesanan pendaftar jika ada
        const { data: order, error: orderErr } = await supabase
            .from('kdj_departure_orders')
            .select('*')
            .eq('pendaftar_id', pendaftarId)
            .eq('order_lifecycle_status', 'ACTIVE')
            .maybeSingle();

        if (orderErr) throw orderErr;

        let installments = [];
        let h45Status = null;
        let packageInvoiceState = {
            package_invoice_issued: false,
            package_change_locked: false,
            active_invoice: null
        };
        if (order) {
            const { data: invoiceRows, error: invoiceError } = await supabase
                .from('kdj_financial_documents')
                .select('id, document_number, document_type, status, issued_at, amount_idr')
                .eq('departure_order_id', order.id)
                .eq('document_type', 'INVOICE')
                .order('issued_at', { ascending: false })
                .limit(100);

            if (invoiceError) throw invoiceError;
            const invoiceIssued = Array.isArray(invoiceRows) && invoiceRows.length > 0;
            const activeInvoice = (invoiceRows || []).find((item) => ['ISSUED', 'PAID'].includes(item.status)) || null;
            packageInvoiceState = {
                package_invoice_issued: invoiceIssued,
                package_change_locked: invoiceIssued || order.is_locked === true || Number(order.paid_amount_idr) > 0,
                active_invoice: activeInvoice ? {
                    id: activeInvoice.id,
                    document_number: activeInvoice.document_number,
                    status: activeInvoice.status,
                    amount_idr: activeInvoice.amount_idr
                } : null
            };

            const { data: instData, error: instErr } = await supabase
                .from('kdj_departure_installments')
                .select('*')
                .eq('order_id', order.id)
                .order('installment_no', { ascending: false });

            if (instErr) throw instErr;

            installments = await Promise.all((instData || []).map(async (inst) => ({
                id: inst.id,
                installment_no: inst.installment_no,
                amount_idr: inst.amount_idr,
                status: inst.status,
                original_filename: inst.original_filename,
                submitted_at: inst.submitted_at,
                verified_at: inst.verified_at,
                rejection_reason: inst.rejection_reason,
                receipt_url: await createSignedStorageUrl(supabase, inst.object_path)
            })));

            const { data: h45Result, error: h45Error } = await supabase.rpc(
                'kdj_get_departure_h45_followup_status',
                { p_order_id: order.id }
            );
            if (h45Error) throw h45Error;

            // Only public-safe H-45 information is exposed to the applicant.
            h45Status = {
                confirmed_departure_date: h45Result?.confirmed_departure_date || null,
                h45_due_date: h45Result?.h45_due_date || null,
                payment_restriction_applies: h45Result?.payment_restriction_applies === true,
                exception_active: h45Result?.h45_exception_active === true,
                exception_status: h45Result?.h45_exception_status || 'NONE',
                exception_due_date: h45Result?.h45_exception_due_date || null
            };
        }

        return NextResponse.json({
            success: true,
            applicant: applicant ? {
                pilihan_kampus: applicant.pilihan_kampus,
                pilihan_jurusan: applicant.pilihan_jurusan
            } : null,
            packages: pricedPackages,
            order: order ? {
                ...order,
                referral_code_snapshot: Number(order.discount_amount_idr) > 0
                    ? registrationPayment?.referral_code_snapshot || null : null,
                ...packageInvoiceState,
                package_change_lock_reason: packageInvoiceState.package_invoice_issued
                    ? 'PACKAGE_LOCKED_INVOICE_ISSUED'
                    : packageInvoiceState.package_change_locked
                        ? 'PACKAGE_ALREADY_LOCKED_CANNOT_CHANGE'
                        : null
            } : null,
            installments,
            h45: h45Status,
            package_selection_blocked: packageSelectionBlocked,
            package_message: packageSelectionMessage
        });
    } catch (error) {
        const errorCode = String(error?.code || error?.message || '');
        if (errorCode.includes('REFERRAL_PLATINUM_DISCOUNT_CONFIGURATION_INVALID')) {
            console.error('[-] Invalid Platinum referral discount configuration.');
            return NextResponse.json({
                success: false,
                code: 'REFERRAL_PLATINUM_DISCOUNT_CONFIGURATION_INVALID',
                message: 'Diskon promo Platinum belum dapat diterapkan karena konfigurasi nominal tidak valid. Hubungi Super Admin KDJ.'
            }, { status: 409 });
        }
        console.error('[-] Error GET /api/departure-payments:', error.message);
        return NextResponse.json({ success: false, message: 'Gagal mengambil data paket keberangkatan.' }, { status: 500 });
    }
}

// POST: Aksi pendaftar (Pilih Paket ATAU Upload Bukti Cicilan)
export async function POST(req) {
    const session = await getUserSession(req);
    if (!session?.sub) {
        return NextResponse.json({ success: false, message: 'Sesi pendaftar tidak valid.' }, { status: 401 });
    }

    const pendaftarId = session.sub;
    const contentType = req.headers.get('content-type') || '';
    const supabase = getSupabaseAdmin();

    // 1. Aksi JSON: Pilih / Ganti Paket
    if (contentType.includes('application/json')) {
        try {
            const body = await req.json();
            const { package_id } = body;

            if (!package_id || typeof package_id !== 'string') {
                return NextResponse.json({ success: false, message: 'Paket yang dipilih tidak valid.' }, { status: 400 });
            }

            if (body.confirm_issue_invoice !== true) {
                return NextResponse.json({
                    success: false,
                    code: 'PACKAGE_INVOICE_CONFIRMATION_REQUIRED',
                    message: 'Konfirmasi bahwa setelah invoice paket terbit, perubahan paket hanya dapat dilakukan melalui Admin Keuangan atau Super Admin.'
                }, { status: 409 });
            }

            const { data, error } = await supabase.rpc('kdj_select_departure_package', {
                p_pendaftar_id: pendaftarId,
                p_package_id: package_id
            });

            if (error) {
                console.error('[-] Error kdj_select_departure_package RPC:', error);
                if (error.code === '22023') {
                    const databaseMessage = String(error.message || '');
                    let registrationFeeAmount = 2000000;
                    if (databaseMessage.includes('REGISTRATION_PAYMENT_NOT_PAID')) {
                        const { data: paymentSnapshot, error: paymentSnapshotError } = await supabase
                            .from('kdj_registration_payments')
                            .select('amount_idr, base_amount_idr, discount_amount_idr')
                            .eq('pendaftar_id', pendaftarId)
                            .maybeSingle();
                        if (paymentSnapshotError) throw paymentSnapshotError;

                        const baseAmount = Number(paymentSnapshot?.base_amount_idr);
                        const discountAmount = Number(paymentSnapshot?.discount_amount_idr);
                        if (Number.isSafeInteger(baseAmount) && baseAmount > 0
                            && Number.isSafeInteger(discountAmount) && discountAmount >= 0
                            && discountAmount < baseAmount) {
                            registrationFeeAmount = baseAmount - discountAmount;
                        } else {
                            const amountSnapshot = Number(paymentSnapshot?.amount_idr);
                            if (Number.isSafeInteger(amountSnapshot) && amountSnapshot > 0) {
                                registrationFeeAmount = amountSnapshot;
                            }
                        }
                    }
                    const packageGateErrors = [
                        {
                            code: 'PACKAGE_LOCKED_INVOICE_ISSUED',
                            message: 'Invoice paket sudah terbit. Perubahan paket hanya dapat diajukan melalui Admin Keuangan atau Super Admin.'
                        },
                        {
                            code: 'REGISTRATION_PAYMENT_NOT_PAID',
                            message: `Paket belum dapat dipilih karena biaya pendaftaran ${formatIdr(registrationFeeAmount)} belum diverifikasi LUNAS oleh Admin Keuangan.`
                        },
                        {
                            code: 'REQUIRED_DOCUMENTS_NOT_APPROVED',
                            message: 'Paket belum dapat dipilih. Pastikan Pasfoto, Ijazah, Transkrip, dan Akta Kelahiran berstatus approved. Paspor juga wajib approved jika status paspor SUDAH_ADA.'
                        },
                        {
                            code: 'PASSPORT_STATUS_UNRESOLVED',
                            message: 'Status paspor belum valid. Lengkapi status paspor sebelum memilih paket.'
                        },
                        {
                            code: 'PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR',
                            message: 'Paket khusus untuk pilihan kampus/jurusan Anda sedang disiapkan oleh Admin.'
                        },
                        {
                            code: 'BLOCKED_UMUM_CONSULTATION',
                            message: 'Jurusan Umum memerlukan konsultasi dengan Admin sebelum paket keberangkatan dapat dipilih.'
                        }
                    ];
                    const matchedGateError = packageGateErrors.find((item) => databaseMessage.includes(item.code));
                    return NextResponse.json(
                        {
                            success: false,
                            code: matchedGateError?.code || 'PACKAGE_SELECTION_BLOCKED',
                            message: matchedGateError?.message || databaseMessage || 'Paket belum dapat dipilih karena persyaratan pendaftaran belum terpenuhi.'
                        },
                        { status: 409 }
                    );
                }
                throw error;
            }

            return NextResponse.json({ success: true, order: data?.order });
        } catch (error) {
            console.error('[-] Error select departure package:', error.message);
            return NextResponse.json({ success: false, message: error.message || 'Gagal memilih paket.' }, { status: 500 });
        }
    }

    // 2. Aksi FormData: Unggah Bukti Bayar Cicilan
    if (contentType.includes('multipart/form-data')) {
        let uploadedObjectPath = null;
        try {
            const formData = await req.formData();
            const amountIdr = Number(formData.get('amount_idr'));
            const file = formData.get('file');

            if (!amountIdr || !Number.isSafeInteger(amountIdr) || amountIdr <= 0) {
                return NextResponse.json({ success: false, message: 'Nominal pembayaran cicilan tidak valid.' }, { status: 400 });
            }

            if (
                !(file instanceof File) ||
                file.size < 1 ||
                file.size > MAX_FILE_SIZE ||
                !['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)
            ) {
                return NextResponse.json({ success: false, message: 'File bukti pembayaran harus berupa PDF/JPG/PNG maks. 5 MB.' }, { status: 400 });
            }

            const buffer = Buffer.from(await file.arrayBuffer());
            if (!hasValidMagicBytes(buffer, file.type)) {
                return NextResponse.json({ success: false, message: 'Isi file bukti transfer tidak valid atau rusak.' }, { status: 415 });
            }

            const ext = file.type === 'application/pdf' ? 'pdf' : file.type === 'image/png' ? 'png' : 'jpg';
            uploadedObjectPath = `departure-payments/${pendaftarId}/${randomUUID()}.${ext}`;
            const sha256 = createHash('sha256').update(buffer).digest('hex');

            // Hardening sanitasi nama file asli: hilangkan karakter path traversal dan non-alphanumeric berbahaya
            const rawName = String(file.name || `bukti-transfer.${ext}`).trim();
            const safeBaseName = rawName.replace(/^.*[\\/]/, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 200);
            const safeOriginalFileName = safeBaseName.length > 0 ? safeBaseName : `bukti-transfer.${ext}`;

            const { error: storageError } = await supabase.storage
                .from(STORAGE_BUCKET)
                .upload(uploadedObjectPath, buffer, {
                    contentType: file.type,
                    cacheControl: '3600',
                    upsert: false
                });

            if (storageError) throw storageError;

            const { data, error } = await supabase.rpc('kdj_submit_departure_installment', {
                p_pendaftar_id: pendaftarId,
                p_amount_idr: amountIdr,
                p_object_path: uploadedObjectPath,
                p_original_filename: safeOriginalFileName,
                p_mime_type: file.type,
                p_size_bytes: file.size,
                p_sha256: sha256
            });

            if (error || data?.success !== true) {
                await supabase.storage.from(STORAGE_BUCKET).remove([uploadedObjectPath]).catch(() => {});
                uploadedObjectPath = null;
                if (error) {
                    const databaseMessage = String(error.message || '');
                    if (databaseMessage.includes('H45_FULL_PAYMENT_REQUIRED')) {
                        return NextResponse.json({
                            success: false,
                            code: 'H45_FULL_PAYMENT_REQUIRED',
                            message: 'Setelah melewati H-45, pengajuan pembayaran harus sebesar seluruh sisa tagihan (pelunasan penuh). Hubungi Admin Keuangan atau Super Admin jika membutuhkan penyesuaian.'
                        }, { status: 409 });
                    }
                    return NextResponse.json({ success: false, message: error.message }, { status: 409 });
                }
                return NextResponse.json({ success: false, message: 'Gagal mencatat cicilan.' }, { status: 409 });
            }

            return NextResponse.json({
                success: true,
                installment: data.installment,
                order: data.order
            });
        } catch (error) {
            if (uploadedObjectPath) {
                await supabase.storage.from(STORAGE_BUCKET).remove([uploadedObjectPath]).catch(() => {});
            }
            console.error('[-] Error upload departure installment:', error.message);
            return NextResponse.json({ success: false, message: error.message || 'Gagal mengunggah bukti cicilan.' }, { status: 500 });
        }
    }

    return NextResponse.json({ success: false, message: 'Content-Type tidak didukung.' }, { status: 415 });
}
