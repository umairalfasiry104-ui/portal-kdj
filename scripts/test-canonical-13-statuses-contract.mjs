import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CANONICAL_PENDAFTAR_STATUSES,
  getCanonicalPendaftarDisplayStatus,
  getMissingRejectedApplicantDocumentTypes,
  getApplicantReviewDecision,
  getAutomaticApplicantReviewStatus,
  getRequiredApplicantReviewDocumentTypes
} from '../lib/pendaftar-completeness.js';

const status = (row = {}, context = {}) => getCanonicalPendaftarDisplayStatus(row, context).stage;
const docs3 = (state = 'pending') => [
  { jenis_dokumen: 'ijazah', status_dokumen: state },
  { jenis_dokumen: 'transkrip', status_dokumen: state },
  { jenis_dokumen: 'akta_kelahiran', status_dokumen: state }
];
const docs4 = (state = 'pending') => [...docs3(state), { jenis_dokumen: 'pasfoto', status_dokumen: state }];
const docs5 = (state = 'pending') => [...docs4(state), { jenis_dokumen: 'paspor', status_dokumen: state }];
const paid = { registrationPayment: { status: 'PAID' } };
const order = { departureOrder: { payment_status: 'PAID', total_amount_idr: 100, paid_amount_idr: 100, remaining_amount_idr: 0, order_lifecycle_status: 'ACTIVE' } };
const selectedOrder = { departureOrder: { payment_status: 'PENDING', total_amount_idr: 100, paid_amount_idr: 0, remaining_amount_idr: 100, order_lifecycle_status: 'ACTIVE' } };
const departureDocs = ['LOA', 'SUKETMAH', 'VISA', 'TICKET'].map((document_type) => ({ document_type, document_status: 'PUBLISHED', is_current: true }));

