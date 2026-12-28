import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canAccessArchive } from '../app/admin/lib/admin-access.js';
import {
  isArchiveRunConfirmed,
  isValidArchiveInactiveDays,
  isValidArchiveLimit,
  isValidArchivePage,
  isValidArchivePendaftarId,
  isValidArchiveReason
} from '../lib/archive-contract.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const roleCases = [
  ['Super Admin', true],
  ['Admin Verifikator', false],
  ['Admin Keuangan', false],
  ['Admin Konsultan', false],
  ['Admin Viewer', false]
];

for (const [role, allowed] of roleCases) {
  assert.equal(canAccessArchive(role), allowed, 'RBAC Arsip salah untuk role ' + role);
}
console.log('[PASS] UI RBAC lima role: hanya Super Admin boleh mengakses halaman Arsip.');

const security = read('lib/security.js');
assert.match(security, /'archive\.manage'/);
const superAdminBlock = security.match(/'Super Admin': Object\.freeze\(\[\.\.\.ADMIN_PERMISSIONS\]\)/);
assert.ok(superAdminBlock, 'Super Admin harus menerima permission registry.');
for (const role of ['Admin Verifikator', 'Admin Keuangan', 'Admin Konsultan', 'Admin Viewer']) {
  const block = security.match(new RegExp("'" + role + "': Object\\.freeze\\(\\[([\\s\\S]*?)\\]\\)"))?.[1] || '';
  assert.doesNotMatch(block, /archive\.manage/, role + ' tidak boleh menerima permission arsip.');
}

const shared = read('app/api/admin/archive/_shared.js');
assert.match(shared, /requireAdminSession\(req\)/);
assert.match(shared, /auth\.admin\?\.role !== 'Super Admin'/);
assert.match(shared, /hasAdminPermission\(auth\.admin, 'archive\.manage'\)/);
assert.match(shared, /noStore\([\s\S]*?403\)/);
assert.match(shared, /isSameOriginRequest\(req\)/);
assert.match(shared, /SAME_ORIGIN_REQUIRED/);

