const REQUIRED_TEXT_FIELDS = Object.freeze([
  'nama_lengkap',
  'tempat_lahir',
  'nama_orang_tua_wali',
  'no_wa_orang_tua_wali',
  'alamat_lengkap',
  'asal_sekolah',
  'pilihan_kampus'
]);

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INTERNATIONAL_PHONE_PATTERN = /^(?:\+?[1-9]\d{7,14}|0\d{8,14})$/;
const GENDER_VALUES = new Set(['Laki-laki', 'Perempuan']);
const PASSPORT_VALUES = new Set(['SUDAH_ADA', 'BELUM_ADA']);
const MARKAZ_LUGHAH = 'Markaz Lughah (WISE University)';

function jakartaTodayParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day)
  };
}

function isValidBirthDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  const today = jakartaTodayParts();
  const todayIso = [today.year, String(today.month).padStart(2, '0'), String(today.day).padStart(2, '0')].join('-');
  return parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day
    && value <= todayIso;
}

function isMinorOnJakartaDate(birthDate) {
  if (!isValidBirthDate(birthDate)) return false;
  const [birthYear, birthMonth, birthDay] = birthDate.split('-').map(Number);
  const today = jakartaTodayParts();
  let age = today.year - birthYear;
  if (today.month < birthMonth || (today.month === birthMonth && today.day < birthDay)) age -= 1;
  return age < 18;
}

export function isCalonMahasiswaBiodataComplete(pendaftar) {
  if (!pendaftar || typeof pendaftar !== 'object') return false;
  for (const field of REQUIRED_TEXT_FIELDS) {
    if (typeof pendaftar[field] !== 'string' || !pendaftar[field].trim()) return false;
  }

  const email = typeof pendaftar.email === 'string' ? pendaftar.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) return false;
  const parentPhone = String(pendaftar.no_wa_orang_tua_wali || '').replace(/[\s().-]/g, '');
  if (!INTERNATIONAL_PHONE_PATTERN.test(parentPhone)) return false;
  if (!isValidBirthDate(pendaftar.tanggal_lahir)) return false;
  if (!GENDER_VALUES.has(pendaftar.jenis_kelamin)) return false;

  const graduationYear = Number(String(pendaftar.tahun_lulus ?? '').trim());
  const jakartaYear = jakartaTodayParts().year;
  if (!Number.isInteger(graduationYear) || graduationYear < 1990 || graduationYear > jakartaYear + 2) return false;

  if (!PASSPORT_VALUES.has(pendaftar.passport_status)) return false;
  if (pendaftar.passport_status === 'SUDAH_ADA'
      && (typeof pendaftar.no_paspor !== 'string' || !pendaftar.no_paspor.trim())) return false;
  if (pendaftar.pilihan_kampus !== MARKAZ_LUGHAH
      && (typeof pendaftar.pilihan_jurusan !== 'string' || !pendaftar.pilihan_jurusan.trim())) return false;

  const requiresGuardianConsent = pendaftar.is_minor === true || isMinorOnJakartaDate(pendaftar.tanggal_lahir);
  if (requiresGuardianConsent && pendaftar.parent_consent_granted !== true) return false;
  return true;
}

/**
 * A financial record is an explicit completeness exception for the admin
 * partition. Otherwise, the exact Phase 1 biodata contract is evaluated.
 */
export function isCompleteCalonMahasiswa(pendaftar, hasFinancialRecord = false) {
  if (hasFinancialRecord === true || pendaftar?.has_financial_record === true) return true;
  if (typeof pendaftar?.biodata_complete === 'boolean') return pendaftar.biodata_complete;
  return isCalonMahasiswaBiodataComplete(pendaftar);
}


