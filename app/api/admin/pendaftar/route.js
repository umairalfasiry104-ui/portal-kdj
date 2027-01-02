import { NextResponse } from 'next/server';
import { toViewerAcademicDocumentDto } from '@/lib/admin-academic-preview.mjs';
import {
  isCalonMahasiswaBiodataComplete,
  isCompleteCalonMahasiswa,
  getCanonicalPendaftarDisplayStatus,
  getRequiredApplicantReviewDocumentTypes,
  getApplicantReviewDecision,
  getAutomaticApplicantReviewStatus
} from '@/lib/pendaftar-completeness.js';
import { normalizeApplicantDocumentType } from '@/lib/applicant-document-validation.js';
import { getRegistrationStatusEmailLabel } from '@/lib/registration-status-email-template.mjs';
import { sendRegistrationStatusEmailSafely } from '@/lib/registration-status-notification.mjs';
import {
  getSupabaseAdmin,
  requireAdminSession,
  hasAdminPermission,
  createSignedStorageUrl
} from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_STATUS_PENDAFTARAN = [
  'Draft',
  'draft_berkas',
  'Submitted',
  'Revisi Diajukan',
  'Approved',
  'Rejected'
];
const VERIFIKATOR_ALLOWED_STATUS_PENDAFTARAN = [
  'Submitted',
  'Revisi Diajukan',
  'Approved',
  'Rejected'
];
const ALLOWED_STATUS_PEMBAYARAN = [
  'Belum Bayar',
  'Menunggu Verifikasi',
  'Lunas',
  'Ditolak'
];
const ACADEMIC_DOC_TYPES = new Set(['pasfoto', 'paspor', 'ijazah', 'transkrip', 'akta_kelahiran']);
const REVIEW_DOCUMENT_LABELS = Object.freeze({
  pasfoto: 'Pas Foto',
  paspor: 'Paspor',
  ijazah: 'Ijazah',
  transkrip: 'Transkrip',
  akta_kelahiran: 'Akta Kelahiran'
});
const ALLOWED_DOC_STATUSES = new Set(['approved', 'rejected']);

function forbidden(message) {
  return NextResponse.json(
    { success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message },
    { status: 403 }
  );
}

function toAdminPendaftarDto(item, { canReadVerification, canReadBiodata, canReadFinance, academicDocs, signedBukti, biodataComplete, hasFinancialRecord }) {
  const result = {
    id: item.id,
    no_wa: item.no_wa,
    nama_leads: item.nama_leads ?? null,
    nama_lengkap: item.nama_lengkap ?? null,
    pilihan_kampus: item.pilihan_kampus ?? null,
    pilihan_jurusan: item.pilihan_jurusan ?? null,
    updated_at: item.updated_at ?? null,
    biodata_complete: biodataComplete === true,
    has_financial_record: hasFinancialRecord === true,
    is_complete_calon_mahasiswa: isCompleteCalonMahasiswa({ biodata_complete: biodataComplete === true, has_financial_record: hasFinancialRecord === true }, hasFinancialRecord === true)
  };

  if (canReadBiodata) {
    Object.assign(result, {
      tempat_lahir: item.tempat_lahir ?? null,
      tanggal_lahir: item.tanggal_lahir ?? null,
      nama_orang_tua_wali: item.nama_orang_tua_wali ?? null,
      no_wa_orang_tua_wali: item.no_wa_orang_tua_wali ?? null,
      email: item.email ?? null,
      passport_status: item.passport_status || 'BELUM_ADA',
      is_minor: item.is_minor === true,
      parent_consent_granted: item.parent_consent_granted === true,
      parent_consent_at: item.parent_consent_at ?? null,
      parent_consent_version: item.parent_consent_version ?? null,
      jenis_kelamin: item.jenis_kelamin ?? null,
      no_paspor: item.no_paspor ?? null,
      alamat_lengkap: item.alamat_lengkap ?? null,
      asal_sekolah: item.asal_sekolah ?? null,
      tahun_lulus: item.tahun_lulus ?? null,
      status_pendaftaran: item.status_pendaftaran ?? null
    });
  }

  if (canReadVerification) {
    Object.assign(result, {
      dokumen_pendaftar: academicDocs,
      catatan_admin: item.catatan_admin ?? ''
    });
  }

  if (canReadFinance) {
    Object.assign(result, {
      // Finance receives only the operational status needed to scope payment
      // panels; academic biodata and document details remain verifier-only.
      status_pendaftaran: item.status_pendaftaran ?? null,
      status_pembayaran: item.status_pembayaran ?? 'Belum Bayar',
      nominal_tagihan: item.nominal_tagihan ?? null,
      bukti_bayar_url: signedBukti
    });
  }

  return result;
}

