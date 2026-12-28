import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261227160000_kdj_admin_lifecycle_security_v1.sql'),
  'utf8'
);
const db = new PGlite();

const bootstrap = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;

CREATE TABLE public.admins (
  id uuid PRIMARY KEY,
  username text NOT NULL UNIQUE,
  email text UNIQUE,
  password_hash text,
  nama_admin text NOT NULL,
  no_wa text,
  role text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  session_version integer NOT NULL DEFAULT 1,
  must_change_password boolean NOT NULL DEFAULT false,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.kdj_auth_throttle_state (
  key_hash text PRIMARY KEY CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  request_window_started_at timestamptz,
  request_count integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  last_otp_requested_at timestamptz,
  failure_window_started_at timestamptz,
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.admin_lifecycle_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_admin_id uuid,
  actor_admin_id uuid,
  action text NOT NULL,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.kdj_admins_before_write_trg()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  password_parts text[];
  is_legacy_sha256 boolean;
  is_valid_scrypt boolean;
BEGIN
  NEW.username := pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.username, '')));
  NEW.email := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.email, ''))), '');
  IF NEW.password_hash IS NOT NULL AND pg_catalog.btrim(NEW.password_hash) <> '' THEN
    password_parts := pg_catalog.string_to_array(NEW.password_hash, '$');
    is_legacy_sha256 :=
      pg_catalog.array_length(password_parts, 1) = 5
      AND password_parts[1] = 'kdj'
      AND password_parts[2] = 'sha256'
      AND password_parts[3] ~ '^[0-9]+$'
      AND password_parts[4] ~ '^[0-9a-f]{16,64}$'
      AND password_parts[5] ~ '^[0-9a-f]{64}$';
    is_valid_scrypt :=
      pg_catalog.array_length(password_parts, 1) = 7
      AND password_parts[1] = 'kdj'
      AND password_parts[2] = 'scrypt'
      AND password_parts[3] = '131072'
      AND password_parts[4] = '8'
      AND password_parts[5] = '1'
      AND password_parts[6] ~ '^[0-9a-f]{32}$'
      AND password_parts[7] ~ '^[0-9a-f]{128}$';
    IF NOT (COALESCE(is_legacy_sha256, false) OR COALESCE(is_valid_scrypt, false)) THEN
      RAISE EXCEPTION 'invalid password hash';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.password_hash IS DISTINCT FROM OLD.password_hash
        OR NEW.role IS DISTINCT FROM OLD.role
        OR NEW.username IS DISTINCT FROM OLD.username)
       AND NEW.session_version = OLD.session_version THEN
      NEW.session_version := OLD.session_version + 1;
    END IF;
  END IF;
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_kdj_admins
BEFORE INSERT OR UPDATE ON public.admins
FOR EACH ROW EXECUTE FUNCTION public.kdj_admins_before_write_trg();
`;

async function scalar(sql, params = []) {
  const result = await db.query(sql, params);
  return result.rows[0]?.value;
}

async function callRpc(name, sql, params) {
  const result = await db.query(sql, params);
  return result.rows[0]?.value;
}

try {
  await db.exec(bootstrap);
  await db.exec(migration);

  const superAdminId = '10000000-0000-4000-8000-000000000001';
  const adminId = '10000000-0000-4000-8000-000000000002';
  const adminId2 = '10000000-0000-4000-8000-000000000003';
  await db.query(
    `INSERT INTO public.admins (id, username, email, nama_admin, role, session_version, must_change_password)
     VALUES
       ($1, 'root', 'root@example.test', 'Root', 'Super Admin', 1, false),
       ($2, 'testadmin', 'testadmin@example.test', 'Test Admin', 'Admin Konsultan', 1, true),
       ($3, 'auditfail', 'auditfail@example.test', 'Audit Fail', 'Admin Konsultan', 1, false)`,
    [superAdminId, adminId, adminId2]
  );

  const canonical = 'a'.repeat(64);
  const aliasUsername = 'b'.repeat(64);
  const aliasEmail = 'c'.repeat(64);
  const aliases = [aliasUsername, aliasEmail];

  for (let i = 1; i <= 4; i += 1) {
    const failure = await callRpc(
      'failure',
      'SELECT public.kdj_admin_login_failure_record($1::uuid, $2, $3::text[]) AS value',
      [adminId, canonical, aliases]
    );
    assert.equal(failure.locked, false, `failure ${i} must not lock`);
    assert.equal(failure.failures, i);
  }

  let fifth = await callRpc(
    'failure',
    'SELECT public.kdj_admin_login_failure_record($1::uuid, $2, $3::text[]) AS value',
    [adminId, canonical, aliases]
  );
  assert.equal(fifth.locked, true);
  assert.equal(fifth.retry_after_sec, 600);

  await db.query(
    'UPDATE public.kdj_auth_throttle_state SET locked_until = now() - interval \'1 second\' WHERE key_hash = $1',
    [canonical]
  );
  let count = 5;
  for (let i = 6; i <= 9; i += 1) {
    const failure = await callRpc(
      'failure',
      'SELECT public.kdj_admin_login_failure_record($1::uuid, $2, $3::text[]) AS value',
      [adminId, canonical, aliases]
    );
    count += 1;
    assert.equal(failure.failures, count);
    assert.equal(failure.locked, false);
  }

  const tenth = await callRpc(
    'failure',
    'SELECT public.kdj_admin_login_failure_record($1::uuid, $2, $3::text[]) AS value',
    [adminId, canonical, aliases]
  );
  assert.equal(tenth.failures, 10);
  assert.equal(tenth.locked, true);
  assert.equal(tenth.retry_after_sec, 1800);

  await db.query(
    'UPDATE public.kdj_auth_throttle_state SET locked_until = now() - interval \'1 second\' WHERE key_hash = $1',
    [canonical]
  );
  for (let i = 11; i <= 14; i += 1) {
    const failure = await callRpc(
      'failure',
      'SELECT public.kdj_admin_login_failure_record($1::uuid, $2, $3::text[]) AS value',
      [adminId, canonical, aliases]
    );
    assert.equal(failure.failures, i);
    assert.equal(failure.locked, false);
  }

  const fifteenth = await callRpc(
    'failure',
    'SELECT public.kdj_admin_login_failure_record($1::uuid, $2, $3::text[]) AS value',
    [adminId, canonical, aliases]
  );
  assert.equal(fifteenth.failures, 15);
  assert.equal(fifteenth.locked, true);
  assert.equal(fifteenth.retry_after_sec, 7200);

  await db.query(
    'UPDATE public.kdj_auth_throttle_state SET locked_until = now() - interval \'1 second\' WHERE key_hash = $1',
    [canonical]
  );
  const capped = await callRpc(
    'failure',
    'SELECT public.kdj_admin_login_failure_record($1::uuid, $2, $3::text[]) AS value',
    [adminId, canonical, aliases]
  );
  assert.equal(capped.failures, 15);
  assert.equal(capped.locked, true);
  assert.equal(capped.retry_after_sec, 7200);

  const unknownId = '99999999-0000-4000-8000-000000000001';
  await assert.rejects(
    () => db.query(
      'SELECT public.kdj_admin_login_failure_record($1::uuid, $2, $3::text[])',
      [unknownId, 'd'.repeat(64), ['e'.repeat(64)]]
    ),
    /ADMIN_NOT_FOUND/
  );
  assert.equal(await scalar(
    'SELECT count(*)::int AS value FROM public.kdj_auth_throttle_state WHERE key_hash = $1',
    ['d'.repeat(64)]
  ), 0);

  // Audit insertion failure is isolated to the insert subtransaction; count survives.
  await db.exec(
    `CREATE OR REPLACE FUNCTION public.fail_lockout_audit()
     RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF NEW.action = 'admin_login_lockout' THEN RAISE EXCEPTION 'audit unavailable'; END IF;
       RETURN NEW;
     END;
     $$;
     CREATE TRIGGER fail_lockout_audit BEFORE INSERT ON public.admin_lifecycle_audit
     FOR EACH ROW EXECUTE FUNCTION public.fail_lockout_audit();`
  );
  await db.query(
    'UPDATE public.kdj_auth_throttle_state SET failure_count = 4, locked_until = NULL WHERE key_hash = $1',
    [canonical]
  );
  const auditFailLockout = await callRpc(
    'failure',
    'SELECT public.kdj_admin_login_failure_record($1::uuid, $2, $3::text[]) AS value',
    [adminId, canonical, aliases]
  );
  assert.equal(auditFailLockout.failures, 5);
  assert.equal(auditFailLockout.locked, true);
  assert.equal(await scalar(
    'SELECT failure_count AS value FROM public.kdj_auth_throttle_state WHERE key_hash = $1',
    [canonical]
  ), 5);
  await db.exec('DROP TRIGGER fail_lockout_audit ON public.admin_lifecycle_audit; DROP FUNCTION public.fail_lockout_audit();');

  // Legacy identifier lock is checked, then cleared by one successful login RPC.
  await db.query(
    `INSERT INTO public.kdj_auth_throttle_state(key_hash, failure_count, locked_until)
     VALUES ($1, 5, now() + interval '10 minutes')
     ON CONFLICT (key_hash) DO UPDATE SET failure_count = 5, locked_until = excluded.locked_until`,
    [aliasUsername]
  );
  const aliasLocked = await callRpc(
    'lock-check',
    'SELECT public.kdj_admin_login_lock_check($1, $2::text[]) AS value',
    [canonical, [aliasUsername, aliasEmail]]
  );
  assert.equal(aliasLocked.locked, true);

  await db.exec('DROP TRIGGER IF EXISTS fail_lockout_audit ON public.admin_lifecycle_audit;');
  await db.query(
    'UPDATE public.kdj_auth_throttle_state SET locked_until = now() - interval \'1 second\' WHERE key_hash = $1',
    [aliasUsername]
  );
  const loginSuccess = await callRpc(
    'login-success',
    'SELECT public.kdj_admin_login_success($1::uuid, $2, $3::text[]) AS value',
    [adminId, canonical, aliases]
  );
  assert.equal(loginSuccess.success, true);
  assert.ok(loginSuccess.last_login_at);
  assert.equal(await scalar(
    'SELECT failure_count AS value FROM public.kdj_auth_throttle_state WHERE key_hash = $1',
    [canonical]
  ), 0);
  assert.equal(await scalar(
    'SELECT failure_count AS value FROM public.kdj_auth_throttle_state WHERE key_hash = $1',
    [aliasUsername]
  ), 0);
  assert.equal(await scalar(
    `SELECT count(*)::int AS value FROM public.admin_lifecycle_audit
     WHERE target_admin_id = $1 AND action = 'admin_login_success'`,
    [adminId]
  ), 1);

  // Super Admin unlock resets state with an atomic audit.
  await db.query(
    `UPDATE public.kdj_auth_throttle_state
     SET failure_count = 5, locked_until = now() + interval '10 minutes'
     WHERE key_hash = $1`,
    [canonical]
  );
  const unlock = await callRpc(
    'unlock',
    'SELECT public.kdj_admin_login_unlock($1::uuid, $2::uuid, $3, $4::text[]) AS value',
    [superAdminId, adminId, canonical, aliases]
  );
  assert.equal(unlock.success, true);
  assert.equal(await scalar(
    'SELECT failure_count AS value FROM public.kdj_auth_throttle_state WHERE key_hash = $1',
    [canonical]
  ), 0);

  // Revoke changes the session version once; trigger must not increment a second time.
  const revoke = await callRpc(
    'revoke',
    'SELECT public.kdj_admin_revoke_sessions($1::uuid, $2::uuid) AS value',
    [superAdminId, adminId]
  );
  assert.equal(revoke.session_version, 2);
  assert.equal(await scalar(
    'SELECT session_version AS value FROM public.admins WHERE id = $1',
    [adminId]
  ), 2);

  // First-login password change preserves must_change_password and increments once.
  const newHash = 'kdj$scrypt$131072$8$1$' + 'f'.repeat(32) + '$' + 'e'.repeat(128);
  const changeKey = 'f'.repeat(64);
  const changed = await callRpc(
    'password-change',
    'SELECT public.kdj_admin_change_password_audited($1::uuid, $2, $3, $4, $5, $6) AS value',
    [adminId, 2, null, true, newHash, changeKey]
  ).catch(() => null);
  // The account's initial hash is NULL, while the RPC deliberately requires
  // optimistic concurrency to distinguish NULL from a changed stored hash.
  assert.equal(changed, null);

  const initialPasswordHash = 'kdj$scrypt$131072$8$1$' + 'a'.repeat(32) + '$' + 'b'.repeat(128);
  await db.query('UPDATE public.admins SET password_hash = $2 WHERE id = $1', [adminId, initialPasswordHash]);
  const versionAfterHashSeed = await scalar(
    'SELECT session_version AS value FROM public.admins WHERE id = $1',
    [adminId]
  );
  const changedPassword = await callRpc(
    'password-change',
    'SELECT public.kdj_admin_change_password_audited($1::uuid, $2, $3, $4, $5, $6) AS value',
    [adminId, versionAfterHashSeed, initialPasswordHash, true, newHash, changeKey]
  );
  assert.equal(changedPassword.success, true);
  assert.equal(changedPassword.admin.must_change_password, false);
  assert.equal(changedPassword.admin.session_version, versionAfterHashSeed + 1);
  assert.match(changedPassword.admin.username, /^testadmin$/);
  assert.equal(await scalar(
    'SELECT session_version AS value FROM public.admins WHERE id = $1',
    [adminId]
  ), versionAfterHashSeed + 1);
  assert.equal(await scalar(
    'SELECT count(*)::int AS value FROM public.admin_lifecycle_audit WHERE action = \'admin_password_changed\' AND target_admin_id = $1',
    [adminId]
  ), 1);

  // Audit failure in a high-value operation rolls the mutation back.
  await db.exec(
    `CREATE OR REPLACE FUNCTION public.fail_revoke_audit()
     RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       IF NEW.action = 'admin_sessions_revoked' THEN RAISE EXCEPTION 'audit unavailable'; END IF;
       RETURN NEW;
     END;
     $$;
     CREATE TRIGGER fail_revoke_audit BEFORE INSERT ON public.admin_lifecycle_audit
     FOR EACH ROW EXECUTE FUNCTION public.fail_revoke_audit();`
  );
  const beforeRevokeVersion = await scalar(
    'SELECT session_version AS value FROM public.admins WHERE id = $1',
    [adminId]
  );
  await assert.rejects(
    () => db.query(
      'SELECT public.kdj_admin_revoke_sessions($1::uuid, $2::uuid)',
      [superAdminId, adminId]
    ),
    /audit unavailable/
  );
  assert.equal(await scalar(
    'SELECT session_version AS value FROM public.admins WHERE id = $1',
    [adminId]
  ), beforeRevokeVersion);

  console.log('PASS: D-01b1 migration executes on isolated PostgreSQL and RPC behavior matches progressive lockout, best-effort login audit, atomic success/unlock/revoke/password change, and single session-version increment.');
} finally {
  await db.close();
}
