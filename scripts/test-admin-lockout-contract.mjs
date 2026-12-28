import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261227160000_kdj_admin_lifecycle_security_v1.sql'), 'utf8');
const security = fs.readFileSync(path.join(root, 'lib/security.js'), 'utf8');
const loginRoute = fs.readFileSync(path.join(root, 'app/api/admin/auth/route.js'), 'utf8');

assert.ok(migration.includes('v_failure_count := LEAST(15, COALESCE(v_state.failure_count, 0) + 1)'));
assert.ok(migration.includes('WHEN v_failure_count = 5 THEN 600'));
assert.ok(migration.includes('WHEN v_failure_count = 10 THEN 1800'));
assert.ok(migration.includes('WHEN v_failure_count = 15 THEN 7200'));
assert.ok(migration.includes('failure_window_started_at = COALESCE(failure_window_started_at, pg_catalog.now())'));
assert.ok(migration.includes("'kdj-admin-login-failure:' || p_admin_key_hash"));
assert.ok(migration.includes("'kdj-auth-failure:' || legacy.key_hash"));
assert.ok(migration.includes('state.key_hash = p_admin_key_hash'));
assert.ok(migration.includes('EXCEPTION WHEN OTHERS THEN\n      NULL;\n    END;'));
assert.ok(migration.includes('FROM public.admins AS admin\n      WHERE admin.id = p_admin_id'));
assert.ok(!migration.includes('CREATE TABLE public.audit_logs'));
assert.ok(!migration.includes('CREATE OR REPLACE FUNCTION public.kdj_auth_lock_record_failure'));
assert.ok(!/ADD COLUMN[^;]*(failed_attempts|locked_until)/i.test(migration));

assert.ok(security.includes("createAuthThrottleKeyHash('admin-login-account-id', admin.id)"));
assert.ok(security.includes("createAuthThrottleKeyHash('admin-login-account', identifier)"));
assert.ok(security.includes('export async function checkAdminLoginLock'));
assert.ok(security.includes('export async function recordAdminLoginFailure'));
assert.ok(security.includes('export async function recordAdminLoginSuccess'));

assert.ok(loginRoute.includes('checkAdminLoginLock('));
assert.ok(loginRoute.includes('recordAdminLoginFailure('));
assert.ok(loginRoute.includes('recordAdminLoginSuccess('));
assert.ok(loginRoute.includes("'admin-login-account'"));
assert.ok(loginRoute.includes('function invalidCredentialsResponse'));

console.log('PASS: Admin progressive lockout tiers, stable Admin-ID key, legacy alias transition, unknown-identifier throttle, and best-effort lockout audit.');