export async function GET(req) {
  try {
    const authCheck = await requireAdminSession(req);
    if (!authCheck.authorized) return authCheck.response;

    const role = authCheck.admin.role;
    const isViewer = role === 'Admin Viewer';
    const canReadVerification = hasAdminPermission(authCheck.admin, 'pendaftar.verification.read');
    const canReadBiodata = canReadVerification || hasAdminPermission(authCheck.admin, 'pendaftar.biodata.read');
    const canReadFinance = hasAdminPermission(authCheck.admin, 'pendaftar.finance.read');

    if (!canReadVerification && !canReadBiodata && !canReadFinance) {
      return forbidden('Peran Admin Anda tidak memiliki izin untuk melihat data pendaftar.');
    }

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('pendaftar')
      .select('id, no_wa, nama_leads, nama_lengkap, pilihan_kampus, pilihan_jurusan, updated_at, tempat_lahir, tanggal_lahir, nama_orang_tua_wali, no_wa_orang_tua_wali, email, passport_status, is_minor, parent_consent_granted, parent_consent_at, parent_consent_version, jenis_kelamin, no_paspor, alamat_lengkap, asal_sekolah, tahun_lulus, status_pendaftaran, catatan_admin, status_pembayaran, nominal_tagihan, bukti_bayar_url, dokumen_pendaftar (*)')
      .is('archived_at', null)
      .order('updated_at', { ascending: false });

    if (error) throw error;

    const applicantIds = (data || []).map((item) => item.id).filter(Boolean);
    const financialIds = new Set();
    const registrationPaymentById = new Map();
    const departureOrderById = new Map();
    const departureBatchById = new Map();
    const studentProgressById = new Map();
    const departureDocumentsById = new Map();
    if (applicantIds.length > 0) {
      // These direct applicant relations cover the 10 finance hard-stop families.
      // Financial email outbox/dispatch history is linked through kdj_financial_documents.
      const financialTables = [
        'kdj_registration_payments',
        'kdj_registration_payment_events',
        'kdj_financial_documents',
        'kdj_departure_orders',
        'kdj_departure_installments',
        'kdj_departure_payment_events',
        'refund_requests'
      ];
      const financialResults = await Promise.all(financialTables.map((table) => (
        supabase.from(table).select('pendaftar_id').in('pendaftar_id', applicantIds)
      )));
      for (const result of financialResults) {
        if (result.error) throw result.error;
        for (const row of result.data || []) if (row.pendaftar_id) financialIds.add(row.pendaftar_id);
      }

      const [paymentsResult, ordersResult, progressResult, departureDocsResult] = await Promise.all([
        supabase.from('kdj_registration_payments').select('pendaftar_id, status').in('pendaftar_id', applicantIds),
        supabase.from('kdj_departure_orders').select('pendaftar_id, payment_status, total_amount_idr, paid_amount_idr, remaining_amount_idr, order_lifecycle_status, departure_batch_id').in('pendaftar_id', applicantIds).order('created_at', { ascending: false }),
        supabase.from('kdj_student_progress').select('pendaftar_id, progress_status').in('pendaftar_id', applicantIds),
        supabase.from('kdj_student_progress_documents').select('pendaftar_id, document_type, document_status, is_current').in('pendaftar_id', applicantIds).in('document_type', ['LOA', 'SUKETMAH', 'VISA', 'TICKET']).eq('is_current', true)
      ]);
      for (const result of [paymentsResult, ordersResult, progressResult, departureDocsResult]) {
        if (result.error) throw result.error;
      }
      for (const row of paymentsResult.data || []) registrationPaymentById.set(row.pendaftar_id, row);
      for (const row of ordersResult.data || []) if (!departureOrderById.has(row.pendaftar_id)) departureOrderById.set(row.pendaftar_id, row);
      for (const row of progressResult.data || []) studentProgressById.set(row.pendaftar_id, row);
      for (const row of departureDocsResult.data || []) {
        const rows = departureDocumentsById.get(row.pendaftar_id) || [];
        rows.push(row);
        departureDocumentsById.set(row.pendaftar_id, rows);
      }
      const batchIds = [...new Set((ordersResult.data || []).map((row) => row.departure_batch_id).filter(Boolean))];
      if (batchIds.length > 0) {
        const { data: batches, error: batchesError } = await supabase
          .from('kdj_departure_batches').select('id, status').in('id', batchIds);
        if (batchesError) throw batchesError;
        for (const row of batches || []) departureBatchById.set(row.id, row);
      }
    }

    const enriched = await Promise.all((data || []).map(async (item) => {
      const academicRows = canReadVerification
        ? (item.dokumen_pendaftar || [])
            .map((doc) => ({ ...doc, jenis_dokumen: normalizeApplicantDocumentType(doc.jenis_dokumen) }))
            .filter((doc) => ACADEMIC_DOC_TYPES.has(doc.jenis_dokumen))
        : [];
      const academicDocs = isViewer
        ? academicRows.map((doc) => toViewerAcademicDocumentDto(doc, item.id))
        : await Promise.all(academicRows.map(async (doc) => ({
            ...doc,
            file_path: await createSignedStorageUrl(supabase, doc.file_path)
          })));

      const signedBukti = canReadFinance && item.bukti_bayar_url
        ? await createSignedStorageUrl(supabase, item.bukti_bayar_url)
        : null;

      const biodataComplete = isCalonMahasiswaBiodataComplete(item);
      const hasFinancialRecord = financialIds.has(item.id)
        || (item.status_pembayaran && !['Belum Bayar', ''].includes(String(item.status_pembayaran).trim()))
        || Boolean(item.bukti_bayar_url);
      const dto = toAdminPendaftarDto(item, {
        canReadVerification,
        canReadBiodata,
        canReadFinance,
        academicDocs,
        signedBukti,
        biodataComplete,
        hasFinancialRecord
      });
      if (canReadBiodata) {
        const departureOrder = departureOrderById.get(item.id) || null;
        const canonicalStatus = getCanonicalPendaftarDisplayStatus(item, {
          documents: (item.dokumen_pendaftar || []).map((doc) => ({
            ...doc,
            jenis_dokumen: normalizeApplicantDocumentType(doc.jenis_dokumen)
          })),
          registrationPayment: registrationPaymentById.get(item.id) || null,
          departureOrder,
          departureBatch: departureOrder?.departure_batch_id ? departureBatchById.get(departureOrder.departure_batch_id) || null : null,
          studentProgress: studentProgressById.get(item.id) || null,
          departureDocuments: departureDocumentsById.get(item.id) || []
        });
        dto.canonical_status = {
          code: canonicalStatus.code,
          stage: canonicalStatus.stage,
          label: canonicalStatus.label,
          shortLabel: canonicalStatus.shortLabel,
          tone: canonicalStatus.tone
        };
      }
      return dto;
    }));

    return NextResponse.json({ success: true, data: enriched });
  } catch (error) {
    console.error('[-] Error /api/admin/pendaftar GET:', error?.code, error?.message);
    return NextResponse.json(
      { success: false, message: 'Gagal memuat data pendaftar.' },
      { status: 500 }
    );
  }
}

