import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261227160000_kdj_admin_lifecycle_security_v1.sql'), 'utf8');
const foundation = fs.readFileSync(path.join(root, 'supabase/migrations/20261028000000_kdj_foundation_tables.sql'), 'utf8');
const passwordTrigger = fs.readFileSync(path.join(root, 'supabase/migrations/20261114152234_admin_scrypt_hash_trigger_guard.sql'), 'utf8');
const passwordRoute = fs.readFileSync(path.join(root, 'app/api/admin/auth/change-password/route.js'), 'utf8');

const auditTableStart = foundation.indexOf('CREATE TABLE public.admin_lifecycle_audit');
assert.ok(auditTableStart >= 0, 'Existing admin_lifecycle_audit table must be reused');
const auditTable = foundation.slice(auditTableStart, foundation.indexOf(');', auditTableStart) + 2);
assert.match(auditTable, /target_admin_id uuid,/);
assert.match(auditTable, /actor_admin_id uuid,/);
assert.match(auditTable, /action text NOT NULL,/);
assert.doesNotMatch(auditTable, /REFERENCES|CHECK\s*\(/i);

const expectedActions = [
  'admin_login_success',
  'admin_logout',
  'admin_login_lockout',
  'admin_login_unlocked',
  'admin_sessions_revoked',
  'admin_password_changed'
];
for (const action of expectedActions) assert.ok(migration.includes(`'${action}'`), `Missing lifecycle action: ${action}`);

const functionNames = [
  'kdj_admin_login_lock_check',
  'kdj_admin_login_failure_record',
  'kdj_admin_login_success',
  'kdj_admin_logout_audit',
  'kdj_admin_login_unlock',
  'kdj_admin_revoke_sessions',
  'kdj_admin_change_password_audited'
];
for (const name of functionNames) {
  const escaped = name.replace(/[.*+?^()|[\]\\]/g, '\\$&');
  const start = migration.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(start >= 0, `Missing RPC definition ${name}`);
  const next = migration.indexOf('CREATE OR REPLACE FUNCTION public.', start + 1);
  const block = migration.slice(start, next < 0 ? migration.indexOf('REVOKE ALL ON FUNCTION', start) : next);
  assert.match(block, /SECURITY DEFINER/);
  assert.match(block, /SET search_path = ''/);
  assert.ok(migration.includes(`REVOKE ALL ON FUNCTION public.${name}(`), `Missing REVOKE for ${name}`);
  assert.ok(migration.includes(`GRANT EXECUTE ON FUNCTION public.${name}(`), `Missing GRANT for ${name}`);
}

assert.match(migration, /ADD COLUMN IF NOT EXISTS last_login_at timestamptz/);
assert.match(migration, /INSERT INTO public\.admin_lifecycle_audit/);
assert.match(passwordTrigger, /is_valid_scrypt/);
assert.match(passwordTrigger, /NEW\.session_version = OLD\.session_version/);
assert.match(passwordRoute, /kdj_admin_change_password_audited/);
assert.match(passwordRoute, /p_expected_session_version: currentSessionVersion/);
assert.match(passwordRoute, /p_expected_password_hash: admin\.password_hash/);
assert.match(passwordRoute, /p_expected_must_change_password: isFirstLoginChange/);

console.log('PASS: Existing audit table shape, lifecycle action coverage, RPC security ACLs, last_login_at, and scrypt trigger compatibility.');
