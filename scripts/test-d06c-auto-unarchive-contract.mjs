import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const migration = read('supabase/migrations/20261228163000_kdj_auto_archive_and_daily_report_v1.sql');
const requestOtp = read('app/api/auth/request-otp/route.js');
const verifyOtp = read('app/api/auth/verify-otp/route.js');
const pendaftarRoute = read('app/api/pendaftar/route.js');
const uploadRoute = read('app/api/upload-dokumen/route.js');
const archivePanel = read('app/admin/arsip/AdminArchivePanel.jsx');
const packageJson = JSON.parse(read('package.json'));
const testRunner = read('scripts/run-local-tests.mjs');

// 1. Exact RPC signatures in migration #17 match caller parameter names.
assert.match(
    migration,
    /CREATE OR REPLACE FUNCTION public\.kdj_auto_unarchive_pendaftar\(\s*p_pendaftar_id uuid,\s*p_source text,\s*p_reason text DEFAULT NULL\s*\)/
);
assert.match(
    migration,
    /CREATE OR REPLACE FUNCTION public\.kdj_record_pendaftar_form_started\(\s*p_pendaftar_id uuid\s*\)/
);
assert.match(
    migration,
    /p_source NOT IN \('AUTO_OTP_LOGIN', 'AUTO_WHATSAPP_INBOUND'\)/
);
console.log('[PASS] Migrasi #17 menyediakan signature exact kdj_auto_unarchive_pendaftar & kdj_record_pendaftar_form_started.');

// 2. OTP request must NEVER unarchive or touch form_started_at.
assert.doesNotMatch(requestOtp, /kdj_auto_unarchive_pendaftar/);
assert.doesNotMatch(requestOtp, /kdj_record_pendaftar_form_started/);

// 3. OTP verify calls AUTO_OTP_LOGIN only after OTP consumption succeeds,
//    fails closed on error (503 for archived, throws for active), and never
//    exposes archived_at in customer DTO or sets form_started_at for new accounts.
const otpValidCheckIdx = verifyOtp.indexOf('if (!otpResult.valid)');
const unarchiveCallIdx = verifyOtp.indexOf("'kdj_auto_unarchive_pendaftar'");
const setCookieIdx = verifyOtp.indexOf('setUserSessionCookie(response, user)');
assert.ok(otpValidCheckIdx > 0, 'OTP validation check missing.');
assert.ok(unarchiveCallIdx > otpValidCheckIdx, 'AUTO_OTP_LOGIN must only run after OTP succeeds.');
assert.ok(setCookieIdx > unarchiveCallIdx, 'Session cookie must not be issued before unarchive completes.');
assert.match(verifyOtp, /\.select\(`\$\{CUSTOMER_USER_COLUMNS\}, archived_at`\)/);
const customerColsBlock = verifyOtp.match(/const CUSTOMER_USER_COLUMNS = \[([\s\S]*?)\]\.join/)?.[1] || '';
assert.doesNotMatch(customerColsBlock, /archived_at/);
const customerDtoBlock = verifyOtp.match(/function toCustomerUserDto\(record\) \{([\s\S]*?)\n\}/)?.[1] || '';
assert.doesNotMatch(customerDtoBlock, /archived_at/);
assert.match(verifyOtp, /p_pendaftar_id: userRecord\.id/);
assert.match(verifyOtp, /p_source: 'AUTO_OTP_LOGIN'/);
assert.match(verifyOtp, /p_reason:/);
assert.match(verifyOtp, /const wasArchived = Boolean\(userRecord\.archived_at\);/);
assert.match(verifyOtp, /if \(wasArchived\)[\s\S]*?status: 503/);
assert.match(verifyOtp, /last_login_at: nowIso/);
assert.match(verifyOtp, /last_activity_at: nowIso/);
assert.match(verifyOtp, /form_started_at: null/);
assert.doesNotMatch(verifyOtp, /kdj_record_pendaftar_form_started/);
console.log('[PASS] verify-otp memanggil AUTO_OTP_LOGIN fail-closed, tanpa form_started_at untuk akun baru dan tanpa bocor archived_at.');