export const CANONICAL_PENDAFTAR_STATUSES = Object.freeze([
  { stage: 1, code: 'LEADS', label: 'Leads', shortLabel: 'Leads', tone: 'slate' },
  { stage: 2, code: 'DRAFT', label: 'Draft', shortLabel: 'Draft', tone: 'slate' },
  { stage: 3, code: 'REGISTRATION_PROOF_SUBMITTED', label: 'Sudah Melakukan Pembayaran Pendaftaran (Menunggu Verifikasi Admin)', shortLabel: 'Bukti Bayar', tone: 'indigo' },
  { stage: 4, code: 'REGISTRATION_PAID', label: 'Pendaftaran Lunas', shortLabel: 'Pendaftaran Lunas', tone: 'emerald' },
  { stage: 5, code: 'DOCUMENTS_SUBMITTED', label: 'Berkas Submitted (Menunggu Verifikasi Admin)', shortLabel: 'Berkas Submitted', tone: 'indigo' },
  { stage: 6, code: 'DOCUMENTS_APPROVED', label: 'Berkas Diverifikasi', shortLabel: 'Berkas Diverifikasi', tone: 'emerald' },
  { stage: 7, code: 'DOCUMENTS_REJECTED', label: 'Berkas Di Tolak (Silahkan upload ulang berkas)', shortLabel: 'Berkas Ditolak', tone: 'rose' },
  { stage: 8, code: 'DOCUMENTS_REVISION_SUBMITTED', label: 'Revisi Diajukan', shortLabel: 'Revisi Diajukan', tone: 'indigo' },
  { stage: 9, code: 'DEPARTURE_PACKAGE_IN_PROGRESS', label: 'Proses Pemberkasan & Pelunasan Paket Keberangkatan', shortLabel: 'Paket & Pelunasan', tone: 'amber' },
  { stage: 10, code: 'DEPARTURE_PACKAGE_PAID', label: 'Pembayaran Paket Keberangkatan Lunas', shortLabel: 'Paket Lunas', tone: 'emerald' },
  { stage: 11, code: 'DEPARTURE_DOCUMENTS_PUBLISHED', label: 'Berkas Keberangkatan Siap dan dapat diunduh (LOA, Suketmah, Visa, Tiket)', shortLabel: 'Dokumen Siap', tone: 'emerald' },
  { stage: 12, code: 'WAITING_DEPARTURE', label: 'Menunggu Keberangkatan', shortLabel: 'Menunggu Berangkat', tone: 'amber' },
  { stage: 13, code: 'DEPARTED', label: 'Berangkat', shortLabel: 'Berangkat', tone: 'emerald' }
]);

const REVIEW_DOCUMENT_TYPES_WITHOUT_PASSPORT = Object.freeze(['pasfoto', 'ijazah', 'transkrip', 'akta_kelahiran']);
const DEPARTURE_DOCUMENT_TYPES = Object.freeze(['LOA', 'SUKETMAH', 'VISA', 'TICKET']);

export function hasSavedRegistrationFormData(pendaftar) {
  if (!pendaftar || typeof pendaftar !== 'object') return false;
  const fields = [
    'nama_lengkap', 'tempat_lahir', 'tanggal_lahir',
    'nama_orang_tua_wali', 'no_wa_orang_tua_wali', 'alamat_lengkap',
    'asal_sekolah', 'tahun_lulus', 'pilihan_jurusan', 'no_paspor'
  ];
  if (fields.some((field) => typeof pendaftar[field] === 'string' && pendaftar[field].trim())) return true;
  const campus = typeof pendaftar.pilihan_kampus === 'string' ? pendaftar.pilihan_kampus.trim() : '';
  return Boolean(campus && campus !== 'University of Jordan');
}

function normalizeCanonicalDocumentType(value) {
  const type = String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['akta', 'akta_lahir', 'birth_certificate'].includes(type)) return 'akta_kelahiran';
  if (['passport', 'pasport'].includes(type)) return 'paspor';
  return type;
}

function latestDocumentsByType(documents, allowedTypes) {
  const latest = new Map();
  for (const document of Array.isArray(documents) ? documents : []) {
    const type = normalizeCanonicalDocumentType(document?.jenis_dokumen || document?.document_type);
    if (!allowedTypes.includes(type)) continue;
    const previous = latest.get(type);
    const previousTime = Date.parse(previous?.created_at || previous?.uploaded_at || previous?.updated_at || '') || 0;
    const nextTime = Date.parse(document?.created_at || document?.uploaded_at || document?.updated_at || '') || 0;
    if (!previous || nextTime >= previousTime) latest.set(type, document);
  }
  return latest;
}

export function getRequiredApplicantReviewDocumentTypes(passportStatus) {
  return passportStatus === 'SUDAH_ADA'
    ? ['pasfoto', 'paspor', 'ijazah', 'transkrip', 'akta_kelahiran']
    : [...REVIEW_DOCUMENT_TYPES_WITHOUT_PASSPORT];
}

export function getApplicantReviewDecision(documents, passportStatus, statusUpdates = []) {
  const requiredTypes = getRequiredApplicantReviewDocumentTypes(passportStatus);
  const latest = latestDocumentsByType(documents, requiredTypes);
  const updatesById = new Map((Array.isArray(statusUpdates) ? statusUpdates : [])
    .filter((update) => update && typeof update.id === 'string')
    .map((update) => [update.id, String(update.status_dokumen || '').toLowerCase()]));
  const statusByType = new Map(requiredTypes.map((type) => {
    const document = latest.get(type);
    return [type, document
      ? (updatesById.get(document.id) ?? String(document.status_dokumen || '').toLowerCase())
      : null];
  }));
  const uploadedTypes = requiredTypes.filter((type) => latest.has(type));
  const rejectedTypes = requiredTypes.filter((type) => statusByType.get(type) === 'rejected');
  const pendingTypes = requiredTypes.filter((type) => statusByType.get(type) !== 'approved');
  return {
    requiredTypes,
    uploadedTypes,
    statusByType,
    rejectedTypes,
    pendingTypes,
    allUploaded: uploadedTypes.length === requiredTypes.length,
    anyRejected: rejectedTypes.length > 0,
    allApproved: pendingTypes.length === 0
  };
}

