import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');

const page = read('app', 'page.js');
const saveApi = read('app', 'api', 'pendaftar', 'route.js');
const otpApi = read('app', 'api', 'auth', 'verify-otp', 'route.js');
const uploadApi = read('app', 'api', 'upload-dokumen', 'route.js');
const adminApi = read('app', 'api', 'admin', 'pendaftar', 'route.js');
const adminPage = read('app', 'admin', 'page.js');
const security = read('lib', 'security.js');
const migration = read('supabase', 'migrations', '20261227170000_kdj_applicant_registration_form_v2.sql');

const normalizeStart = security.indexOf('export function normalizeInternationalPhone(');
const normalizeEnd = security.indexOf('\n}', normalizeStart);
assert.ok(normalizeStart >= 0 && normalizeEnd > normalizeStart);
const normalizeSource = security.slice(normalizeStart, normalizeEnd + 2).replace(/^export\s+/gm, '');
const normalizeInternationalPhone = new Function(normalizeSource + '\nreturn normalizeInternationalPhone;')();

assert.equal(normalizeInternationalPhone('081234567890'), '+6281234567890');
assert.equal(normalizeInternationalPhone('8 1234-567890'), '+6281234567890');
assert.equal(normalizeInternationalPhone('08 (1234) 567-890'), '+6281234567890');
assert.equal(normalizeInternationalPhone('+62 812-3456-7890'), '+6281234567890');
assert.equal(normalizeInternationalPhone('00962791234567'), '+962791234567');
assert.equal(normalizeInternationalPhone('+967 771 234 567'), '+967771234567');
assert.equal(normalizeInternationalPhone('12345'), null);
assert.equal(normalizeInternationalPhone('0812345'), null);
assert.equal(normalizeInternationalPhone('812345'), null);
assert.equal(normalizeInternationalPhone('08abc123456'), null);
assert.equal(normalizeInternationalPhone('+1 415'), null);
console.log('[PASS] Guardian WhatsApp accepts 08... and 8... local input, strips separators, and stores canonical E.164 values.');

assert.ok(page.includes("email: ''"));
assert.ok(page.includes("passport_status: 'BELUM_ADA'"));
assert.ok(page.includes("parent_consent_granted: false"));
assert.ok(page.includes('Email Aktif'));
assert.ok(page.includes('Nomor WhatsApp Orang Tua/Wali'));
assert.ok(page.includes('Persetujuan Orang Tua/Wali'));
assert.match(page, /<label htmlFor="parent-whatsapp-phone"/);
assert.match(page, /id="parent-whatsapp-phone"[\s\S]*?type="tel"/);
const guardianFieldStart = page.indexOf('<label htmlFor="parent-whatsapp-phone"');
const guardianFieldEnd = page.indexOf('</div>', guardianFieldStart);
const guardianField = page.slice(guardianFieldStart, guardianFieldEnd);
assert.ok(guardianField.includes('placeholder="Contoh: 081234567890"'));
assert.doesNotMatch(guardianField, /kode negara|format internasional|\+62/);
const formatterStart = page.indexOf('function formatGuardianPhoneForInput(');
const formatterEnd = page.indexOf('\n}', formatterStart);
assert.ok(formatterStart >= 0 && formatterEnd > formatterStart, 'Guardian display formatter must exist.');
const formatterSource = page.slice(formatterStart, formatterEnd + 2);
const formatGuardianPhoneForInput = new Function(formatterSource + '\nreturn formatGuardianPhoneForInput;')();
assert.equal(formatGuardianPhoneForInput('+6281234567890'), '081234567890');
assert.equal(formatGuardianPhoneForInput('6281234567890'), '081234567890');
assert.equal(formatGuardianPhoneForInput('081234567890'), '081234567890');
assert.equal(formatGuardianPhoneForInput('+962791234567'), '+962791234567');
assert.equal(formatGuardianPhoneForInput('+967771234567'), '+967771234567');
assert.equal(formatGuardianPhoneForInput(null), '');
assert.equal((page.match(/no_wa_orang_tua_wali: formatGuardianPhoneForInput\(/g) || []).length, 4, 'All four DB/session hydration paths must format Indonesia numbers for local display.');
assert.ok(page.includes('Kotak ini tidak dicentang otomatis'));
assert.ok(page.includes('isMinorByBirthDate(formData.tanggal_lahir, countdownNow)'), 'Minor-age checks must use the deferred prerender-safe clock.');
assert.ok(page.includes('formData.email'));
for (const key of ['email', 'passport_status', 'parent_consent_granted']) {
  assert.ok(page.includes('parsed.' + key), key + ' local session hydration');
  assert.ok(page.includes('data.user.' + key), key + ' OTP hydration');
  assert.ok(page.includes('data.pendaftar.' + key), key + ' DB refresh hydration');
}
console.log('[PASS] Applicant UI, session hydration, conditional passport and explicit minor consent.');

assert.ok(saveApi.includes('normalizeInternationalPhone(rawParentPhone)'));
assert.match(saveApi, /Nomor WhatsApp orang tua\/wali tidak valid[\s\S]*?contoh 081234567890/i);
assert.doesNotMatch(saveApi, /Gunakan nomor internasional E\.164/);
assert.ok(saveApi.includes('const cleanEmail = typeof email === \'string\' ? email.trim().toLowerCase()'));
assert.ok(saveApi.includes('const isMinor = calculateIsMinor(tanggal_lahir)'));
assert.ok(saveApi.includes('timeZone: \'Asia/Jakarta\''));
assert.ok(saveApi.includes('(isMinor && !parentConsentGranted)'));
assert.ok(!saveApi.includes('email: cleanEmail || null'), 'H1 email must not be overwritten from the registration payload');
assert.ok(saveApi.includes('parent_consent_at: parentConsentGranted'));
assert.ok(!saveApi.includes('ijazah_original_confirmed'));
assert.ok(saveApi.includes('no_paspor: cleanPassportStatus === \'SUDAH_ADA\' ? cleanPaspor : null'));
const botNotifyStart = saveApi.lastIndexOf('callWaBotApi(');
const botNotifyBlock = saveApi.slice(botNotifyStart);
assert.ok(!botNotifyBlock.includes('nama_orang_tua_wali'));
assert.ok(!botNotifyBlock.includes('no_wa_orang_tua_wali'));
console.log('[PASS] Server normalization, local WhatsApp input and explicit invalid-number rejection, Asia/Jakarta minor calculation and consent enforcement.');

for (const key of ['email', 'passport_status', 'is_minor', 'parent_consent_granted']) {
  assert.ok(otpApi.includes("'" + key + "'"), 'OTP customer DTO selects ' + key);
  assert.ok(otpApi.includes(key + ': record.' + key), 'OTP customer DTO returns ' + key);
  assert.ok(uploadApi.includes(key), 'Applicant refresh DTO includes ' + key);
}
assert.ok(migration.includes('CREATE UNIQUE INDEX IF NOT EXISTS pendaftar_email_lower_unique_idx'));
assert.ok(migration.includes('WHERE email IS NOT NULL AND pg_catalog.btrim(email) <>'));
assert.ok(migration.includes('pendaftar_parent_guardian_wa_e164_check'));
assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS email text'));
assert.ok(migration.includes('parent_consent_version'));
console.log('[PASS] Nullable normalized email and partial unique index; database continues to store guardian phone as E.164.');