const apiRoutes = [
  'app/api/admin/archive/route.js',
  'app/api/admin/archive/preview/route.js',
  'app/api/admin/archive/run/route.js',
  'app/api/admin/archive/[id]/restore/route.js'
];
for (const relative of apiRoutes) {
  const source = read(relative);
  assert.match(source, /authorizeArchiveRequest\(req/);
  assert.match(source, /noStore\(/);
  assert.doesNotMatch(source, /export async function DELETE/);
}
console.log('[PASS] Empat endpoint memakai guard server terpusat; non-Super Admin menerima 403.');

assert.match(read(apiRoutes[0]), /export async function GET/);
assert.match(read(apiRoutes[0]), /archived_at/);
assert.match(read(apiRoutes[0]), /kdj_pendaftar_archive_events/);
assert.match(read(apiRoutes[0]), /actor_role/);
assert.match(read(apiRoutes[0]), /reason/);

const previewRoute = read(apiRoutes[1]);
assert.match(previewRoute, /kdj_preview_auto_archive_candidates/);
assert.match(previewRoute, /p_inactive_days: inactiveDays/);
assert.match(previewRoute, /p_limit: limit/);
assert.match(previewRoute, /isValidArchiveInactiveDays\(inactiveDays\)/);

const runRoute = read(apiRoutes[2]);
assert.match(runRoute, /kdj_run_auto_archive/);
assert.match(runRoute, /p_inactive_days: inactiveDays/);
assert.match(runRoute, /p_limit: limit/);
assert.match(runRoute, /p_actor_admin_id: auth\.admin\.id/);
assert.match(runRoute, /p_actor_role: auth\.admin\.role/);
assert.match(runRoute, /p_reason:/);
assert.match(runRoute, /isArchiveRunConfirmed\(body\)/);
assert.doesNotMatch(runRoute, /body\.(actor|p_actor_admin_id|p_actor_role)/);

const restoreRoute = read(apiRoutes[3]);
assert.match(restoreRoute, /kdj_admin_restore_archived_pendaftar/);
assert.match(restoreRoute, /p_pendaftar_id: pendaftarId/);
assert.match(restoreRoute, /p_actor_admin_id: auth\.admin\.id/);
assert.match(restoreRoute, /p_actor_role: auth\.admin\.role/);
assert.match(restoreRoute, /p_reason: body\.reason\.trim\(\)/);
assert.match(restoreRoute, /isValidArchivePendaftarId\(pendaftarId\)/);
assert.match(restoreRoute, /isValidArchiveReason\(body\.reason\)/);
assert.doesNotMatch(restoreRoute, /body\.(actor|p_actor_admin_id|p_actor_role)/);

assert.equal(isValidArchiveInactiveDays(29), false);
assert.equal(isValidArchiveInactiveDays(30), true);
assert.equal(isValidArchiveInactiveDays(30.5), false);
assert.equal(isValidArchiveInactiveDays('30'), false);
assert.equal(isValidArchiveLimit(1), true);
assert.equal(isValidArchiveLimit(100), true);
assert.equal(isValidArchiveLimit(101), false);
assert.equal(isValidArchivePage(1), true);
assert.equal(isValidArchivePage(0), false);
assert.equal(isValidArchiveReason('ok'), false);
assert.equal(isValidArchiveReason('Valid reason'), true);
assert.equal(isArchiveRunConfirmed({ confirm: true }), true);
assert.equal(isArchiveRunConfirmed({ confirm: 'true' }), false);
assert.equal(isValidArchivePendaftarId('00000000-0000-4000-8000-000000000001'), true);
assert.equal(isValidArchivePendaftarId('not-a-uuid'), false);
console.log('[PASS] Validasi inactiveDays >=30, limit, konfirmasi eksplisit, UUID, dan alasan Restore >=3 karakter.');

const page = read('app/admin/arsip/page.js');
assert.match(page, /await cookies\(\)/);
assert.match(page, /requireAdminSession/);
assert.match(page, /canAccessArchive\(auth\.admin\?\.role\)/);
assert.match(page, /redirect\('\/admin\?access=archive-denied'\)/);

const panel = read('app/admin/arsip/AdminArchivePanel.jsx');
for (const text of [
  'Preview Calon Auto-Archive',
  'Preview Dry-Run',
  'Jalankan Auto-Archive',
  'Daftar Akun Terarsip',
  'Lihat Histori Audit',
  'Restore',
  'D-06c',
  'soft-archive'
]) {
  assert.ok(panel.includes(text), 'UI Arsip harus memuat: ' + text);
}
assert.doesNotMatch(panel, /hard.delete|hardDelete|\.delete\(/i);
assert.match(panel, /Data akun dan histori audit tidak dihapus permanen/);
assert.doesNotMatch(apiRoutes.map(read).join('\n'), /export async function (PUT|PATCH|DELETE)/);

const adminAccess = read('app/admin/lib/admin-access.js');
assert.match(adminAccess, /export function canAccessArchive\(role\)/);
const adminPage = read('app/admin/page.js');
assert.match(adminPage, /canAccessArchive\(adminUser\?\.role\)/);
assert.match(adminPage, /href="\/admin\/arsip"/);

const pendaftarRoute = read('app/api/admin/pendaftar/route.js');
const pendaftarGet = pendaftarRoute.split('export async function POST')[0];
assert.match(pendaftarGet, /\.is\('archived_at', null\)/);
const handoversRoute = read('app/api/admin/handovers/route.js');
assert.match(handoversRoute, /\.eq\('chat_handler', 'BOT'\)[\s\S]*?\.is\('archived_at', null\)/);
console.log('[PASS] Daftar aktif menyaring archived_at IS NULL; lookup detail berdasarkan ID dipertahankan.');

const migration = read('supabase/migrations/20261228163000_kdj_auto_archive_and_daily_report_v1.sql');
function getRpcDefinition(name) {
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.' + name + '(');
  assert.ok(start >= 0, 'RPC definition not found: ' + name);
  const end = migration.indexOf('\nAS $function$', start);
  assert.ok(end > start, 'RPC function body marker not found: ' + name);
  return migration.slice(start, end);
}
const previewDefinition = getRpcDefinition('kdj_preview_auto_archive_candidates');
assert.match(previewDefinition, /p_inactive_days integer DEFAULT 30/);
assert.match(previewDefinition, /p_limit integer DEFAULT 200/);
assert.match(previewDefinition, /RETURNS jsonb/);
const runDefinition = getRpcDefinition('kdj_run_auto_archive');
assert.match(runDefinition, /p_inactive_days integer DEFAULT 30/);
assert.match(runDefinition, /p_limit integer DEFAULT 200/);
assert.match(runDefinition, /p_actor_admin_id uuid DEFAULT NULL/);
assert.match(runDefinition, /p_actor_role text DEFAULT NULL/);
assert.match(runDefinition, /p_reason text DEFAULT NULL/);
assert.match(runDefinition, /RETURNS jsonb/);
const restoreDefinition = getRpcDefinition('kdj_admin_restore_archived_pendaftar');
assert.match(restoreDefinition, /p_pendaftar_id uuid/);
assert.match(restoreDefinition, /p_actor_admin_id uuid/);
assert.match(restoreDefinition, /p_actor_role text/);
assert.match(restoreDefinition, /p_reason text/);
assert.match(restoreDefinition, /RETURNS jsonb/);
for (const key of ['total_candidates', 'returned_candidates', 'candidates', 'archived_count', 'pendaftar_id', 'restored_at']) {
  assert.ok(migration.includes("'" + key + "'"), 'RPC JSON contract missing key ' + key);
}
assert.match(migration, /kdj_pendaftar_archive_events/);
console.log('[PASS] Parameter dan bentuk JSON RPC sesuai migrasi additive #17.');

for (const relative of [
  'app/api/admin/archive/edit',
  'app/api/admin/archive/delete',
  'app/api/admin/archive/[id]/edit',
  'app/api/admin/archive/[id]/delete'
]) {
  assert.equal(fs.existsSync(path.join(root, relative)), false, 'Endpoint edit/hard-delete tidak boleh ada.');
}

const packageJson = JSON.parse(read('package.json'));
const testRunner = read('scripts/run-local-tests.mjs');
assert.ok(testRunner.includes('fs.readdirSync(scriptsDir)'));
assert.ok(packageJson.scripts.test.includes('node scripts/test-archive-admin-contract.mjs'), 'Archive admin contract must run in the curated npm test suite.');
assert.ok(testRunner.includes('fs.readdirSync(scriptsDir)'));
assert.ok(testRunner.includes('/^test.*\\.mjs$/'));
assert.ok(fs.existsSync(path.join(root, 'scripts', 'test-archive-admin-contract.mjs')));
console.log('[PASS] Tidak ada endpoint edit/hard-delete; contract test terdaftar pada npm test.');
console.log('[PASS] D-06b archive admin contract verified.');
