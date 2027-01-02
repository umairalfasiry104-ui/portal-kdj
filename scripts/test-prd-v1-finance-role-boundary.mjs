import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');

const security = read('lib', 'security.js');
const access = read('app', 'admin', 'lib', 'admin-access.js');
const applicantPage = read('app', 'page.js');
const departureReadRoute = read('app', 'api', 'departure-payments', 'route.js');
const departureReviewRoute = read('app', 'api', 'admin', 'departure-payments', 'review', 'route.js');
const departureFollowupRoute = read('app', 'api', 'admin', 'departure-followups', 'route.js');
const statusPanel = read('app', 'admin', 'components', 'RegistrationStatusNotificationsPanel.jsx');
const adminPendaftarRoute = read('app', 'api', 'admin', 'pendaftar', 'route.js');
const roleMigration = read('supabase', 'migrations', '20261217222750_kdj_prd_v1_0_finance_role_boundary.sql');

assert.match(security, /'Admin Keuangan'/);
const permissionMap = security.match(/const ROLE_PERMISSION_MAP = Object\.freeze\(([\s\S]*?)\n\}\);/)?.[1] || '';
const finance = permissionMap.match(/'Admin Keuangan': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const verifier = permissionMap.match(/'Admin Verifikator': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
assert.ok(finance, 'Admin Keuangan permission map is required.');
assert.match(finance, /pendaftar\.finance\.read/);
assert.match(finance, /pendaftar\.biodata\.read/);
assert.doesNotMatch(finance, /pendaftar\.verification\.read|pendaftar\.verification\.write|dokumen\.academic\.review/);
assert.match(finance, /pendaftar\.finance\.h45_exception\.approve/);
assert.doesNotMatch(finance, /pendaftar\.finance\.write/);
assert.match(finance, /pendaftar\.registration_payment\.review/);
assert.match(finance, /pendaftar\.registration_payment\.reopen/);
assert.match(finance, /dokumen\.payment_proof\.read/);
assert.doesNotMatch(finance, /pendaftar\.notification|pendaftar\.verification\.write|dokumen\.academic\.review|booking\./);
assert.ok(verifier, 'Admin Verifikator permission map is required.');
assert.match(verifier, /pendaftar\.verification\.read/);
assert.match(verifier, /dokumen\.academic\.review/);
assert.doesNotMatch(verifier, /pendaftar\.finance|pendaftar\.registration_payment|payment_proof/);

assert.match(access, /canAccessPendaftarTab[\s\S]*?'Admin Keuangan'/);
assert.match(access, /canViewDeparturePayments\(role\)[\s\S]*?\['Super Admin', 'Admin Keuangan'\]/);
assert.match(access, /canReviewDeparturePayments[\s\S]*?\['Super Admin', 'Admin Keuangan'\]/);

assert.match(departureReadRoute, /hasAdminPermission\(adminAuth\.admin, 'departure\.payment\.read'\)/);
assert.match(departureReadRoute, /status: 403/);
assert.match(access, /canAccessArchive\(role\)[\s\S]*?role === 'Super Admin'/);
const biodataDtoBlock = adminPendaftarRoute.match(/if \(canReadBiodata\) \{([\s\S]*?)\n  \}/)?.[1] || '';
for (const field of ['tempat_lahir', 'tanggal_lahir', 'nama_orang_tua_wali', 'no_wa_orang_tua_wali', 'email', 'passport_status', 'is_minor', 'parent_consent_granted', 'parent_consent_at', 'parent_consent_version', 'jenis_kelamin', 'no_paspor', 'alamat_lengkap', 'asal_sekolah', 'tahun_lulus', 'status_pendaftaran']) {
    assert.ok(biodataDtoBlock.includes(field + ':'), 'Finance biodata DTO must include ' + field);
}
assert.doesNotMatch(biodataDtoBlock, /dokumen_pendaftar|catatan_admin/);
const verifierDtoBlock = adminPendaftarRoute.match(/if \(canReadVerification\) \{([\s\S]*?)\n  \}/)?.[1] || '';
assert.match(verifierDtoBlock, /dokumen_pendaftar: academicDocs/);
assert.match(verifierDtoBlock, /catatan_admin: item\.catatan_admin/);
assert.match(adminPendaftarRoute, /const canReadBiodata = canReadVerification \|\| hasAdminPermission\(authCheck\.admin, 'pendaftar\.biodata\.read'\)/);
assert.match(adminPendaftarRoute, /dto\.canonical_status = \{[\s\S]*?code: canonicalStatus\.code[\s\S]*?stage: canonicalStatus\.stage[\s\S]*?label: canonicalStatus\.label/);
assert.doesNotMatch(adminPendaftarRoute.match(/dto\.canonical_status = \{([\s\S]*?)\n        \};/)?.[1] || '', /documents|file_path|object_path|dokumen_pendaftar/);
assert.match(adminPendaftarRoute, /hasPaymentChange && role !== 'Super Admin'/);
assert.match(departureReviewRoute, /hasAdminPermission\(auth\.admin, 'departure\.payment\.review'\)/);
assert.match(departureFollowupRoute, /const VIEW_ROLES = \['Super Admin', 'Admin Keuangan'\]/);
assert.doesNotMatch(departureFollowupRoute, /'Admin Verifikator'|'Admin Viewer'/);
assert.match(departureFollowupRoute, /requireAdminSession\(req\)/);
assert.doesNotMatch(departureFollowupRoute, /\.insert\s*\(|\.update\s*\(|\.delete\s*\(/);
assert.match(statusPanel, /const canView = role === 'Super Admin' || effectivePermissions.includes\('pendaftar.notification.read'\)/);

const allowedCampuses = security.match(/export const ALLOWED_KAMPUS = Object\.freeze\(\[([\s\S]*?)\]\);/)?.[1] || '';
assert.ok(allowedCampuses, 'ALLOWED_KAMPUS must remain explicit.');
assert.doesNotMatch(allowedCampuses, /Mutah|Mu'tah/i);
assert.doesNotMatch(applicantPage, /Mutah University|Mu&apos;tah University/i);

assert.match(roleMigration, /'Admin Keuangan'/);
assert.match(roleMigration, /admins_role_check/);
assert.match(roleMigration, /kdj_admin_review_registration_payment/);
assert.match(roleMigration, /kdj_admin_reopen_registration_payment/);
assert.match(roleMigration, /kdj_admin_review_departure_installment/);
assert.match(roleMigration, /kdj_retry_registration_status_notification/);
assert.ok(roleMigration.includes("v_old_predicate constant text := 'IN (''Super Admin'', ''Admin Verifikator'')'"));
assert.ok(roleMigration.includes("v_finance_predicate constant text := 'IN (''Super Admin'', ''Admin Keuangan'')'"));
assert.ok(roleMigration.includes("v_super_admin_predicate constant text := 'IN (''Super Admin'')'"));
assert.doesNotMatch(roleMigration, /INSERT INTO public\.admins/i, 'Migration must not provision an account or invent credentials.');

console.log('[PASS] Finance role is separate from Verifikator and Viewer permissions.');
console.log('[PASS] Finance owns payment proof/review/reopen and departure review; status-notification retry remains Super Admin-only.');
console.log('[PASS] Applicant-facing campus choices exclude Mu’tah in both UI and backend validation.');
console.log('[PASS] Database role boundary migration preserves existing RPCs and does not create Admin accounts.');