assert.equal(CANONICAL_PENDAFTAR_STATUSES.length, 13);
assert.deepEqual(CANONICAL_PENDAFTAR_STATUSES.map((item) => item.stage), Array.from({ length: 13 }, (_, index) => index + 1));
assert.equal(status({}), 1, 'OTP-only applicant is Leads');
assert.equal(status({ nama_lengkap: 'Saved H1' }), 2, 'any saved H1/H2 form field is Draft');
assert.equal(status({}, { registrationPayment: { status: 'PROOF_SUBMITTED' } }), 3);
assert.equal(status({}, paid), 4, 'PAID without required uploads is Pendaftaran Lunas');
assert.equal(status({ email: 'otp@example.invalid' }), 1, 'OTP email alone is not saved H1/H2 form data');
assert.deepEqual(getRequiredApplicantReviewDocumentTypes('BELUM_ADA'), ['pasfoto', 'ijazah', 'transkrip', 'akta_kelahiran']);
assert.deepEqual(getRequiredApplicantReviewDocumentTypes('SUDAH_ADA'), ['pasfoto', 'paspor', 'ijazah', 'transkrip', 'akta_kelahiran']);
assert.equal(status({ passport_status: 'BELUM_ADA', status_pendaftaran: 'draft_berkas' }, { ...paid, documents: docs4() }), 4, 'uploaded but not submitted documents remain at stage 4');
assert.equal(status({ passport_status: 'BELUM_ADA', status_pendaftaran: 'Submitted' }, { ...paid, documents: docs4() }), 5);
const belumAdaThreeOfFour = getApplicantReviewDecision([...docs3('approved'), { jenis_dokumen: 'pasfoto', status_dokumen: 'pending' }], 'BELUM_ADA');
assert.deepEqual(belumAdaThreeOfFour.pendingTypes, ['pasfoto'], 'BELUM_ADA 3/4 leaves PAS FOTO pending');
assert.equal(getAutomaticApplicantReviewStatus('Submitted', belumAdaThreeOfFour), 'Submitted');
assert.equal(status({ passport_status: 'BELUM_ADA', status_pendaftaran: 'Submitted' }, { ...paid, documents: [...docs3('approved'), { jenis_dokumen: 'pasfoto', status_dokumen: 'pending' }] }), 5, 'BELUM_ADA 3/4 Approved is not Approved');
const belumAdaFourOfFour = getApplicantReviewDecision(docs4('approved'), 'BELUM_ADA');
assert.equal(belumAdaFourOfFour.allApproved, true);
assert.equal(getAutomaticApplicantReviewStatus('Submitted', belumAdaFourOfFour), 'Approved');
assert.equal(status({ passport_status: 'BELUM_ADA' }, { ...paid, documents: docs4('approved') }), 6, 'BELUM_ADA requires 4/4 Approved');
const sudahAdaFourOfFive = getApplicantReviewDecision([...docs3('approved'), { jenis_dokumen: 'pasfoto', status_dokumen: 'pending' }, { jenis_dokumen: 'paspor', status_dokumen: 'approved' }], 'SUDAH_ADA');
assert.deepEqual(sudahAdaFourOfFive.pendingTypes, ['pasfoto'], 'SUDAH_ADA 4/5 leaves PAS FOTO pending');
assert.equal(getAutomaticApplicantReviewStatus('Submitted', sudahAdaFourOfFive), 'Submitted');
assert.equal(status({ passport_status: 'SUDAH_ADA', status_pendaftaran: 'Submitted' }, { ...paid, documents: [...docs3('approved'), { jenis_dokumen: 'pasfoto', status_dokumen: 'pending' }, { jenis_dokumen: 'paspor', status_dokumen: 'approved' }] }), 5, 'SUDAH_ADA 4/5 Approved is not Approved');
const sudahAdaFiveOfFive = getApplicantReviewDecision(docs5('approved'), 'SUDAH_ADA');
assert.equal(sudahAdaFiveOfFive.allApproved, true);
assert.equal(getAutomaticApplicantReviewStatus('Submitted', sudahAdaFiveOfFive), 'Approved');
assert.equal(status({ passport_status: 'SUDAH_ADA' }, { ...paid, documents: docs5('approved') }), 6, 'SUDAH_ADA requires 5/5 Approved');
const rejectedPasfoto = getApplicantReviewDecision([...docs3('approved'), { jenis_dokumen: 'pasfoto', status_dokumen: 'rejected' }], 'BELUM_ADA');
assert.equal(rejectedPasfoto.anyRejected, true);
assert.equal(getAutomaticApplicantReviewStatus('Submitted', rejectedPasfoto), 'Rejected', 'Rejected PAS FOTO takes precedence on Save');
assert.equal(status({ passport_status: 'BELUM_ADA' }, { ...paid, documents: [...docs3('approved'), { jenis_dokumen: 'pasfoto', status_dokumen: 'rejected' }] }), 7, 'Rejected PAS FOTO wins canonical stage');
assert.equal(status({ status_pendaftaran: 'Revisi Diajukan', passport_status: 'BELUM_ADA' }, { ...paid, documents: docs4() }), 8);
assert.equal(status({ status_pendaftaran: 'Approved', passport_status: 'BELUM_ADA' }, { ...paid, documents: docs4('approved'), ...selectedOrder }), 9, 'active package order advances to stage 9');
assert.equal(status({ status_pendaftaran: 'Approved' }, { ...paid, ...order, departureOrder: { ...order.departureOrder, payment_status: 'PAID' } }), 10, 'fully paid with no published docs is stage 10');
assert.equal(status({ status_pendaftaran: 'Approved' }, { ...paid, ...order, departureDocuments: departureDocs.slice(0, 3) }), 10, 'three published documents are insufficient for stage 11');
assert.equal(status({ status_pendaftaran: 'Approved' }, { ...paid, ...order, departureDocuments: departureDocs.slice(0, 3), studentProgress: { progress_status: 'WAITING_DEPARTURE' } }), 10, 'stage 12 also requires all four published documents');
assert.equal(status({ status_pendaftaran: 'Approved' }, { ...paid, ...order, departureDocuments: departureDocs.slice(0, 3), studentProgress: { progress_status: 'DEPARTED' } }), 10, 'stage 13 also requires all four published documents');
assert.equal(status({ status_pendaftaran: 'Approved' }, { ...paid, ...order, departureDocuments: departureDocs }), 11, 'stage 11 requires all four current PUBLISHED documents');
assert.equal(status({ status_pendaftaran: 'Approved' }, { ...paid, ...order, departureDocuments: departureDocs, studentProgress: { progress_status: 'WAITING_DEPARTURE' } }), 12);
assert.equal(status({ status_pendaftaran: 'Approved' }, { ...paid, ...order, departureDocuments: departureDocs, studentProgress: { progress_status: 'DEPARTED' } }), 13);
assert.equal(status({ status_pendaftaran: 'Approved' }, { ...paid, ...order, studentProgress: { progress_status: 'WAITING_DEPARTURE' } }), 10, 'WAITING_DEPARTURE cannot bypass four published documents');
assert.equal(status({ status_pendaftaran: 'Approved' }, { ...paid, ...order, departureDocuments: departureDocs.slice(0, 3), studentProgress: { progress_status: 'DEPARTED' } }), 10, 'DEPARTED cannot bypass the four published documents');
assert.deepEqual(getMissingRejectedApplicantDocumentTypes([
  { id: 'a', jenis_dokumen: 'ijazah', status_dokumen: 'rejected', created_at: '2026-01-01' },
  { id: 'b', jenis_dokumen: 'ijazah', status_dokumen: 'pending', created_at: '2026-01-02' },
  { id: 'c', jenis_dokumen: 'transkrip', status_dokumen: 'rejected', created_at: '2026-01-01' }
], 'BELUM_ADA'), ['transkrip'], 'every rejected document type must be replaced');
const partialPhotoRevision = [
  { id: 'photo-old', jenis_dokumen: 'pasfoto', status_dokumen: 'rejected', created_at: '2026-01-01' },
  { id: 'ijazah-old', jenis_dokumen: 'ijazah', status_dokumen: 'rejected', created_at: '2026-01-01' },
  { id: 'ijazah-new', jenis_dokumen: 'ijazah', status_dokumen: 'pending', created_at: '2026-01-02' }
];
assert.deepEqual(getMissingRejectedApplicantDocumentTypes(partialPhotoRevision, 'BELUM_ADA'), ['pasfoto'], 'partial revision must remain Rejected until PAS FOTO is replaced');
const fullPhotoRevision = [...partialPhotoRevision, { id: 'photo-new', jenis_dokumen: 'pasfoto', status_dokumen: 'pending', created_at: '2026-01-02' }];
assert.deepEqual(getMissingRejectedApplicantDocumentTypes(fullPhotoRevision, 'BELUM_ADA'), [], 'all rejected document types, including PAS FOTO, must be replaced before Revisi Diajukan');

