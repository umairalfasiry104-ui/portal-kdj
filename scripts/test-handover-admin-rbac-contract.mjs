import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const security = read('lib/security.js');
const access = read('app/admin/lib/admin-access.js');
const listRoute = read('app/api/admin/handovers/route.js');
const transitionRoute = read('app/api/admin/handovers/[id]/transition/route.js');
const messagesRoute = read('app/api/admin/handovers/[id]/messages/route.js');
const panel = read('app/admin/components/AdminHandoverPanel.jsx');
const adminPage = read('app/admin/page.js');

const permissionBlock = security.slice(security.indexOf('export const ADMIN_PERMISSIONS'), security.indexOf('const ROLE_PERMISSION_MAP'));
assert.ok(permissionBlock.includes("'handover.read'"));
assert.ok(permissionBlock.includes("'handover.manage'"));

const roleBlockStart = security.indexOf('const ROLE_PERMISSION_MAP = Object.freeze({');
const roleBlockEnd = security.indexOf('\n});', roleBlockStart);
assert.ok(roleBlockStart >= 0 && roleBlockEnd > roleBlockStart);
const roleBlock = security.slice(roleBlockStart, roleBlockEnd);
function roleSection(role) {
  const start = roleBlock.indexOf("'" + role + "': Object.freeze([");
  if (start < 0) return '';
  const end = roleBlock.indexOf('\n  ]),', start);
  return roleBlock.slice(start, end < 0 ? roleBlock.length : end);
}
const consultant = roleSection('Admin Konsultan');
const verifier = roleSection('Admin Verifikator');
const finance = roleSection('Admin Keuangan');
const viewer = roleSection('Admin Viewer');

assert.ok(consultant.includes("'handover.read'"));
assert.ok(consultant.includes("'handover.manage'"));
for (const role of [verifier, finance, viewer]) {
  assert.ok(!role.includes("'handover.read'"));
  assert.ok(!role.includes("'handover.manage'"));
}
assert.ok(roleBlock.includes("'Super Admin': Object.freeze([...ADMIN_PERMISSIONS])"));

for (const protectedPermission of [
  'dokumen.academic.read',
  'dokumen.academic.review',
  'pendaftar.finance.read',
  'dokumen.payment_proof.read',
  'departure.payment.read',
  'departure.documents.read',
  'departure.documents.manage',
  'dokumen.financial.read'
]) {
  assert.ok(!consultant.includes("'" + protectedPermission + "'"), 'Consultant must not receive ' + protectedPermission);
}
assert.ok(verifier.includes("'pendaftar.notification.retry'"));
assert.ok(!finance.includes("'pendaftar.notification.retry'"));
assert.ok(!consultant.includes("'pendaftar.notification.retry'"));
assert.ok(!viewer.includes("'pendaftar.notification.retry'"));

assert.ok(access.includes("export function canAccessHandoverTab(role)"));
assert.ok(access.includes("['Super Admin', 'Admin Konsultan'].includes(role)"));
assert.match(adminPage, /canAccessHandoverTab\(adminUser\?\.role\) \? \[\{ id: 'handover'/);
assert.match(adminPage, /activeTab === 'handover' && canAccessHandoverTab\(adminUser\?\.role\) && <AdminHandoverPanel adminUser=\{adminUser\} \/>/);
assert.ok(listRoute.includes("requireAdminPermission(req, 'handover.read')"));
assert.ok(listRoute.includes('bot_chats: botChats'));
assert.ok(transitionRoute.includes("!episode && ['TAKE_OVER', 'PAUSE_BOT'].includes(action)"));
assert.ok(panel.includes('Percakapan Bot aktif'));
assert.ok(transitionRoute.includes("requireAdminPermission(req, 'handover.manage')"));
assert.ok(messagesRoute.includes("requireAdminPermission(req, 'handover.read')"));
assert.ok(panel.includes('Aktifkan Bot'));
assert.ok(panel.includes('Ambil Alih'));
assert.ok(panel.includes('Pause Bot'));
assert.ok(panel.includes('Pengingat Handover'));
assert.ok(panel.includes('fromMe'));
assert.ok(panel.includes('tidak mengirim WhatsApp'));
console.log('PASS: Handover UI/API is restricted to Super Admin + Admin Konsultan; Consultant remains excluded from academic, payment, departure documents and Verifikator-only notification retry.');
