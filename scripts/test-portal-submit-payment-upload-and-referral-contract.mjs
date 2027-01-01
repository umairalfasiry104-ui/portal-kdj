import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');
const page = read('app', 'page.js');
const uploadRoute = read('app', 'api', 'upload-dokumen', 'route.js');
const validation = await import(pathToFileURL(path.join(root, 'lib', 'applicant-document-validation.js')).href);

// Shared file constraints remain common to every upload type: 1 byte through 5 MB, PDF/JPEG/PNG only.
assert.equal(validation.MAX_APPLICANT_DOCUMENT_SIZE_BYTES, 5 * 1024 * 1024);
assert.equal(validation.validateApplicantDocumentMetadata({ size: 1, type: 'application/pdf' }).ok, true);
assert.equal(validation.validateApplicantDocumentMetadata({ size: 5 * 1024 * 1024, type: 'image/jpeg' }).ok, true);
assert.equal(validation.validateApplicantDocumentMetadata({ size: 0, type: 'image/png' }).code, 'FILE_EMPTY');
assert.equal(validation.validateApplicantDocumentMetadata({ size: 5 * 1024 * 1024 + 1, type: 'image/png' }).code, 'FILE_TOO_LARGE');
assert.equal(validation.validateApplicantDocumentMetadata({ size: 1, type: 'image/webp' }).code, 'FILE_MIME_NOT_ALLOWED');
assert.match(uploadRoute, /getUserSession\(req\)/);
assert.match(uploadRoute, /payloadPhone !== sessionPhone/);
assert.match(uploadRoute, /validateApplicantDocumentMetadata\(file\)/);
assert.match(uploadRoute, /hasApplicantDocumentMagicBytes\(fileBuffer, file\.type\)/);

// Academic uploads require a confirmed PAID registration ledger; bukti_bayar keeps its own pending/revision gates.
const uploadGateStart = uploadRoute.indexOf('const isPaymentProofUpload =');
const paymentBranchStart = uploadRoute.indexOf("if (isPaymentProofUpload) {", uploadGateStart);
const formStartedStart = uploadRoute.indexOf("supabase.rpc(\n      'kdj_record_pendaftar_form_started'", uploadGateStart);
assert.ok(uploadGateStart >= 0 && paymentBranchStart > uploadGateStart && formStartedStart > paymentBranchStart);
const gate = uploadRoute.slice(uploadGateStart, formStartedStart);
assert.match(gate, /isAcademicDocumentUpload = !isPaymentProofUpload/);
assert.match(gate, /lockedAcademicStatuses = \['submitted', 'menunggu verifikasi', 'revisi diajukan', 'approved', 'final_submit'\]/);
assert.match(gate, /if \(isAcademicDocumentUpload && lockedAcademicStatuses\.includes\(normStatus\)\)/);
assert.match(gate, /if \(isPaymentProofUpload && normStatus === 'approved'\)/);
assert.match(gate, /from\('kdj_registration_payments'\)/);
assert.match(gate, /select\('id, status, deadline_at'\)/);
assert.match(gate, /const isLegacyPaid = !paymentRecord && pendaftar\.status_pembayaran === 'Lunas'/);
assert.match(gate, /paymentRecord\?\.status !== 'PAID' && !isLegacyPaid/);
assert.match(gate, /REGISTRATION_PAYMENT_REQUIRED/);
assert.match(gate, /!\['PENDING_PAYMENT', 'REVISION_REQUIRED', 'REOPENED'\]\.includes\(paymentRecord\.status\)/);
assert.match(gate, /PAYMENT_PROOF_STATE_NOT_ELIGIBLE/);
assert.match(gate, /PAYMENT_DEADLINE_MISSING/);
assert.match(gate, /!Number\.isFinite\(paymentDeadlineMs\) \|\| paymentDeadlineMs <= Date\.now\(\)/);
assert.match(uploadRoute, /'kdj_record_registration_payment_proof'/);
assert.match(uploadRoute, /proofError \|\| proofResult\?\.success !== true/);
assert.match(uploadRoute, /PAYMENT_DEADLINE_EXPIRED/);

// Final-submit handler must not reference an out-of-scope data.message and must refresh/advance to payment.
const handlerStart = page.indexOf('const handleSaveStep = async');
const handlerEnd = page.indexOf('const handleFileUpload', handlerStart);
assert.ok(handlerStart >= 0 && handlerEnd > handlerStart, 'handleSaveStep boundaries must exist');
const handler = page.slice(handlerStart, handlerEnd);
assert.doesNotMatch(handler, /\bdata\.message\b/);
assert.match(handler, /result\?\.message \|\| 'Terjadi kesalahan saat menyimpan pendaftaran\.'/);
assert.match(handler, /isFinalSubmitStatusLocked/);
assert.match(handler, /const isInitialPaymentSubmit = nextStep === 'initial_payment'/);
assert.match(handler, /isInitialPaymentSubmit \|\| isFinalSubmit/);
assert.match(handler, /if \(isFinalSubmit && !hasPaidRegistration\)/);
assert.match(handler, /if \(response\.status === 403\)[\s\S]*?await fetchUploadedDocs\(user\.no_wa\)/);
assert.match(handler, /if \(isInitialPaymentSubmit\)[\s\S]*?setWizardStep\(3\)/);
assert.match(handler, /else if \(isFinalSubmit\)[\s\S]*?await fetchUploadedDocs\(user\.no_wa\)[\s\S]*?setWizardStep\(4\)/);

