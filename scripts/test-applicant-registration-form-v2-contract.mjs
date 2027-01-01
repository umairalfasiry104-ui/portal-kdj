import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const page = read('app', 'page.js');
const applicantRoute = read('app', 'api', 'pendaftar', 'route.js');
const uploadRoute = read('app', 'api', 'upload-dokumen', 'route.js');
const adminPassportRoute = read('app', 'api', 'admin', 'pendaftar', '[pendaftarId]', 'dokumen', 'route.js');
const adminApplicantRoute = read('app', 'api', 'admin', 'pendaftar', 'route.js');
const security = read('lib', 'security.js');
const migration = read('supabase', 'migrations', '20261227170000_kdj_applicant_registration_form_v2.sql');
const otpRequest = read('app', 'api', 'auth', 'request-otp', 'route.js');

const validation = await import(pathToFileURL(path.join(root, 'lib', 'applicant-document-validation.js')).href);
const {
  MAX_APPLICANT_DOCUMENT_SIZE_BYTES,
  validateApplicantDocumentMetadata,
  hasApplicantDocumentMagicBytes,
  normalizeApplicantDocumentType
} = validation;

assert.equal(MAX_APPLICANT_DOCUMENT_SIZE_BYTES, 5 * 1024 * 1024);
assert.equal(validateApplicantDocumentMetadata({ size: 100, type: 'application/pdf' }).ok, true);
assert.equal(validateApplicantDocumentMetadata({ size: 100, type: 'image/jpeg' }).ok, true);
assert.equal(validateApplicantDocumentMetadata({ size: 100, type: 'image/png' }).ok, true);
assert.equal(validateApplicantDocumentMetadata({ size: 6 * 1024 * 1024, type: 'application/pdf' }).code, 'FILE_TOO_LARGE');
assert.equal(validateApplicantDocumentMetadata({ size: 100, type: 'image/webp' }).code, 'FILE_MIME_NOT_ALLOWED');
assert.equal(hasApplicantDocumentMagicBytes(Buffer.from('%PDF-1.7'), 'application/pdf'), true);
assert.equal(hasApplicantDocumentMagicBytes(Buffer.from([0xff, 0xd8, 0xff, 0xdb]), 'image/jpeg'), true);
assert.equal(hasApplicantDocumentMagicBytes(Buffer.from([137,80,78,71,13,10,26,10]), 'image/png'), true);
assert.equal(hasApplicantDocumentMagicBytes(Buffer.from('not pdf'), 'application/pdf'), false);
assert.equal(normalizeApplicantDocumentType('PASSPORT'), 'paspor');
assert.equal(normalizeApplicantDocumentType('PASPOR'), 'paspor');
assert.equal(normalizeApplicantDocumentType('pasfoto'), 'pasfoto');

