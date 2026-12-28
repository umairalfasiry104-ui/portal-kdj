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
assert.match(page, /id: 'ijazah'[\s\S]*?IJAZAH ASLI|Scan IJAZAH ASLI/, 'Portal must clearly label original Ijazah as required.');
assert.match(page, /SKL sementara atau surat keterangan lulus tidak diterima/i, 'Portal must explicitly reject temporary SKL.');
assert.match(page, /ijazah_original_confirmed/, 'Applicant must attest that the upload is an original Ijazah scan.');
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
assert.match(submitRoute, /!originalIjazahConfirmed/, 'Server requires original-Ijazah attestation.');
assert.match(submitRoute, /SKL sementara/, 'Server response explains original diploma requirement.');

assert.match(adminPassportRoute, /ALLOWED_ADMIN_UPLOAD_ROLES = new Set\(\['Super Admin', 'Admin Verifikator'\]\)/);
assert.match(adminPassportRoute, /\.insert\(/, 'Admin upload must create a version in existing dokumen_pendaftar.');
assert.match(adminPassportRoute, /uploaded_by_admin_id/);
assert.match(adminRoute, /toViewerAcademicDocumentDto/);
assert.match(adminPage, /\['Super Admin', 'Admin Verifikator'\]\.includes\(adminUser\?\.role\)/);
assert.match(adminPage, /handleUploadAdminPassport/);

console.log('[PASS] Five applicant documents, conditional Passport and original-Ijazah requirement.');
console.log('[PASS] Academic upload is allowed on draft before registration payment is PAID.');
console.log('[PASS] Admin passport upload is limited to Super Admin and Admin Verifikator.');
console.log('[PASS] Admin Viewer remains on the existing preview-only document DTO.');
