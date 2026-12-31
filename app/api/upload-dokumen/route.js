import { NextResponse } from 'next/server';
import { createHash, randomUUID } from 'node:crypto';
import { toViewerAcademicDocumentDto } from '@/lib/admin-academic-preview.mjs';
import { getCanonicalPendaftarDisplayStatus, getMissingRejectedApplicantDocumentTypes } from '@/lib/pendaftar-completeness.js';
import {
  validateApplicantDocumentMetadata,
  hasApplicantDocumentMagicBytes,
  normalizeApplicantDocumentType
} from '@/lib/applicant-document-validation.js';
import {
  getSupabaseAdmin,
  getUserSession,
  requireAdminSession,
  hasAdminPermission,
  normalizePhoneLocal,
  getPhoneCandidates,
  STORAGE_BUCKET,
  createSignedStorageUrl
} from '@/lib/security';

const ALLOWED_DOC_TYPES = ['pasfoto', 'paspor', 'ijazah', 'transkrip', 'akta_kelahiran', 'bukti_bayar'];

export async function POST(req) {
  try {
    const session = await getUserSession(req);
    if (!session) {
      return NextResponse.json(
        { success: false, message: 'Sesi login tidak valid atau telah kedaluwarsa.' },
        { status: 401 }
      );
    }

    const formData = await req.formData();
    const file = formData.get('file');
    const jenis_dokumen = normalizeApplicantDocumentType(formData.get('jenis_dokumen'));
    const requestedPhone = formData.get('no_wa');

    if (!file || !jenis_dokumen) {
      return NextResponse.json(
        { success: false, message: 'Data tidak lengkap: file dan jenis_dokumen wajib diisi.' },
        { status: 400 }
      );
    }

    if (!ALLOWED_DOC_TYPES.includes(jenis_dokumen)) {
      return NextResponse.json(
        { success: false, message: 'Jenis dokumen tidak diizinkan.' },
        { status: 400 }
      );
    }

    const sessionPhone = normalizePhoneLocal(session.no_wa);
    const payloadPhone = requestedPhone ? normalizePhoneLocal(requestedPhone) : sessionPhone;

    if (!sessionPhone || (payloadPhone && payloadPhone !== sessionPhone)) {
      return NextResponse.json(
        { success: false, message: 'Akses ditolak: Anda hanya dapat mengunggah dokumen milik sendiri.' },
        { status: 403 }
      );
    }

    const fileValidation = validateApplicantDocumentMetadata(file);
    if (!fileValidation.ok) {
      return NextResponse.json(
        { success: false, code: fileValidation.code, message: fileValidation.message },
        { status: 400 }
      );
    }
    const canonicalExt = fileValidation.extension;

    const ALLOWED_EXTENSIONS = new Set(['pdf', 'jpg', 'jpeg', 'png']);
    const rawFileName = typeof file.name === 'string' ? file.name.trim() : '';
    const extParts = rawFileName.toLowerCase().split('.');
    const originalExt = extParts.length > 1 ? extParts.pop() : '';

    if (!ALLOWED_EXTENSIONS.has(originalExt)) {
      return NextResponse.json(
        { success: false, message: 'Ekstensi file tidak diizinkan. Gunakan file .pdf, .jpg, .jpeg, atau .png.' },
        { status: 400 }
      );
    }

    const fileBuffer = Buffer.from(await file.arrayBuffer());
    if (!hasApplicantDocumentMagicBytes(fileBuffer, file.type)) {
      return NextResponse.json(
        { success: false, message: 'Isi file tidak sesuai dengan format PDF, JPG, atau PNG yang sah.' },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();
    const {
      data: pendaftar,
      error: pendaftarError
    } = await supabase
      .from('pendaftar')
      .select('id, no_wa, status_pendaftaran, status_pembayaran, bukti_bayar_url, passport_status')
      .eq('id', session.sub)
      .maybeSingle();

    if (pendaftarError) throw pendaftarError;

    if (!pendaftar) {
      return NextResponse.json(
        { success: false, message: 'Data pendaftar tidak ditemukan.' },
        { status: 404 }
      );
    }

    if (jenis_dokumen === 'paspor' && pendaftar.passport_status !== 'SUDAH_ADA') {
      return NextResponse.json(
        { success: false, code: 'PASSPORT_NOT_DECLARED', message: 'Upload paspor hanya tersedia jika status paspor dipilih Sudah ada.' },
        { status: 409 }
      );
    }

    const isPaymentProofUpload = jenis_dokumen === 'bukti_bayar';
    const isAcademicDocumentUpload = !isPaymentProofUpload;
    const normStatus = (pendaftar.status_pendaftaran || '').toLowerCase();
    const lockedAcademicStatuses = ['submitted', 'menunggu verifikasi', 'revisi diajukan', 'approved', 'final_submit'];

    // Academic documents require a confirmed registration payment. This check is
    // deliberately separate from payment-proof upload so applicants can pay first.
    if (isAcademicDocumentUpload && lockedAcademicStatuses.includes(normStatus)) {
      return NextResponse.json(
        { success: false, code: 'ACADEMIC_DOCUMENTS_LOCKED', message: 'Dokumen akademik tidak dapat diubah karena pendaftaran sedang diverifikasi atau sudah disetujui.' },
        { status: 403 }
      );
    }
    if (isPaymentProofUpload && normStatus === 'approved') {
      return NextResponse.json(
        { success: false, code: 'PAYMENT_PROOF_STATUS_NOT_ELIGIBLE', message: 'Unggah bukti pembayaran tidak tersedia setelah pendaftaran disetujui.' },
        { status: 403 }
      );
    }

    const { data: registrationPayment, error: registrationPaymentError } = await supabase
      .from('kdj_registration_payments')
      .select('id, status, deadline_at')
      .eq('pendaftar_id', pendaftar.id)
      .maybeSingle();
    if (registrationPaymentError) throw registrationPaymentError;

    const paymentRecord = registrationPayment;
    if (isAcademicDocumentUpload) {
      // Preserve compatibility for older applicants paid through the legacy column,
      // but a current ledger row is authoritative and must itself be PAID.
      const isLegacyPaid = !paymentRecord && pendaftar.status_pembayaran === 'Lunas';
      if (paymentRecord?.status !== 'PAID' && !isLegacyPaid) {
        return NextResponse.json(
          {
            success: false,
            code: 'REGISTRATION_PAYMENT_REQUIRED',
            message: 'Berkas akademik hanya dapat diunggah setelah pembayaran pendaftaran dikonfirmasi lunas.'
          },
          { status: 403 }
        );
      }
    }

    if (isPaymentProofUpload) {
      if (!paymentRecord) {
        const canUseLegacyProofRevision =
          pendaftar.status_pembayaran === 'Ditolak'
          && Boolean(pendaftar.bukti_bayar_url);

        if (!canUseLegacyProofRevision) {
          return NextResponse.json(
            { success: false, code: 'PAYMENT_INVOICE_REQUIRED', message: 'Selesaikan submit data awal terlebih dahulu untuk mendapatkan tagihan pembayaran.' },
            { status: 409 }
          );
        }
      }
      if (paymentRecord && !['PENDING_PAYMENT', 'REVISION_REQUIRED', 'REOPENED'].includes(paymentRecord.status)) {
        return NextResponse.json(
          { success: false, code: 'PAYMENT_PROOF_STATE_NOT_ELIGIBLE', message: 'Bukti pembayaran tidak dapat diunggah pada status pembayaran saat ini.' },
          { status: 409 }
        );
      }
      // Reject missing/invalid/expired deadlines before Storage; PostgreSQL remains
      // authoritative and enforces the deadline again in the proof-recording RPC.
      if (paymentRecord && !paymentRecord.deadline_at) {
        return NextResponse.json(
          { success: false, code: 'PAYMENT_DEADLINE_MISSING', message: 'Batas pembayaran belum tersedia. Hubungi Admin.' },
          { status: 409 }
        );
      }
      if (paymentRecord) {
        const paymentDeadlineMs = Date.parse(paymentRecord.deadline_at);
        if (!Number.isFinite(paymentDeadlineMs) || paymentDeadlineMs <= Date.now()) {
          return NextResponse.json(
            { success: false, code: 'PAYMENT_DEADLINE_EXPIRED', message: 'Batas unggah bukti pembayaran telah berakhir. Hubungi Admin untuk meminta pembukaan kembali tagihan.' },
            { status: 409 }
          );
        }
      }
    }

    const { data: formStartedData, error: formStartedError } = await supabase.rpc(
      'kdj_record_pendaftar_form_started',
      { p_pendaftar_id: pendaftar.id }
    );
    if (formStartedError || formStartedData?.success !== true) {
      console.error(
        '[-] Gagal mencatat form_started_at saat unggah dokumen:',
        formStartedError?.code || 'RPC_INVALID_RESPONSE',
        formStartedError?.message || ''
      );
      throw formStartedError || new Error('Gagal mencatat aktivitas unggah dokumen.');
    }

    const safeObjectPath = `${sessionPhone}/${jenis_dokumen}-${randomUUID()}.${canonicalExt}`;

    const { error: uploadError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(safeObjectPath, fileBuffer, {
        contentType: file.type,
        upsert: true
      });

    if (uploadError) throw uploadError;

    let signedUrl;
    try {
      signedUrl = await createSignedStorageUrl(supabase, safeObjectPath);
    } catch (signError) {
      const { error: cleanupError } = await supabase.storage
        .from(STORAGE_BUCKET)
        .remove([safeObjectPath]);

      if (cleanupError) {
        console.error('[-] Gagal membersihkan file setelah signing gagal:', cleanupError.message);
      }
      throw signError;
    }

    if (jenis_dokumen === 'bukti_bayar') {
      if (paymentRecord) {
        const sha256 = createHash('sha256').update(fileBuffer).digest('hex');
        const { data: proofResult, error: proofError } = await supabase.rpc(
          'kdj_record_registration_payment_proof',
          {
            p_pendaftar_id: pendaftar.id,
            p_object_path: safeObjectPath,
            p_original_filename: rawFileName.slice(0, 255),
            p_mime_type: file.type,
            p_size_bytes: file.size,
            p_sha256: sha256
          }
        );

        if (proofError || proofResult?.success !== true) {
          const { error: cleanupError } = await supabase.storage
            .from(STORAGE_BUCKET)
            .remove([safeObjectPath]);
          if (cleanupError) {
            console.error('[-] Gagal membersihkan bukti setelah RPC pembayaran gagal:', cleanupError.message);
          }
          if (proofError) throw proofError;
          return NextResponse.json(
            { success: false, message: 'Bukti pembayaran belum dapat dicatat. Silakan coba kembali.' },
            { status: 409 }
          );
        }

        return NextResponse.json({
          success: true,
          message: 'Bukti pembayaran berhasil diunggah dan menunggu pemeriksaan Admin.',
          url: signedUrl,
          payment: proofResult
        });
      }

      // Compatibility path for pre-ledger applicants whose rejected proof
      // already exists in the legacy payment columns.
      const { error: legacyUpdateError } = await supabase
        .from('pendaftar')
        .update({
          bukti_bayar_url: safeObjectPath,
          status_pembayaran: 'Menunggu Verifikasi',
          catatan_pembayaran: null,
          updated_at: new Date().toISOString()
        })
        .eq('id', pendaftar.id)
        .eq('no_wa', sessionPhone);

      if (legacyUpdateError) {
        const { error: cleanupError } = await supabase.storage
          .from(STORAGE_BUCKET)
          .remove([safeObjectPath]);
        if (cleanupError) {
          console.error('[-] Gagal membersihkan bukti legacy setelah update gagal:', cleanupError.message);
        }
        throw legacyUpdateError;
      }

      return NextResponse.json({
        success: true,
        message: 'Bukti pembayaran legacy berhasil diperbarui dan menunggu pemeriksaan Admin.',
        url: signedUrl,
        legacy_payment: true
      });
    }

    // dokumen_pendaftar stores ownership through pendaftar_id; no_wa is
    // read from the parent pendaftar row and is not a column in this table.
    // The DB permits multiple uploaded versions per document type, so use
    // INSERT rather than an upsert conflict target that does not exist.
    const { data: docRecord, error: docError } = await supabase
      .from('dokumen_pendaftar')
      .insert({
        pendaftar_id: pendaftar.id,
        jenis_dokumen,
        file_path: safeObjectPath,
        status_dokumen: 'pending',
        updated_at: new Date().toISOString()
      })
      .select('*')
      .single();

    if (docError) {
      await supabase.storage.from(STORAGE_BUCKET).remove([safeObjectPath]);
      throw docError;
    }

    return NextResponse.json({
      success: true,
      message: `Dokumen ${jenis_dokumen} berhasil disimpan`,
      doc: {
        ...docRecord,
        file_path: signedUrl
      },
      url: signedUrl
    });
  } catch (error) {
    console.error('[-] Error upload-dokumen POST:', error.message);
    return NextResponse.json(
      { success: false, message: 'Gagal mengunggah dokumen.' },
      { status: 500 }
    );
  }
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const requestedPhone = searchParams.get('no_wa');

    const userSession = await getUserSession(req);
    let targetPhone = null;
    let adminRole = null;

    if (userSession) {
      const sessionPhone = normalizePhoneLocal(userSession.no_wa);
      const queryPhone = requestedPhone ? normalizePhoneLocal(requestedPhone) : sessionPhone;
      if (!sessionPhone || (queryPhone && queryPhone !== sessionPhone)) {
        return NextResponse.json(
          { success: false, message: 'Akses ditolak: tidak dapat melihat dokumen pengguna lain.' },
          { status: 403 }
        );
      }
      targetPhone = sessionPhone;
    } else {
      const adminCheck = await requireAdminSession(req);
      if (!adminCheck.authorized) return adminCheck.response;
      adminRole = adminCheck.admin;
      const canReadAcademic = hasAdminPermission(adminRole, 'dokumen.academic.read');
      const canReadPayment = hasAdminPermission(adminRole, 'dokumen.payment_proof.read');
      if (!canReadAcademic && !canReadPayment) {
        return NextResponse.json(
          { success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message: 'Peran Admin Anda tidak memiliki izin untuk melihat dokumen.' },
          { status: 403 }
        );
      }
      targetPhone = normalizePhoneLocal(requestedPhone);
      if (!targetPhone) {
        return NextResponse.json(
          { success: false, message: 'Parameter no_wa yang valid dibutuhkan.' },
          { status: 400 }
        );
      }
    }

    const supabase = getSupabaseAdmin();
    const pendaftarColumns = userSession
      ? 'id, no_wa, bukti_bayar_url, status_pembayaran, status_pendaftaran, catatan_admin, nama_orang_tua_wali, no_wa_orang_tua_wali, email, passport_status, is_minor, parent_consent_granted, parent_consent_at, parent_consent_version, nominal_tagihan'
      : 'id, no_wa, bukti_bayar_url, status_pembayaran, status_pendaftaran, catatan_admin';
    let pendaftarQuery = supabase
      .from('pendaftar')
      .select(pendaftarColumns);

    if (userSession) {
      pendaftarQuery = pendaftarQuery.eq('id', userSession.sub);
    } else {
      pendaftarQuery = pendaftarQuery.in('no_wa', getPhoneCandidates(targetPhone));
    }

    const { data: pendaftar, error: pendaftarError } = await pendaftarQuery.maybeSingle();
    if (pendaftarError) throw pendaftarError;
    if (!pendaftar) {
      return NextResponse.json({ success: false, message: 'Data pendaftar tidak ditemukan.' }, { status: 404 });
    }

    let registrationPayment = null;
    if (userSession) {
      const { data: paymentRow, error: paymentReadError } = await supabase
        .from('kdj_registration_payments')
        .select('id, invoice_ref, amount_idr, currency, status, initial_submission_at, deadline_at, paid_at, base_amount_idr, discount_amount_idr, referral_code_snapshot, referral_code_type_snapshot, referral_registration_discount_snapshot_idr, referral_platinum_extra_discount_snapshot_idr')
        .eq('pendaftar_id', pendaftar.id)
        .maybeSingle();
      if (paymentReadError) throw paymentReadError;

      registrationPayment = paymentRow || (
        pendaftar.status_pembayaran === 'Lunas'
          // Keep the historical legacy amount when no payment-ledger row exists.
          ? { status: 'PAID', amount_idr: pendaftar.nominal_tagihan || 1500000, legacy: true }
          : null
      );
    }

    const { data: docs, error: docsError } = await supabase
      .from('dokumen_pendaftar')
      .select('*')
      .eq('pendaftar_id', pendaftar.id)
      // The client maps by document type; ascending order ensures the newest
      // uploaded version is applied last and remains the displayed version.
      .order('created_at', { ascending: true });
    if (docsError) throw docsError;

    let signedBuktiUrl = null;
    const canAccessPayment = userSession || hasAdminPermission(adminRole, 'dokumen.payment_proof.read');
    if (pendaftar.bukti_bayar_url && canAccessPayment) {
      signedBuktiUrl = await createSignedStorageUrl(supabase, pendaftar.bukti_bayar_url);
    }

    const signedDocs = [];
    const canAccessAcademic = userSession || hasAdminPermission(adminRole, 'dokumen.academic.read');
    const isViewer = adminRole?.role === 'Admin Viewer';
    for (const d of (docs || [])) {
      const normalizedDocumentType = normalizeApplicantDocumentType(d.jenis_dokumen);
      const isAkademik = ['pasfoto', 'paspor', 'ijazah', 'transkrip', 'akta_kelahiran'].includes(normalizedDocumentType);
      if (!canAccessAcademic || !isAkademik) continue;

      const normalizedDocument = { ...d, jenis_dokumen: normalizedDocumentType };
      if (isViewer) {
        signedDocs.push(toViewerAcademicDocumentDto(normalizedDocument, pendaftar.id));
      } else {
        const url = await createSignedStorageUrl(supabase, d.file_path);
        signedDocs.push({ ...normalizedDocument, file_path: url });
      }
    }

    let studentProgress = null;
    let studentProgressDocuments = [];
    let departureOrder = null;
    let departureBatch = null;
    if (userSession && pendaftar.status_pendaftaran === 'Approved') {
      const { data: progressRow, error: progressError } = await supabase
        .from('kdj_student_progress')
        .select('pendaftar_id, progress_status, created_at, updated_at')
        .eq('pendaftar_id', pendaftar.id)
        .maybeSingle();
      if (progressError) throw progressError;
      studentProgress = progressRow;

      const { data: departureOrderRow, error: departureOrderError } = await supabase
        .from('kdj_departure_orders')
        .select('payment_status, total_amount_idr, paid_amount_idr, remaining_amount_idr, order_lifecycle_status, departure_batch_id')
        .eq('pendaftar_id', pendaftar.id)
        .maybeSingle();
      if (departureOrderError) throw departureOrderError;
      departureOrder = departureOrderRow || null;
      if (departureOrder?.departure_batch_id) {
        const { data: batchRow, error: batchError } = await supabase
          .from('kdj_departure_batches').select('id, status').eq('id', departureOrder.departure_batch_id).maybeSingle();
        if (batchError) throw batchError;
        departureBatch = batchRow || null;
      }
      const packageTotalAmount = Number(departureOrder?.total_amount_idr);
      const packagePaidAmount = Number(departureOrder?.paid_amount_idr);
      const packageRemainingAmount = Number(departureOrder?.remaining_amount_idr);
      const departurePackagePaid = departureOrder?.payment_status === 'PAID'
        && Number.isSafeInteger(packageTotalAmount) && packageTotalAmount > 0
        && Number.isSafeInteger(packagePaidAmount) && packagePaidAmount >= packageTotalAmount
        && Number.isSafeInteger(packageRemainingAmount) && packageRemainingAmount <= 0;

      const { data: progressRows, error: progressDocsError } = await supabase
        .from('kdj_student_progress_documents')
        .select('id, document_type, version_no, original_filename, mime_type, size_bytes, uploaded_at, note, document_status, is_current')
        .eq('pendaftar_id', pendaftar.id)
        .eq('document_status', 'PUBLISHED')
        .eq('is_current', true)
        .order('document_type', { ascending: true });
      if (progressDocsError) throw progressDocsError;

      studentProgressDocuments = (progressRows || []).map((document) => ({
        id: document.id,
        document_type: document.document_type,
        version_no: document.version_no,
        original_filename: document.original_filename,
        mime_type: document.mime_type,
        size_bytes: document.size_bytes,
        uploaded_at: document.uploaded_at,
        note: document.note,
        document_status: document.document_status,
        is_current: document.is_current,
        download_locked: !departurePackagePaid,
        download_url: departurePackagePaid
          ? '/api/student-progress/' + document.id + '/download'
          : null
      }));
    }

    const canonicalStatus = userSession ? getCanonicalPendaftarDisplayStatus(pendaftar, {
      documents: docs || [],
      registrationPayment,
      departureOrder,
      departureBatch,
      studentProgress,
      departureDocuments: studentProgressDocuments
    }) : null;
    const missingRejectedDocuments = userSession && pendaftar.status_pendaftaran === 'Rejected'
      ? getMissingRejectedApplicantDocumentTypes(docs || [], pendaftar.passport_status)
      : [];
    const projectedPendaftar = userSession
      ? {
          ...pendaftar,
          bukti_bayar_url: signedBuktiUrl,
          canonical_status: canonicalStatus,
          missing_rejected_documents: missingRejectedDocuments
        }
      : {
          id: pendaftar.id,
          no_wa: pendaftar.no_wa,
          ...(canAccessAcademic ? {
            status_pendaftaran: pendaftar.status_pendaftaran,
            catatan_admin: pendaftar.catatan_admin
          } : {}),
          ...(canAccessPayment ? {
            status_pembayaran: pendaftar.status_pembayaran,
            bukti_bayar_url: signedBuktiUrl
          } : {})
        };

    return NextResponse.json({
      success: true,
      documents: signedDocs.filter((document) => isViewer || document.file_path !== null),
      pendaftar: projectedPendaftar,
      ...(userSession ? {
        registration_payment: registrationPayment,
        server_now: new Date().toISOString(),
        student_progress: studentProgress,
        student_progress_documents: studentProgressDocuments
      } : {})
    });
  } catch (error) {
    console.error('[-] Error upload-dokumen GET:', error.message);
    return NextResponse.json({ success: false, message: 'Gagal memuat dokumen pendaftar.' }, { status: 500 });
  }
}