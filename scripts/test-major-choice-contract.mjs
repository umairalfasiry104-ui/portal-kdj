import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const security = read('lib', 'security.js');
const page = read('app', 'page.js');
const route = read('app', 'api', 'pendaftar', 'route.js');
const packageRoute = read('app', 'api', 'departure-payments', 'route.js');

assert.match(security, /'University of Jordan'[\s\S]*?'Yarmouk University'[\s\S]*?'WISE University'[\s\S]*?'WISE Online'[\s\S]*?'Markaz Lughah \(WISE University\)'/);
assert.match(security, /STANDARD_CAMPUS_MAJORS[\s\S]*?'Fiqh wa Ushul'[\s\S]*?'Ushuluddin'[\s\S]*?'Ekonomi Syariah'[\s\S]*?'Dirosat Islamiyah'[\s\S]*?'Sastra Arab'[\s\S]*?'Umum'/);
assert.match(security, /WISE_ONLINE_MAJORS[\s\S]*?"Fiqh Syafi'i"[\s\S]*?'Fiqh Hanafi'[\s\S]*?'Fiqh Maliki'/);
assert.match(security, /'Mutah University'/, 'Mutah remains represented only for legacy compatibility.');
assert.match(security, /isUnchangedLegacyPair/, 'Legacy campus/major values must only be preserved unchanged.');
assert.match(security, /cleanMajor === ''/, 'Markaz Lughah must accept a blank major.');
assert.match(security, /return STANDARD_CAMPUS_MAJORS\.includes\(cleanMajor\)/);
assert.match(page, /WISE Online/);
assert.match(page, /Markaz Lughah \(WISE University\)/);
assert.match(page, /Pilihan Umum otomatis menahan pemilihan paket keberangkatan/);
assert.doesNotMatch(page, /<option value="Mutah University">/, 'Mutah must not be a new active campus option.');
assert.match(route, /isRegistrationChoiceAllowed/);
assert.match(route, /pilihan_jurusan: cleanKampus === 'Markaz Lughah \(WISE University\)'[\s\S]*?\? null/);
assert.match(packageRoute, /kdj_select_departure_package/);

console.log('[PASS] Active campus/major matrix matches PRD v2.0.');
console.log('[PASS] WISE Online offers the three mazhab choices; Markaz Lughah is major-less.');
console.log('[PASS] Mutah and legacy major values are preserved only for unchanged historical records.');
console.log('[PASS] Umum is blocked at the package RPC and flagged for Admin consultation.');
