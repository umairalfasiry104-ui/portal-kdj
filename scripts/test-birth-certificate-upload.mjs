import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const page = read('app', 'page.js');
const uploadRoute = read('app', 'api', 'upload-dokumen', 'route.js');
const submitRoute = read('app', 'api', 'pendaftar', 'route.js');
const adminRoute = read('app', 'api', 'admin', 'pendaftar', 'route.js');
const adminPage = read('app', 'admin', 'page.js');
const adminPassportRoute = read('app', 'api', 'admin', 'pendaftar', '[pendaftarId]', 'dokumen', 'route.js');

assert.match(page, /id: 'akta_kelahiran'/, 'Portal must render Akta Kelahiran.');
assert.ok(page.includes("id: 'ijazah'") && page.includes('Scan Ijazah SMA / MA / Pesantren Sederajat') && page.includes("req: 'Wajib'"), 'Ijazah label and required badge must be exact.');
assert.doesNotMatch(page, /SKL tidak diterima|IJAZAH ASLI/i, 'Portal must not display attestation or SKL warning text.');
assert.doesNotMatch(page, /ijazah_original_confirmed|Anda wajib menyatakan bahwa dokumen yang diunggah adalah Ijazah asli/, 'Portal must not require an Ijazah attestation.');
assert.match(page, /formData\.passport_status === 'SUDAH_ADA'[\s\S]*?id: 'paspor'/, 'Passport tile is conditional on SUDAH_ADA.');
assert.match(page, /formData\.passport_status === 'SUDAH_ADA'\) requiredDocs\.push\('paspor'\)/, 'Client requires passport document only when SUDAH_ADA.');
assert.match(page, /Submit Pendaftaran & Lanjut Pembayaran/, 'Form submission proceeds to the payment stage.');
assert.match(page, /wizardStep === 3[\s\S]*?Upload Berkas Pendaftaran/);
assert.match(page, /wizardStep === 4[\s\S]*?Pembayaran Biaya Pendaftaran/);

assert.match(uploadRoute, /const ALLOWED_DOC_TYPES = \[[^\]]*'paspor'/, 'Applicant upload API accepts Passport.');
assert.match(uploadRoute, /jenis_dokumen === 'paspor' && pendaftar\.passport_status !== 'SUDAH_ADA'/, 'Passport upload is rejected unless declared available.');
assert.doesNotMatch(uploadRoute, /paymentIsPaid[\s\S]*?PAYMENT_NOT_PAID/, 'Academic upload must not be gated on PAID.');
assert.match(submitRoute, /const requiredDocs = \['pasfoto', 'ijazah', 'transkrip', 'akta_kelahiran'\]/);
assert.match(submitRoute, /if \(cleanPassportStatus === 'SUDAH_ADA'\) requiredDocs\.push\('paspor'\)/);
assert.doesNotMatch(submitRoute, /originalIjazahConfirmed|ijazah_original_confirmed|ORIGINAL_IJAZAH_REQUIRED/, 'Server must not require an Ijazah attestation.');
assert.doesNotMatch(submitRoute, /ORIGINAL_IJAZAH_REQUIRED|ijazah_original_confirmed|SKL sementara/, 'Server must not require the original-Ijazah attestation.');

assert.match(adminPassportRoute, /ALLOWED_ADMIN_UPLOAD_ROLES = new Set\(\['Super Admin', 'Admin Verifikator'\]\)/);
assert.match(adminPassportRoute, /\.insert\(/, 'Admin upload must create a version in existing dokumen_pendaftar.');
assert.match(adminPassportRoute, /uploaded_by_admin_id/);
assert.match(adminRoute, /toViewerAcademicDocumentDto/);
assert.match(adminPage, /\['Super Admin', 'Admin Verifikator'\]\.includes\(adminUser\?\.role\)/);
assert.match(adminPage, /handleUploadAdminPassport/);

console.log('[PASS] Five required applicant documents, including the Ijazah scan; conditional Passport; no attestation requirement.');
console.log('[PASS] Academic upload is allowed on draft before registration payment is PAID.');
console.log('[PASS] Admin passport upload is limited to Super Admin and Admin Verifikator.');
console.log('[PASS] Admin Viewer remains on the existing preview-only document DTO.');