export async function POST(req) {
  try {
    const authCheck = await requireAdminSession(req);
    if (!authCheck.authorized) return authCheck.response;

    const role = authCheck.admin.role;
    const canReadFinance = hasAdminPermission(authCheck.admin, 'pendaftar.finance.read');
    const canWriteVerification = hasAdminPermission(authCheck.admin, 'pendaftar.verification.write');

    const canWriteAdminNote = hasAdminPermission(authCheck.admin, 'pendaftar.catatan_admin.write');

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { success: false, message: 'Payload pembaruan tidak valid.' },
        { status: 400 }
      );
    }

    const { pendaftar_id, status_pendaftaran, status_pembayaran, catatan_admin, emergency_override, override_reason } = body;
    const docUpdates = body.doc_updates === undefined || body.doc_updates === null
      ? []
      : body.doc_updates;

    if (typeof pendaftar_id !== 'string' || !UUID_PATTERN.test(pendaftar_id)) {
      return NextResponse.json(
        { success: false, message: 'ID pendaftar tidak valid.' },
        { status: 400 }
      );
    }

    if (!Array.isArray(docUpdates) || docUpdates.length > 10) {
      return NextResponse.json(
        { success: false, message: 'Daftar pembaruan dokumen tidak valid.' },
        { status: 400 }
      );
    }

    const hasEmergencyOverride = emergency_override === true;
    if (status_pendaftaran !== undefined && status_pendaftaran !== null && !hasEmergencyOverride) {
      return forbidden('Status pendaftaran otomatis hanya dapat diubah melalui Simpan review berkas.');
    }
    if (hasEmergencyOverride && role !== 'Super Admin') {
      return forbidden('Override status darurat hanya tersedia untuk Super Admin.');
    }
    if (hasEmergencyOverride && (typeof override_reason !== 'string' || override_reason.trim().length < 3 || override_reason.length > 1000)) {
      return NextResponse.json({ success: false, message: 'Alasan override status darurat wajib diisi minimal 3 karakter.' }, { status: 400 });
    }
    if (hasEmergencyOverride && (typeof status_pendaftaran !== 'string' || !ALLOWED_STATUS_PENDAFTARAN.includes(status_pendaftaran))) {
      return NextResponse.json({ success: false, message: 'Status override tidak valid.' }, { status: 400 });
    }
    const hasRegistrationChange = hasEmergencyOverride && status_pendaftaran !== undefined && status_pendaftaran !== null;
    const hasPaymentChange = status_pembayaran !== undefined && status_pembayaran !== null;
    const hasNoteChange = (catatan_admin !== undefined && catatan_admin !== null) || hasEmergencyOverride;
    const hasDocumentChanges = docUpdates.length > 0;
    const hasReviewSubmission = Object.prototype.hasOwnProperty.call(body, 'doc_updates');

    if (!hasRegistrationChange && !hasPaymentChange && !hasNoteChange && !hasDocumentChanges) {
      return NextResponse.json(
        { success: false, code: 'NO_CHANGES', message: 'Tidak ada perubahan yang dikirim.' },
        { status: 400 }
      );
    }

    if ((hasRegistrationChange || hasDocumentChanges) && !canWriteVerification) {
      return forbidden('Peran Admin Anda tidak diizinkan mengubah status pendaftaran atau dokumen akademik.');
    }
    if (hasNoteChange && !canWriteAdminNote) {
      return forbidden('Peran Admin Anda tidak diizinkan mengubah catatan berkas.');
    }
    if (hasPaymentChange && role !== 'Super Admin') {
      return forbidden('Verifikasi dan perubahan pembayaran hanya dapat dilakukan oleh Super Admin.');
    }

    if (hasRegistrationChange) {
      const allowedStatuses = role === 'Admin Verifikator'
        ? VERIFIKATOR_ALLOWED_STATUS_PENDAFTARAN
        : ALLOWED_STATUS_PENDAFTARAN;
      if (typeof status_pendaftaran !== 'string' || !allowedStatuses.includes(status_pendaftaran)) {
        return NextResponse.json(
          { success: false, message: 'Status pendaftaran tidak valid atau tidak diizinkan untuk role ini.' },
          { status: 400 }
        );
      }
    }

    if (hasPaymentChange && !ALLOWED_STATUS_PEMBAYARAN.includes(status_pembayaran)) {
      return NextResponse.json(
        { success: false, message: 'Status pembayaran tidak valid.' },
        { status: 400 }
      );
    }



    const docIds = [];
    const seenDocIds = new Set();
    for (const update of docUpdates) {
      if (
        !update || typeof update !== 'object' || Array.isArray(update) ||
        typeof update.id !== 'string' || !UUID_PATTERN.test(update.id) ||
        !ALLOWED_DOC_STATUSES.has(update.status_dokumen)
      ) {
        return NextResponse.json(
          { success: false, message: 'Item pembaruan dokumen tidak valid.' },
          { status: 400 }
        );
      }
      if (seenDocIds.has(update.id)) {
        return NextResponse.json(
          { success: false, message: 'ID dokumen yang sama tidak boleh dikirim lebih dari satu kali.' },
          { status: 400 }
        );
      }
      seenDocIds.add(update.id);
      docIds.push(update.id);
    }

    const supabase = getSupabaseAdmin();
    const { data: existing, error: findError } = await supabase
      .from('pendaftar')
      .select('id, email, no_wa, nama_leads, nama_lengkap, status_pendaftaran, status_pembayaran, catatan_admin, passport_status')
      .eq('id', pendaftar_id)
      .maybeSingle();

    if (findError) throw findError;
    if (!existing) {
      return NextResponse.json(
        { success: false, message: 'Data pendaftar tidak ditemukan.' },
        { status: 404 }
      );
    }

    const requiredDocumentTypes = getRequiredApplicantReviewDocumentTypes(existing.passport_status);
    const allowedReviewTypes = new Set(requiredDocumentTypes);

    let cleanAdminNote = existing.catatan_admin || '';
    if (catatan_admin !== undefined && catatan_admin !== null) {
      if (typeof catatan_admin !== 'string' || catatan_admin.length > 2000) {
        return NextResponse.json(
          { success: false, message: 'Catatan berkas harus berupa teks maksimal 2.000 karakter.' },
          { status: 400 }
        );
      }
      cleanAdminNote = catatan_admin.trim();
    }
    if (hasEmergencyOverride) {
      cleanAdminNote = [cleanAdminNote, 'Override Status Darurat: ' + override_reason.trim()].filter(Boolean).join('\n');
    }
    if (cleanAdminNote.length > 2000) {
      return NextResponse.json({ success: false, message: 'Gabungan catatan dan alasan override maksimal 2.000 karakter.' }, { status: 400 });
    }

    const { data: paymentLedger, error: paymentLedgerError } = await supabase
      .from('kdj_registration_payments')
      .select('id, status')
      .eq('pendaftar_id', pendaftar_id)
      .maybeSingle();

    if (paymentLedgerError) throw paymentLedgerError;

    if (hasPaymentChange && paymentLedger) {
      return NextResponse.json(
        {
          success: false,
          code: 'USE_PAYMENT_REVIEW_WORKFLOW',
          message: 'Pembayaran pendaftaran baru harus diverifikasi melalui workflow bukti pembayaran, bukan perubahan status generik.'
        },
        { status: 409 }
      );
    }

    const paymentIsPaid = paymentLedger
      ? paymentLedger.status === 'PAID'
      : existing.status_pembayaran === 'Lunas';
    if ((hasReviewSubmission || (hasRegistrationChange && ['Submitted', 'Revisi Diajukan', 'Approved'].includes(status_pendaftaran))) && !paymentIsPaid) {
      return NextResponse.json({
        success: false,
        code: 'PAYMENT_NOT_PAID',
        message: 'Review berkas hanya dapat disimpan setelah pembayaran pendaftaran dikonfirmasi lunas.'
      }, { status: 409 });
    }

    let applicantDocs = [];
    if (hasReviewSubmission || (hasRegistrationChange && status_pendaftaran === 'Approved')) {
      const { data: ownedDocs, error: docLookupError } = await supabase
        .from('dokumen_pendaftar')
        .select('id, jenis_dokumen, status_dokumen, created_at')
        .eq('pendaftar_id', pendaftar_id)
        .order('created_at', { ascending: true });
      if (docLookupError) throw docLookupError;
      applicantDocs = ownedDocs || [];

      const latestByType = new Map();
      for (const doc of applicantDocs) {
        const type = normalizeApplicantDocumentType(doc.jenis_dokumen);
        if (allowedReviewTypes.has(type)) latestByType.set(type, doc);
      }
      const latestReviewIds = new Set([...latestByType.values()].map((doc) => doc.id));
      if (docIds.some((id) => !latestReviewIds.has(id))) {
        return NextResponse.json({
          success: false,
          message: 'Hanya versi terbaru dokumen wajib yang dapat direview.'
        }, { status: 400 });
      }
    }

    let finalStatusRegistration = hasRegistrationChange
      ? status_pendaftaran
      : (existing.status_pendaftaran || 'Submitted');
    let reviewIncomplete = false;
    let reviewPendingCount = 0;
    let reviewPendingDocuments = [];
    if (hasReviewSubmission || (hasRegistrationChange && status_pendaftaran === 'Approved')) {
      if (!['SUDAH_ADA', 'BELUM_ADA'].includes(existing.passport_status)) {
        return NextResponse.json({
          success: false,
          code: 'PASSPORT_STATUS_UNRESOLVED',
          message: 'Status paspor belum valid. Lengkapi status paspor sebelum menyetujui pendaftaran.'
        }, { status: 409 });
      }
      const reviewDecision = getApplicantReviewDecision(applicantDocs, existing.passport_status, docUpdates);
      const { anyRejected, allApproved, pendingTypes } = reviewDecision;
      if (!hasRegistrationChange && hasReviewSubmission) {
        finalStatusRegistration = getAutomaticApplicantReviewStatus(finalStatusRegistration, reviewDecision);
        // Incomplete reviews deliberately retain Submitted / Revisi Diajukan.
      }
      if (finalStatusRegistration === 'Approved' && !allApproved) {
        return NextResponse.json({
          success: false,
          code: 'REQUIRED_DOCUMENTS_NOT_APPROVED',
          message: 'Status Approved memerlukan seluruh dokumen wajib terbaru berstatus Approved (4 dokumen tanpa paspor, 5 dokumen jika paspor tersedia). PAS FOTO wajib termasuk.'
        }, { status: 409 });
      }
      if (!hasRegistrationChange && hasReviewSubmission && !anyRejected && !allApproved) {
        reviewIncomplete = true;
        reviewPendingCount = pendingTypes.length;
        reviewPendingDocuments = pendingTypes.map((type) => REVIEW_DOCUMENT_LABELS[type] || type);
      }
    }
    const finalStatusPayment = hasPaymentChange
      ? status_pembayaran
      : (existing.status_pembayaran || 'Belum Bayar');
    const finalAdminNote = hasNoteChange
      ? cleanAdminNote
      : (existing.catatan_admin || '');

    const { data: updatedRecord, error: updateError } = await supabase.rpc(
      'kdj_admin_update_pendaftar_with_docs_and_notification',
      {
        p_pendaftar_id: pendaftar_id,
        p_status_pendaftaran: finalStatusRegistration,
        p_status_pembayaran: finalStatusPayment,
        p_catatan_admin: finalAdminNote,
        p_doc_updates: docUpdates
      }
    );

    if (updateError) {
      if (updateError.code === 'P0002') {
        return NextResponse.json(
          { success: false, message: 'Data pendaftar tidak ditemukan.' },
          { status: 404 }
        );
      }
      if (updateError.code === '22023') {
        return NextResponse.json(
          { success: false, message: 'Status atau data pembaruan dokumen tidak valid.' },
          { status: 400 }
        );
      }
      throw updateError;
    }

    if (docUpdates.length > 0 || finalStatusRegistration === 'Approved') {
      const { error: packageInvoiceError } = await supabase.rpc('kdj_admin_maybe_issue_departure_package_invoice', {
        p_pendaftar_id: pendaftar_id
      });
      if (packageInvoiceError) {
        console.error('[-] Auto-issue departure package invoice after Admin document save failed:', packageInvoiceError.code || 'DB_ERROR');
        throw packageInvoiceError;
      }
    }

    const registrationStatusChanged = finalStatusRegistration !== existing.status_pendaftaran;
    const paymentStatusChanged = finalStatusPayment !== existing.status_pembayaran;
    if (registrationStatusChanged || paymentStatusChanged) {
      try {
        await sendRegistrationStatusEmailSafely({
          email: existing.email,
          applicantName: existing.nama_lengkap || existing.nama_leads || 'Calon Mahasiswa',
          statusLabel: getRegistrationStatusEmailLabel(
            registrationStatusChanged ? finalStatusRegistration : finalStatusPayment
          ),
          note: 'Status pendaftaran atau pembayaran telah diperbarui oleh Admin. Silakan masuk ke Portal KDJ untuk melihat detail.'
        });
      } catch (emailError) {
        console.error('[-] Gagal mengirim email status Admin pendaftar:', {
          code: emailError?.safeCode || 'EMAIL_NOTIFICATION_FAILED'
        });
      }
    }

    return NextResponse.json({
      success: true,
      user: {
        id: updatedRecord?.id || pendaftar_id,
        status_pendaftaran: finalStatusRegistration,
        ...(canReadFinance ? { status_pembayaran: finalStatusPayment } : {}),
        catatan_admin: finalAdminNote
      },
      review_incomplete: reviewIncomplete,
      review_pending_count: reviewPendingCount,
      review_pending_documents: reviewPendingDocuments,
      message: reviewIncomplete
        ? 'Keputusan review tersimpan. Status pendaftaran tetap ' + finalStatusRegistration + ' karena dokumen wajib berikut belum Approved: ' + reviewPendingDocuments.join(', ') + '.'
        : hasDocumentChanges ? 'Review berkas berhasil disimpan.' : 'Perubahan data pendaftar berhasil disimpan.',
      notification_enqueued: updatedRecord?.notification_enqueued === true,
      notification_id: updatedRecord?.notification_id || null
    });
  } catch (error) {
    console.error('[-] Error /api/admin/pendaftar POST:', { code: error?.code ?? null });
    return NextResponse.json(
      { success: false, message: 'Gagal memperbarui data pendaftar.' },
      { status: 500 }
    );
  }
}