export function getAutomaticApplicantReviewStatus(currentStatus, reviewDecision) {
  if (reviewDecision?.anyRejected) return 'Rejected';
  if (reviewDecision?.allApproved) return 'Approved';
  return currentStatus || 'Submitted';
}

export function getCanonicalPendaftarDisplayStatus(pendaftar, context = {}) {
  const row = pendaftar && typeof pendaftar === 'object' ? pendaftar : {};
  const paymentStatus = context.registrationPayment?.status
    || row.registration_payment?.status
    || (row.status_pembayaran === 'Lunas' ? 'PAID' : '')
    || (row.status_pembayaran === 'Menunggu Verifikasi' ? 'PROOF_SUBMITTED' : '');
  const reviewDecision = getApplicantReviewDecision(context.documents || row.dokumen_pendaftar, row.passport_status);
  const allReviewDocsUploaded = reviewDecision.allUploaded;
  const anyReviewDocRejected = reviewDecision.anyRejected;
  const allReviewDocsApproved = reviewDecision.allApproved;
  const order = context.departureOrder || row.departure_order || null;
  const batch = context.departureBatch || row.departure_batch || null;
  const progress = context.studentProgress || row.student_progress || null;
  const departureDocuments = context.departureDocuments || row.student_progress_documents || [];
  const total = Number(order?.total_amount_idr);
  const paid = Number(order?.paid_amount_idr);
  const remaining = Number(order?.remaining_amount_idr);
  const packageFullyPaid = order?.payment_status === 'PAID'
    && Number.isSafeInteger(total) && total > 0
    && Number.isSafeInteger(paid) && paid >= total
    && Number.isSafeInteger(remaining) && remaining <= 0;
  const currentPublishedTypes = new Set((Array.isArray(departureDocuments) ? departureDocuments : [])
    .filter((document) => document?.is_current === true && document?.document_status === 'PUBLISHED')
    .map((document) => String(document?.document_type || '').toUpperCase()));
  const allDepartureDocumentsPublished = DEPARTURE_DOCUMENT_TYPES.every((type) => currentPublishedTypes.has(type));
  const activeOrder = Boolean(order)
    && (order.order_lifecycle_status === undefined || order.order_lifecycle_status === 'ACTIVE')
    && (!batch || !['CLOSED', 'CANCELLED'].includes(batch.status));
  const status = (code, stage) => {
    const definition = CANONICAL_PENDAFTAR_STATUSES[stage - 1];
    return { stage, code, label: definition.label, shortLabel: definition.shortLabel, tone: definition.tone };
  };

  if (packageFullyPaid && allDepartureDocumentsPublished && progress?.progress_status === 'DEPARTED') return status('DEPARTED', 13);
  if (packageFullyPaid && allDepartureDocumentsPublished && progress?.progress_status === 'WAITING_DEPARTURE') return status('WAITING_DEPARTURE', 12);
  if (anyReviewDocRejected) return status('DOCUMENTS_REJECTED', 7);
  if (row.status_pendaftaran === 'Revisi Diajukan') return status('DOCUMENTS_REVISION_SUBMITTED', 8);
  if (packageFullyPaid && allDepartureDocumentsPublished) return status('DEPARTURE_DOCUMENTS_PUBLISHED', 11);
  if (packageFullyPaid) return status('DEPARTURE_PACKAGE_PAID', 10);
  if (row.status_pendaftaran === 'Approved' && activeOrder) return status('DEPARTURE_PACKAGE_IN_PROGRESS', 9);
  if (allReviewDocsApproved) return status('DOCUMENTS_APPROVED', 6);
  if (paymentStatus === 'PAID') {
    return allReviewDocsUploaded && row.status_pendaftaran === 'Submitted'
      ? status('DOCUMENTS_SUBMITTED', 5)
      : status('REGISTRATION_PAID', 4);
  }
  if (paymentStatus === 'PROOF_SUBMITTED') return status('REGISTRATION_PROOF_SUBMITTED', 3);
  return hasSavedRegistrationFormData(row) ? status('DRAFT', 2) : status('LEADS', 1);
}


export function getMissingRejectedApplicantDocumentTypes(documents, passportStatus) {
  return getApplicantReviewDecision(documents, passportStatus).rejectedTypes;
}
