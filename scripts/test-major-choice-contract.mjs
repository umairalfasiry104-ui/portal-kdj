import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

const security = read('lib/security.js');
const registrationPage = read('app/page.js');
const registrationRoute = read('app/api/pendaftar/route.js');
const foundationMigration = read('supabase/migrations/20261028000000_kdj_foundation_tables.sql');

const allowlistMatch = security.match(/export const ALLOWED_JURUSAN = \[([\s\S]*?)\];/);
assert.ok(allowlistMatch, 'ALLOWED_JURUSAN allowlist must exist.');

const allowedMajors = Array.from(allowlistMatch[1].matchAll(/'([^']+)'/g), (match) => match[1]);
assert.ok(allowedMajors.includes('Umum'), 'General track must be accepted by server validation.');
for (const legacyMajor of [
    'Ekonomi Syariah',
    'Bahasa & Sastra Arab',
    'Fiqh wa Ushuluhu',
    'Syariah',
    'Aqidah'
]) {
    assert.ok(allowedMajors.includes(legacyMajor), `Existing major option must remain allowed: ${legacyMajor}`);
}

assert.match(
    security,
    /if \(trimmed === 'Syariah \/ Ushuluddin'\) \{\s*return 'Syariah';\s*\}/,
    'Legacy Syariah / Ushuluddin input must keep its existing normalization.'
);
assert.match(
    security,
    /return ALLOWED_JURUSAN\.includes\(trimmed\) \? trimmed : null;/,
    'The server must keep rejecting values outside the allowlist.'
);

assert.match(
    registrationPage,
    /<option value="Umum">Rumpun Umum \(dikonfirmasi Admin Konsultan\)<\/option>/,
    'Registration dropdown must show the General track and its Admin-confirmation boundary.'
);
assert.match(
    registrationPage,
    /Jika memilih rumpun Umum, Admin Konsultan akan menghubungi Anda untuk mengonfirmasi pilihan jurusan dan kampus yang sesuai\./,
    'The customer-facing helper text must explain the follow-up process.'
);
assert.match(
    registrationPage,
    /value=\{formData\.pilihan_jurusan\}[\s\S]*?onChange=\{\(e\) => setFormData\(\{ \.\.\.formData, pilihan_jurusan: e\.target\.value \}\)\}/,
    'The selected major must continue using the existing registration form state.'
);

assert.match(registrationRoute, /const cleanJurusan = normalizeJurusan\(pilihan_jurusan \|\| 'Syariah'\);/);
assert.match(registrationRoute, /if \(!cleanJurusan\)[\s\S]*?Pilihan jurusan tidak valid/);
assert.match(registrationRoute, /pilihan_jurusan: cleanJurusan/);

assert.match(
    foundationMigration,
    /pilihan_jurusan text,/,
    'The current schema stores pilihan_jurusan as text.'
);
assert.doesNotMatch(
    foundationMigration,
    /pilihan_jurusan text[^\n]*CHECK/i,
    'The current foundation schema does not impose a conflicting major CHECK constraint.'
);

console.log('[PASS] Registration dropdown offers Rumpun Umum and explains Admin confirmation.');
console.log('[PASS] Server allowlist accepts Umum and preserves all existing major values.');
console.log('[PASS] Legacy Syariah / Ushuluddin normalization and rejection of unsupported values remain intact.');
console.log('[PASS] Registration API persists the selected major using the existing field contract.');
console.log('[PASS] No database migration is required for the current text column.');
console.log('=== MAJOR CHOICE CONTRACT TESTS PASSED ===');
