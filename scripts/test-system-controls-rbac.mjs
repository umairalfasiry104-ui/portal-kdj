import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const route = read('app/api/admin/system/route.js');
const panel = read('app/admin/components/AdminSystemPanel.jsx');
const security = read('lib/security.js');
const retryRoute = read('app/api/admin/pendaftar/status-notifications/route.js');

assert.match(route, /async function requireOwner\(req\)[\s\S]*?auth\.admin\.role !== 'Super Admin'[\s\S]*?status: 403/);
assert.match(route, /export async function GET\(req\)[\s\S]*?requireOwner\(req\)/);
assert.match(route, /export async function POST\(req\)[\s\S]*?requireOwner\(req\)/);
assert.match(route, /safe_mode_outbound/);
assert.match(route, /kdj_admin_update_system_controls/);
assert.match(route, /p_global_safe_mode:\s*body\.global_safe_mode/);
assert.match(route, /p_safe_mode_outbound:\s*body\.safe_mode_outbound/);
assert.match(route, /p_paused_modules:/);

assert.match(panel, /global_safe_mode/);
assert.match(panel, /safe_mode_outbound/);
assert.match(panel, /paused_modules/);
assert.match(panel, /action:\s*'UPDATE_CONTROLS'/);

const mapStart = security.indexOf('const ROLE_PERMISSION_MAP = Object.freeze(');
const mapEnd = security.indexOf('\n});', mapStart);
assert.ok(mapStart >= 0 && mapEnd > mapStart);
const roleMap = security.slice(mapStart, mapEnd + 4);
const verifier = roleMap.match(/'Admin Verifikator': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const finance = roleMap.match(/'Admin Keuangan': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const consultant = roleMap.match(/'Admin Konsultan': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const viewer = roleMap.match(/'Admin Viewer': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
assert.match(verifier, /pendaftar\.notification\.retry/);
assert.doesNotMatch(finance, /pendaftar\.notification\.retry/);
assert.doesNotMatch(consultant, /pendaftar\.notification\.retry/);
assert.doesNotMatch(viewer, /pendaftar\.notification\.retry/);
assert.match(retryRoute, /hasAdminPermission\(admin, 'pendaftar\.notification\.retry'\)/);
console.log('PASS: WhatsApp system-control API is Super Admin-only; other roles remain 403, and pendaftar.notification.retry remains exclusively Admin Verifikator.');