const adminPage = readFileSync(new URL('../app/admin/page.js', import.meta.url), 'utf8');
const adminApi = readFileSync(new URL('../app/api/admin/pendaftar/route.js', import.meta.url), 'utf8');
const applicantApi = readFileSync(new URL('../app/api/pendaftar/route.js', import.meta.url), 'utf8');
const uploadApi = readFileSync(new URL('../app/api/upload-dokumen/route.js', import.meta.url), 'utf8');
const progressApi = readFileSync(new URL('../app/api/student-progress/route.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../app/page.js', import.meta.url), 'utf8');

assert.match(adminPage, /getLatestReviewDocuments\(docUpdates, selectedUser\?.passport_status\)/);
assert.match(adminPage, /is_missing_upload: true/);
assert.match(adminPage, /pasfoto: 'PAS FOTO'/);
assert.match(adminPage, /disabled=\{!doc\.id\}/);
assert.match(adminPage, /getPortalDocumentProgress\(item\.dokumen_pendaftar, item\.passport_status\)/);
const adminReviewSelect = adminPage.match(/<select\s+disabled=\{!doc\.id\}[\s\S]*?<\/select>/)?.[0] || '';
const adminReviewOptions = [...adminReviewSelect.matchAll(/<option value="([^"]+)"/g)].map((match) => match[1]);
assert.deepEqual(adminReviewOptions, ['__unreviewed', 'approved', 'rejected'], 'Document review may only choose Approved or Rejected, with a neutral unreviewed placeholder.');
assert.doesNotMatch(adminReviewSelect, /Revisi/i);
assert.match(adminPage, /doc\.preview_url \?[\s\S]*?Preview Dokumen/);
assert.match(adminPage, /doc\.file_path \?[\s\S]*?Buka Berkas/);
assert.match(adminPage, /<option value="approved">Approved<\/option>[\s\S]*?<option value="rejected">Rejected<\/option>/);
assert.doesNotMatch(adminPage, /<option value="pending">Pending<\/option>/);
assert.match(adminPage, /Status Pendaftaran Otomatis/);
assert.doesNotMatch(adminPage, /UBAH STATUS PENDAFTARAN|Ubah Status Pendaftaran/);
assert.match(adminPage, /adminUser\?.role === 'Super Admin'[\s\S]*?<details[\s\S]*?Override Status Darurat \(Super Admin\)/);
assert.match(adminPage, /adminHasPermission\('pendaftar\.verification\.write'\)[\s\S]*?type=\"submit\"[\s\S]*?Simpan/);
assert.match(adminPage, /adminHasPermission\('pendaftar\.catatan_admin\.write'\)/);
assert.match(adminPage, /adminHasPermission\('dokumen\.academic\.review'\)/);
assert.match(adminPage, /adminUser\?\.role === 'Admin Viewer'[\s\S]*?Mode Read-Only/);
assert.match(adminApi, /hasEmergencyOverride && role !== 'Super Admin'/);
assert.match(adminApi, /override_reason\.trim\(\)\.length\s*<\s*3/);
assert.match(adminApi, /cleanAdminNote\.length > 2000/);
assert.match(adminApi, /getRequiredApplicantReviewDocumentTypes\(existing\.passport_status\)/);
assert.match(adminApi, /getApplicantReviewDecision\(applicantDocs, existing\.passport_status, docUpdates\)/);
assert.match(adminApi, /getAutomaticApplicantReviewStatus\(finalStatusRegistration, reviewDecision\)/);
assert.match(adminApi, /review_pending_documents: reviewPendingDocuments/);
assert.match(adminApi, /4 dokumen tanpa paspor, 5 dokumen jika paspor tersedia/);
assert.match(adminApi, /const hasReviewSubmission = Object\.prototype\.hasOwnProperty\.call\(body, 'doc_updates'\)/);
assert.match(adminApi, /if \(hasReviewSubmission \|\| \(hasRegistrationChange/);
assert.match(adminApi, /if \(!hasRegistrationChange && hasReviewSubmission && !anyRejected && !allApproved\)/);
assert.match(adminApi, /getAutomaticApplicantReviewStatus\(finalStatusRegistration, reviewDecision\)/);
assert.match(adminApi, /pendingTypes\.map\(\(type\) => REVIEW_DOCUMENT_LABELS\[type\]/);
assert.match(adminApi, /kdj_admin_update_pendaftar_with_docs_and_notification/);
const existingLookupIndex = adminApi.indexOf('const { data: existing, error: findError }');
const existingNoteIndex = adminApi.indexOf("let cleanAdminNote = existing.catatan_admin || '';");
assert.ok(existingLookupIndex >= 0 && existingNoteIndex > existingLookupIndex, 'Admin update must fetch the applicant row before reading catatan_admin to avoid a temporal-dead-zone ReferenceError.');
const saveHandlerStart = adminPage.indexOf('const handleUpdateAndNotify = async (e) => {');
const nextHandlerStart = adminPage.indexOf('\n    const handleLogoutAdmin', saveHandlerStart);
const saveHandler = saveHandlerStart >= 0 && nextHandlerStart > saveHandlerStart
  ? adminPage.slice(saveHandlerStart, nextHandlerStart)
  : '';
assert.match(saveHandler, /finally\s*\{\s*setLoading\(false\);\s*\}/, 'The admin save button must always leave its saving state after a failed request.');
assert.match(adminApi, /console\.error\('\[-\] Error \/api\/admin\/pendaftar POST:', \{ code: error\?\.code \?\? null \}\)/, 'Update errors must log only the structured database error code.');
assert.match(applicantApi, /getMissingRejectedApplicantDocumentTypes\(docs \|\| \[\], cleanPassportStatus\)/);
assert.match(applicantApi, /pasfoto: 'Pas Foto'/);
assert.match(applicantApi, /let statusBaru = isRevisionServer\s*\? 'Rejected'/);
const revisionReplacementGuard = applicantApi.indexOf('REJECTED_DOCUMENTS_NOT_REPLACED');
const revisionSubmittedStatus = applicantApi.indexOf("statusBaru = isRevisionServer ? 'Revisi Diajukan' : 'Submitted'");
assert.ok(revisionReplacementGuard >= 0 && revisionSubmittedStatus > revisionReplacementGuard, 'Revisi Diajukan must only be set after every rejected document has been replaced.');
assert.match(applicantApi, /REJECTED_DOCUMENTS_NOT_REPLACED/);
assert.match(applicantApi, /missing_rejected_documents: missingRejectedTypes/);
assert.match(uploadApi, /paymentRecord\?\.status !== 'PAID' && !isLegacyPaid/);
assert.match(progressApi, /\['WAITING_DEPARTURE', 'DEPARTED'\]\.includes\(body\.progress_status\)/);
assert.match(progressApi, /DEPARTURE_DOCUMENTS_NOT_PUBLISHED/);
assert.match(progressApi, /is_package_paid: isPackagePaid/);
assert.match(progressApi, /all_required_documents_published: allRequiredDocumentsPublished/);
assert.match(adminPage, /!studentProgressInfo\?\.is_package_paid \|\| !studentProgressInfo\?\.all_required_documents_published/);
assert.ok(page.includes('Tahap Pendaftaran Terpadu ' + String.fromCharCode(0x00b7) + ' {user.canonical_status.stage}/13'), 'Portal stage label must use the Unicode middle dot separator.');
assert.doesNotMatch(page, /Tahap Pendaftaran Terpadu \?/);
assert.match(page, /user?.missing_rejected_documents/);
assert.match(page, /wizardStep === 1[\s\S]*?wizardStep === 6/);

console.log('[PASS] Canonical 13-stage status helper: stages 1-13 and all specified branches.');
console.log('[PASS] 4/4 and 5/5 document review, PAS FOTO Rejected precedence, and all-file revision replacement.');
console.log('[PASS] Admin Save-only review, two document decisions, Super Admin emergency override, and Viewer read-only contract.');
console.log('[PASS] WAITING_DEPARTURE/DEPARTED remain gated by full payment and four published documents.');
console.log('[PASS] Six-page wizard routing remains present.');