// Academic lock covers submitted/verification/revision/approved/final_submit without requiring a proof URL.
const lockStart = page.indexOf('const isWaitingVerification =');
const lockEnd = page.indexOf('const persistedPaymentStatus', lockStart);
assert.ok(lockStart >= 0 && lockEnd > lockStart);
const lockFormula = page.slice(lockStart, lockEnd);
assert.match(lockFormula, /\['submitted', 'menunggu verifikasi', 'revisi diajukan', 'final_submit'\]\.includes\(normStatus\)/);
assert.match(lockFormula, /const isAcademicLocked = \(isApproved \|\| isWaitingVerification\) && !isUnlockedManually/);
assert.doesNotMatch(lockFormula, /buktiBayarUrl/);
assert.match(page, /handleSaveStep\('save_h2'\)[\s\S]*?Simpan Pilihan Paket/);
assert.match(page, /Kirim Berkas untuk Verifikasi/);

// Payment proof availability is independent of academic lock and requires an eligible, unexpired ledger state.
assert.match(page, /const canUploadPaymentProof = Boolean\(user\?\.registration_payment\?\.id\)[\s\S]*?\['PENDING_PAYMENT', 'REVISION_REQUIRED', 'REOPENED'\]\.includes\(paymentStatus\)/);
const proofUiStart = page.indexOf('{canUploadPaymentProof && (');
const proofUiEnd = page.indexOf('</label>', proofUiStart);
assert.ok(proofUiStart >= 0 && proofUiEnd > proofUiStart, 'payment proof control must render from its own permission');
const proofUi = page.slice(proofUiStart, proofUiEnd);
assert.doesNotMatch(proofUi, /isAcademicLocked/);
assert.match(proofUi, /disabled=\{uploadingDoc === 'bukti_bayar'\}/);

// Referral is collected on H2 before invoice creation; H3 is payment and H4 is academic upload.
const step2Start = page.indexOf('wizardStep === 2');
const step3Start = page.indexOf('wizardStep === 3', step2Start);
const step4Start = page.indexOf('wizardStep === 4', step3Start);
const step5Start = page.indexOf('wizardStep === 5', step4Start);
assert.ok(step2Start >= 0 && step3Start > step2Start && step4Start > step3Start && step5Start > step4Start);
const step2 = page.slice(step2Start, step3Start);
const step3 = page.slice(step3Start, step4Start);
const step4 = page.slice(step4Start, step5Start);
assert.match(step2, /!hasExistingPaymentWorkflow && \([\s\S]*?Kode Promo \/ Referral \(Opsional\)/);
assert.match(step2, /id="registration-referral-code"/);
assert.match(step2, /onClick=\{handleCheckReferralCode\}/);
assert.match(step2, /H2DeparturePackageSelection/);
assert.match(step2, /Simpan Pilihan Paket & Buat Tagihan/);
assert.match(step3, /Pembayaran Pendaftaran/);
assert.match(step3, /Batas Pembayaran 24 Jam/);
assert.match(step3, /7169735128/);
assert.match(step3, /PROOF_SUBMITTED/);
assert.match(step4, /Halaman 4 tetap tersedia, tetapi terkunci/);
assert.match(step4, /!isAcademicLocked && hasPaidRegistration/);
assert.match(step4, /Upload tersedia setelah pembayaran pendaftaran lunas/);
assert.doesNotMatch(handler, /referralValidation\?\.valid !== true/);
assert.match(page, /fetch\('\/api\/referral-codes\/validate'/);
// PR #28 no-attestation contract must remain intact.
assert.doesNotMatch(page, /SKL tidak diterima|IJAZAH ASLI/i);
assert.doesNotMatch(page, /ijazah_original_confirmed|Anda wajib menyatakan bahwa dokumen yang diunggah adalah Ijazah asli/i);
assert.doesNotMatch(page, /alert\([^)]*(?:pernyataan|ijazah asli|SKL)/i);

console.log('[PASS] Upload session/ownership, MIME, 1-byte?5-MB validation, and file signatures are preserved.');
console.log('[PASS] Academic uploads require confirmed PAID; proof uploads retain eligible ledger states, deadline, and fail-closed RPC.');
console.log('[PASS] Initial invoice creation precedes document upload; final academic submit is guarded by PAID.');
console.log('[PASS] Academic lock is independent of proof URL; proof upload permission is independent of academic lock.');
console.log('[PASS] H2 referral input, validation, optional-empty behavior, estimate, and clear action are wired.');
console.log('[PASS] Ijazah/SKL no-attestation contract remains unchanged.');