// 4. Form/draft/upload write routes record form_started_at; GET routes never do.
assert.match(pendaftarRoute, /kdj_record_pendaftar_form_started/);
assert.match(pendaftarRoute, /p_pendaftar_id: currentRecord\.id/);
const pendaftarRpcIdx = pendaftarRoute.indexOf('kdj_record_pendaftar_form_started');
const pendaftarUpdateIdx = pendaftarRoute.indexOf('const updatePayload = {');
assert.ok(pendaftarRpcIdx > 0 && pendaftarRpcIdx < pendaftarUpdateIdx, 'pendaftar POST must record form_started_at before saving draft/submit.');

const [uploadPost, uploadGet = ''] = uploadRoute.split('export async function GET');
assert.match(uploadPost, /kdj_record_pendaftar_form_started/);
assert.match(uploadPost, /p_pendaftar_id: pendaftar\.id/);
assert.ok(
    uploadPost.indexOf('kdj_record_pendaftar_form_started') < uploadPost.indexOf('.upload(safeObjectPath'),
    'upload-dokumen POST must record form_started_at before Storage upload.'
);
assert.doesNotMatch(uploadGet, /kdj_record_pendaftar_form_started/);
assert.doesNotMatch(uploadGet, /kdj_auto_unarchive_pendaftar/);
assert.doesNotMatch(pendaftarRoute, /kdj_auto_unarchive_pendaftar/);
assert.doesNotMatch(uploadRoute, /kdj_auto_unarchive_pendaftar/);
console.log('[PASS] kdj_record_pendaftar_form_started terpasang pada POST pendaftar & upload-dokumen, tidak pada GET.');

// 5. No other Portal API route invokes kdj_auto_unarchive_pendaftar.
function walkRouteFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkRouteFiles(full));
        else if (entry.name === 'route.js') out.push(full);
    }
    return out;
}
const emailVerifyRoute = fs.readFileSync(
    path.join(root, 'app/api/auth/verify-email-otp/route.js'),
    'utf8'
);
assert.match(emailVerifyRoute, /kdj_auto_unarchive_pendaftar/);
assert.match(emailVerifyRoute, /p_source: 'AUTO_OTP_LOGIN'/);
assert.ok(emailVerifyRoute.includes("p_reason: 'Akun aktif kembali setelah verifikasi OTP berhasil.'"));
assert.ok(emailVerifyRoute.includes('if (wasArchived)'));

for (const file of walkRouteFiles(path.join(root, 'app', 'api'))) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (
        rel === 'app/api/auth/verify-otp/route.js' ||
        rel === 'app/api/auth/verify-email-otp/route.js'
    ) continue;
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /kdj_auto_unarchive_pendaftar/, rel + ' must not call kdj_auto_unarchive_pendaftar.');
}
console.log('[PASS] Only WhatsApp verify-otp and verified Email verify-email-otp use the expected AUTO_OTP_LOGIN unarchive flow.');

// 6. AdminArchivePanel policy text updated for D-06c without eslint-disable.
assert.ok(archivePanel.includes('D-06c'));
assert.match(archivePanel, /sudah aktif secara lokal/i);
assert.doesNotMatch(archivePanel, /belum aktif pada D-06b/i);
assert.doesNotMatch(archivePanel, /eslint-disable/);
assert.match(archivePanel, /let cancelled = false;/);

// 7. The shared runner discovers every test*.mjs file dynamically.
assert.equal(packageJson.scripts.test, 'node scripts/run-local-tests.mjs');
assert.ok(testRunner.includes('fs.readdirSync(scriptsDir)'));
assert.ok(testRunner.includes('/^test.*\\.mjs$/'));
assert.ok(fs.existsSync(path.join(root, 'scripts', 'test-d06c-auto-unarchive-contract.mjs')));
console.log('[PASS] D-06c Portal auto-unarchive & form_started_at contract verified.');