assert.match(page, /WIZARD NAVIGATION \(6 HALAMAN PENDAFTARAN\)/);
assert.match(page, /label: 'Data Diri'[\s\S]*?label: 'Pemilihan Kampus & Jurusan'[\s\S]*?label: 'Pembayaran Pendaftaran'[\s\S]*?label: 'Isi Berkas'[\s\S]*?label: 'Paket & Pembayaran'[\s\S]*?label: 'Status Keberangkatan'/);
assert.match(page, /wizardStep === 4[\s\S]*?Isi Berkas Pendaftaran/);
assert.match(page, /wizardStep === 3[\s\S]*?Pembayaran Pendaftaran/);
assert.match(page, /formData\.passport_status === 'SUDAH_ADA'[\s\S]*?id: 'paspor'/);
assert.doesNotMatch(page, /ijazah_original_confirmed/);
assert.match(page, /Scan Ijazah SMA \/ MA \/ Pesantren Sederajat/);
assert.ok(page.includes("id: 'ijazah'") && page.includes('Scan Ijazah SMA / MA / Pesantren Sederajat') && page.includes("req: 'Wajib'"), 'Ijazah label and required badge must be exact.');
assert.doesNotMatch(page, /SKL tidak diterima|IJAZAH ASLI/i);
assert.match(page, /handleSaveStep\('initial_payment'\)/);
assert.match(page, /H2DeparturePackageSelection/);
assert.match(page, /handleSaveStep\('save_h2'\)/);
assert.match(page, /Simpan Pilihan Paket & Buat Tagihan/);
assert.match(page, /Kirim Berkas untuk Verifikasi/);
assert.match(page, /!isAcademicLocked && hasPaidRegistration/);
assert.match(page, /isMinorByBirthDate\(formData\.tanggal_lahir, countdownNow\)/);
const minorHelper = page.match(/function isMinorByBirthDate\(dateOfBirth, nowMs\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(minorHelper, 'Client minor helper must exist.');
const isMinorByBirthDate = new Function(minorHelper + '\nreturn isMinorByBirthDate;')();
const testNowMs = Date.UTC(2026, 11, 31, 5, 0, 0);
assert.equal(isMinorByBirthDate('2000-01-01', testNowMs), false);
assert.equal(isMinorByBirthDate('2010-01-01', testNowMs), true);
assert.equal(isMinorByBirthDate('invalid', testNowMs), false);
assert.equal(isMinorByBirthDate('2010-01-01', null), false);
assert.match(page, /formData\.parent_consent_granted/);
assert.match(page, /validateApplicantDocumentMetadata\(file\)/);

assert.match(applicantRoute, /cleanEmail = typeof email === 'string' \? email\.trim\(\)\.toLowerCase\(\)/);
assert.match(applicantRoute, /normalizeInternationalPhone\(rawParentPhone\)/);
assert.match(applicantRoute, /calculateIsMinor\(tanggal_lahir\)/);
assert.match(applicantRoute, /timeZone: 'Asia\/Jakarta'/);
const serverMinorStart = applicantRoute.indexOf('function isValidDateString(');
const serverMinorEnd = applicantRoute.indexOf('const PARENT_CONSENT_VERSION', serverMinorStart);
assert.ok(serverMinorStart >= 0 && serverMinorEnd > serverMinorStart, 'Server Jakarta-age calculation must exist.');
const serverMinorCode = applicantRoute.slice(serverMinorStart, serverMinorEnd);
const calculateIsMinor = new Function(serverMinorCode + '\nreturn calculateIsMinor;')();
assert.equal(calculateIsMinor('2000-01-01'), false);
assert.equal(calculateIsMinor('2010-01-01'), true);
assert.equal(calculateIsMinor('invalid'), false);
assert.match(applicantRoute, /\(isMinor && !parentConsentGranted\)/);
assert.doesNotMatch(applicantRoute, /originalIjazahConfirmed|ijazah_original_confirmed|ORIGINAL_IJAZAH_REQUIRED/);
assert.match(applicantRoute, /normalizeApplicantDocumentType\(document\.jenis_dokumen\)/);
assert.match(uploadRoute, /normalizeApplicantDocumentType\(d\.jenis_dokumen\)/);
assert.match(adminApplicantRoute, /normalizeApplicantDocumentType\(doc\.jenis_dokumen\)/);
assert.match(applicantRoute, /kdj_start_registration_payment/);
assert.match(applicantRoute, /const isRevisionServer = currentStatusNorm === 'rejected'/);
assert.match(applicantRoute, /getMissingRejectedApplicantDocumentTypes\(docs \|\| \[\], cleanPassportStatus\)/);
assert.match(applicantRoute, /pasfoto: 'Pas Foto'/);
assert.match(applicantRoute, /REJECTED_DOCUMENTS_NOT_REPLACED[\s\S]*?missing_rejected_documents: missingRejectedTypes[\s\S]*?return NextResponse\.json/);
assert.match(applicantRoute, /statusBaru = isRevisionServer \? 'Revisi Diajukan' : 'Submitted'/);
assert.ok(applicantRoute.indexOf("code: 'REJECTED_DOCUMENTS_NOT_REPLACED'") < applicantRoute.indexOf("statusBaru = isRevisionServer ? 'Revisi Diajukan' : 'Submitted'"), 'All rejected documents must be replaced before the revision submission status is persisted.');
assert.ok(applicantRoute.includes("statusBaru = isRevisionServer ? 'Revisi Diajukan' : 'Submitted'"));
assert.match(applicantRoute, /status_pendaftaran: isInitialFinalSubmit \? 'draft_berkas' : statusBaru/);
assert.match(applicantRoute, /if \(isInitialFinalSubmit\)[\s\S]*?status_pendaftaran: 'Submitted'/);
assert.match(applicantRoute, /EMAIL_ALREADY_REGISTERED/);
assert.match(uploadRoute, /REGISTRATION_PAYMENT_REQUIRED/);
assert.match(applicantRoute, /REGISTRATION_PAYMENT_REQUIRED/);
assert.match(uploadRoute, /validateApplicantDocumentMetadata/);
assert.match(uploadRoute, /hasApplicantDocumentMagicBytes/);

assert.match(security, /STANDARD_CAMPUS_MAJORS/);
assert.match(security, /WISE_ONLINE_MAJORS/);
assert.match(security, /Markaz Lughah \(WISE University\)/);
assert.match(security, /normalizeInternationalPhone/);
assert.match(security, /isRegistrationChoiceAllowed/);
assert.match(migration, /ADD COLUMN IF NOT EXISTS email text/);
assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS pendaftar_email_lower_unique_idx/);
assert.match(migration, /BLOCKED_UMUM_CONSULTATION/);
assert.match(migration, /pg_get_functiondef/);
assert.match(migration, /proacl/);
assert.match(migration, /proconfig/);
assert.doesNotMatch(migration, /CREATE TABLE[^;]*(applicants|applicant_documents)/i);

assert.match(adminPassportRoute, /ALLOWED_ADMIN_UPLOAD_ROLES = new Set\(\['Super Admin', 'Admin Verifikator'\]\)/);
assert.match(adminPassportRoute, /uploaded_by_admin_id/);
assert.match(adminPassportRoute, /validateApplicantDocumentMetadata/);
assert.match(adminPassportRoute, /passport_status: 'SUDAH_ADA'/);
assert.match(uploadRoute, /normalizeApplicantDocumentType\(d\.jenis_dokumen\)/);
assert.match(adminApplicantRoute, /normalizeApplicantDocumentType\(doc\.jenis_dokumen\)/);
assert.match(adminPassportRoute, /applicant\.passport_status \|\| 'BELUM_ADA'/, 'Passport status must roll back when signing fails.');
assert.match(adminApplicantRoute, /toViewerAcademicDocumentDto/);
assert.match(adminApplicantRoute, /isViewer[\s\S]*?toViewerAcademicDocumentDto/);
assert.match(read('app', 'admin', 'page.js'), /handleUploadAdminPassport/);
assert.match(read('app', 'admin', 'page.js'), /adminHasPermission\('dokumen\.academic\.review'\)/);
assert.match(adminPassportRoute, /ALLOWED_ADMIN_UPLOAD_ROLES\.has\(auth\.admin\?\.role\)/);
assert.match(adminPassportRoute, /hasAdminPermission\(auth\.admin, 'dokumen\.academic\.review'\)/);

assert.match(security, /'Admin Verifikator': Object\.freeze\(\[[\s\S]*?'pendaftar\.notification\.retry'/);
assert.doesNotMatch(otpRequest, /email/);
assert.match(otpRequest, /phone/);

console.log('[PASS] D-02a contract: shared client/server MIME and 5 MB validation plus server magic bytes.');
console.log('[PASS] D-02a contract: six visible pages, conditional passport, required Ijazah upload and minor consent.');
console.log('[PASS] D-02a contract: invoice/referral snapshot before academic upload; PAID gates academic upload and final submit.');
console.log('[PASS] D-02a contract: Admin passport upload RBAC and Viewer preview-only boundary.');
console.log('[PASS] D-02a contract: legacy campus values and Admin Verifikator notification retry remain preserved.');
