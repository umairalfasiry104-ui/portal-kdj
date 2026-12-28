import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const security = read('lib/security.js');
const roles = ['Super Admin', 'Admin Keuangan', 'Admin Verifikator', 'Admin Konsultan', 'Admin Viewer'];
const routeFiles = [
    'app/api/admin/refunds/route.js',
    'app/api/admin/refunds/[id]/decision/route.js',
    'app/api/admin/refunds/[id]/transfer/route.js',
    'app/api/admin/refunds/[id]/evidence/route.js'
];
const sources = routeFiles.map(read);
const allowed = new Set(['Super Admin', 'Admin Keuangan']);

function permissionSource(role) {
    if (role === 'Super Admin') {
        const match = security.match(/export const ADMIN_PERMISSIONS = Object\.freeze\(\[([\s\S]*?)\]\.map/);
        assert.ok(match, 'ADMIN_PERMISSIONS source not found');
        return match[1];
    }
    const escaped = role.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
    const match = security.match(new RegExp("['\\\"]" + escaped + "['\\\"]\\s*:\\s*Object\\.freeze\\(\\[([\\s\\S]*?)\\]\\)"));
    assert.ok(match, 'ROLE_PERMISSION_MAP entry missing for ' + role);
    return match[1];
}
function hasPermission(role, permission) {
    const section = permissionSource(role);
    return section.includes("'" + permission + "'") || section.includes('"' + permission + '"');
}

for (const role of roles) {
    const shouldRead = allowed.has(role);
    const shouldReview = allowed.has(role);
    assert.equal(allowed.has(role) && hasPermission(role, 'departure.payment.read'), shouldRead, role + ' refund list RBAC');
    assert.equal(allowed.has(role) && hasPermission(role, 'departure.payment.review'), shouldReview, role + ' refund action RBAC');
}
for (const role of ['Admin Verifikator', 'Admin Konsultan', 'Admin Viewer']) {
    assert.equal(hasPermission(role, 'departure.payment.read'), false, role + ' must not read refund routes');
    assert.equal(hasPermission(role, 'departure.payment.review'), false, role + ' must not mutate refunds or access evidence');
}
for (const [index, source] of sources.entries()) {
    assert.match(source, /ALLOWED_ROLES = new Set\(\['Super Admin', 'Admin Keuangan'\]\)/);
    assert.match(source, /REFUND_ADMIN_ROLE_REQUIRED/);
    if (index === 0) {
        assert.match(source, /hasAdminPermission\(auth\.admin, permission\)/);
        assert.match(source, /authorize\(auth, 'departure\.payment\.read'\)/);
        assert.match(source, /authorize\(auth, 'departure\.payment\.review'\)/);
    } else {
        assert.ok(source.includes("hasAdminPermission(auth.admin, 'departure.payment.review')"));
    }
    assert.doesNotMatch(source, /hasAdminPermission\(auth\.admin\?\.role/);
}

const evidence = read('app/api/admin/refunds/[id]/evidence/route.js');
assert.match(evidence, /async function authorize\(req\)/);
const authPosition = evidence.indexOf('const auth = await authorize(req)');
assert.ok(authPosition >= 0);
assert.ok(authPosition < evidence.indexOf('const signedUrl = await createRefundEvidenceSignedUrl'));
assert.ok(authPosition < evidence.indexOf('const evidence = await uploadRefundEvidence'));

const refundUi = read('app/admin/components/AdminRefundManagementPanel.jsx');
const departureUi = read('app/admin/components/AdminDepartureReviewPanel.jsx');
const adminPage = read('app/admin/page.js');
const access = read('app/admin/lib/admin-access.js');
assert.match(refundUi, /new Set\(\['Super Admin', 'Admin Keuangan'\]\)/);
assert.match(refundUi, /if \(!ALLOWED_ROLES\.has\(adminRole\)\) return null/);
assert.match(departureUi, /const effectivePermissions = Array.isArray\(adminPermissions\)/);
assert.match(departureUi, /const canRead = adminRole === 'Super Admin' \|\| effectivePermissions\.includes\('departure\.payment\.read'\)/);
assert.match(departureUi, /const canReview = adminRole === 'Super Admin' \|\| effectivePermissions\.includes\('departure\.payment\.review'\)/);
assert.match(departureUi, /const canApproveH45Exception = adminRole === 'Super Admin' \|\| effectivePermissions\.includes\('pendaftar\.finance\.h45_exception\.approve'\)/);
assert.ok(adminPage.includes("adminHasPermission('dokumen.financial.read')"));
assert.match(access, /canViewDeparturePayments\(role\)[\s\S]*?\['Super Admin', 'Admin Keuangan'\]/);

const applicant = read('app/api/refunds/route.js');
assert.match(applicant, /export async function GET\(/);
assert.doesNotMatch(applicant, /export async function POST\(/);
assert.match(applicant, /\.eq\('pendaftar_id', session\.sub\)/);
assert.doesNotMatch(applicant, /storage_path|evidence_path|signed_url|sha256|admin_id/i);

console.log('[PASS] Refund RBAC: single actor Super Admin or Admin Keuangan only; Verifikator, Konsultan and Viewer denied including signed evidence URL; applicant route GET-only and owner-scoped.');
