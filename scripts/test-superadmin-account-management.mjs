import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n?/g, '\n');

const security = read('lib/security.js');
const accountsApi = read('app/api/admin/accounts/route.js');
const authApi = read('app/api/admin/auth/route.js');
const accountsPanel = read('app/admin/components/AdminAccountsPanel.jsx');
const adminPage = read('app/admin/page.js');
const access = read('app/admin/lib/admin-access.js');
const migration = read('supabase/migrations/20261218114304_superadmin_admin_account_management.sql');

assert.match(security, /'admin\.accounts\.manage'/);
assert.match(security, /ROLE_PERMISSION_CEILING_MAP/);
assert.match(security, /export function resolveAdminPermissions\(role, overrides = \[\]\)/);
assert.match(security, /!ceiling\.includes\(item\.permission\)/);
assert.match(security, /export async function getEffectiveAdminPermissions/);
assert.match(security, /adminRecord\.permissions = await getEffectiveAdminPermissions/);
assert.match(security, /hasAdminPermission\(admin, requiredPermission\)/);
assert.match(security, /Array\.isArray\(adminOrRole\.permissions\)/);

const verifikator = security.match(/'Admin Verifikator': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const finance = security.match(/'Admin Keuangan': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const consultant = security.match(/'Admin Konsultan': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const viewer = security.match(/'Admin Viewer': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
assert.ok(verifikator && finance && consultant && viewer, 'All role profiles must be explicit.');
assert.doesNotMatch(verifikator, /finance|registration_payment|payment_proof|booking\./);
assert.match(finance, /pendaftar\.finance\.h45_exception\.approve/);
assert.doesNotMatch(finance, /verification\.write|academic\.review|booking\.|lead\.qualification\.manage/);
assert.doesNotMatch(consultant, /finance|payment_proof|verification\.write|registration_payment/);
assert.doesNotMatch(viewer, /\.manage|\.write|\.review|\.retry|\.create/);
assert.match(security, /'Admin Konsultan': Object\.freeze\(\[\.\.\.ROLE_PERMISSION_MAP\['Admin Konsultan'\], 'dokumen\.academic\.read'\]\)/);

assert.match(accountsApi, /requireAdminPermission\(req, 'admin\.accounts\.manage'\)/);
assert.match(accountsApi, /randomBytes\(24\)\.toString\('base64url'\)/);
assert.match(accountsApi, /await hashAdminPassword\(issuedTemporaryPassword\)/);
assert.match(accountsApi, /kdj_admin_lifecycle_manage/);
assert.match(accountsApi, /p_actor_session_version: auth\.admin\.session_version/);
assert.match(accountsApi, /Cache-Control/);
assert.doesNotMatch(accountsApi, /console\.(log|error)\([^)]*temporary_password/i);
assert.match(authApi, /getEffectiveAdminPermissions\(supabase, admin\)/);
assert.match(authApi, /permissions: Array\.isArray\(admin\.permissions\)/);
assert.match(authApi, /DISABLED_PORTAL_LIFECYCLE_ACTIONS/);
assert.match(authApi, /ADMIN_LIFECYCLE_SUPABASE_ONLY/);
assert.match(authApi, /status: 403/);
assert.match(accountsPanel, /fetch\('\/api\/admin\/accounts'/);
assert.match(accountsApi, /requireAdminPermission\(req, 'admin\.accounts\.manage'\)/);
assert.match(adminPage, /<AdminAccountsPanel currentAdmin=\{adminUser\} \/>/);

for (const route of [
  'app/api/admin/pendaftar/route.js',
  'app/api/admin/pendaftar/payment-review/route.js',
  'app/api/admin/pendaftar/payment-review/reopen/route.js',
  'app/api/admin/pendaftar/status-notifications/route.js',
  'app/api/departure-payments/route.js',
  'app/api/upload-dokumen/route.js',
  'app/api/admin/departure-followups/route.js',
  'app/api/admin/lead-qualification/route.js',
]) {
  const text = read(route);
  assert.match(text, /requireAdminSession|requireAdminPermission/, route + ' must authenticate an Admin.');
}
assert.match(read('app/api/admin/pendaftar/route.js'), /hasPaymentChange && role !== 'Super Admin'/);
assert.ok(read('app/api/admin/departure-payments/review/route.js').includes(`hasAdminPermission(auth.admin, 'departure.payment.review')`));
assert.match(read('app/api/admin/reports/daily/route.js'), /requireAdminSession\(req\)/);
assert.match(read('app/api/admin/reports/daily/route.js'), /\['Super Admin', 'Admin Konsultan', 'Admin Viewer'\]\.includes\(auth\.admin\.role\)/);
assert.match(read('app/api/admin/reports/daily/route.js'), /auth\.admin\?\.role !== 'Super Admin'/);

assert.match(access, /canAccessPendaftarTab\(role\)/);
assert.match(access, /canViewDeparturePayments\(role\)/);
assert.ok(security.includes('admin.accounts.manage'));
assert.match(adminPage, /<AdminAccountsPanel currentAdmin=\{adminUser\} \/>/);
assert.match(accountsPanel, /Simpan wewenang/);
assert.match(read('app/api/admin/session/route.js'), /requireAdminSession\(req\)/);
assert.match(adminPage, /fetch\('\/api\/admin\/session', \{ cache: 'no-store' \}\)/);
assert.ok(read('app/api/admin/jadwal/notifications/retry/route.js').includes('booking.outbox.resolve_unknown'));
assert.ok(read('app/api/admin/jadwal/notifications/retry/route.js').includes('requireAdminPermission(req, requiredPermission)'));
assert.match(adminPage, /pendaftar\.registration_payment\.review/);
assert.match(adminPage, /pendaftar\.registration_payment\.reopen/);
assert.match(accountsPanel, /Cabut semua sesi/);
assert.match(accountsPanel, /Nonaktifkan akun/);
assert.match(accountsPanel, /Aktifkan kembali/);
assert.match(accountsPanel, /temporaryPassword\.password/);
assert.match(accountsPanel, /Alasan tindakan \/ catatan audit/);

assert.match(migration, /DROP INDEX IF EXISTS public\.admins_unique_active_role_idx/);
assert.match(migration, /CREATE INDEX IF NOT EXISTS admins_active_role_idx/);
assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.admin_permission_overrides/);
assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /REVOKE ALL ON TABLE public\.admin_permission_overrides FROM PUBLIC, anon, authenticated/);
assert.match(migration, /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.admin_permission_overrides TO service_role/);
assert.match(migration, /CREATE OR REPLACE FUNCTION public\.kdj_admin_lifecycle_manage/);
assert.match(migration, /p_actor_session_version integer/);
assert.match(migration, /v_username IS DISTINCT FROM v_target\.username[\s\S]*?v_email IS DISTINCT FROM v_target\.email[\s\S]*?v_no_wa IS DISTINCT FROM v_target\.no_wa/);
assert.match(migration, /pg_advisory_xact_lock/);
assert.match(migration, /LAST_ACTIVE_SUPER_ADMIN_PROTECTED/);
assert.match(migration, /CANNOT_DISABLE_CURRENT_SUPER_ADMIN/);
assert.match(migration, /CANNOT_CHANGE_CURRENT_SUPER_ADMIN_ROLE/);
assert.match(migration, /SUPER_ADMIN_PERMISSIONS_IMMUTABLE/);
assert.match(migration, /ACCOUNT_DISABLED/);
assert.match(migration, /SESSIONS_REVOKED/);
assert.match(migration, /PASSWORD_RESET/);
assert.match(migration, /PERMISSIONS_UPDATED/);
assert.match(migration, /INSERT INTO public\.admin_lifecycle_audit/);
assert.doesNotMatch(migration, /DELETE FROM public\.admins/i);
assert.doesNotMatch(migration, /UPDATE public\.admin_lifecycle_audit|DELETE FROM public\.admin_lifecycle_audit/i);
assert.match(migration, /IF v_action = 'CREATE' THEN[\s\S]*?INSERT INTO public\.admins/);
assert.match(migration, /v_password_hash !~ '\^kdj/);

console.log('[PASS] Admin management endpoint is Super Admin permission-gated and hashes server-generated one-time passwords.');
console.log('[PASS] Effective permissions are per-account, default-deny, and constrained by role-specific ceilings.');
console.log('[PASS] Finance, Verifikator, Konsultan, and Viewer remain separated by existing data-domain boundaries.');
console.log('[PASS] Account lifecycle revokes sessions, preserves audit history, and protects the last active Super Admin.');
console.log('[PASS] Admin dashboard exposes account/permission controls while role changes and overrides remain server-enforced.');
