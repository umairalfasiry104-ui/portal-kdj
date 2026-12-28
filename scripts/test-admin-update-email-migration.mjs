import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationPath = path.join(root, 'supabase', 'migrations', '20261229100000_kdj_admin_update_pendaftar_email_v1.sql');
const migration = fs.readFileSync(migrationPath, 'utf8').replace(/\r\n/g, '\n');
const db = new PGlite();
const query = (sql, params = []) => db.query(sql, params);
const rows = async (sql, params = []) => (await query(sql, params)).rows;
const value = async (sql, params = []) => (await rows(sql, params))[0]?.value;
const expectError = async (promise, code, marker) => assert.rejects(
  promise,
  (error) => error.code === code && (!marker || String(error.message).includes(marker))
);

await db.exec(`
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE ROLE service_role;

  CREATE TABLE public.admins (
    id uuid PRIMARY KEY,
    role text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    disabled_at timestamptz
  );

  CREATE TABLE public.pendaftar (
    id uuid PRIMARY KEY,
    email text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT pendaftar_email_normalized_check CHECK (
      email IS NULL OR (
        email = lower(btrim(email))
        AND length(email) BETWEEN 3 AND 254
        AND email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
      )
    )
  );
  CREATE UNIQUE INDEX pendaftar_email_lower_unique_idx
    ON public.pendaftar (lower(btrim(email)))
    WHERE email IS NOT NULL AND btrim(email) <> '';

  CREATE TABLE public.kdj_email_otp_auth (
    id uuid PRIMARY KEY,
    email text NOT NULL,
    is_used boolean NOT NULL DEFAULT false,
    invalidated_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
`);

await db.exec(migration);

const ids = {
  superAdmin: '40000000-0000-4000-8000-000000000001',
  verifier: '40000000-0000-4000-8000-000000000002',
  inactiveAdmin: '40000000-0000-4000-8000-000000000003',
  target: '10000000-0000-4000-8000-000000000001',
  competitor: '10000000-0000-4000-8000-000000000002',
  nullTarget: '10000000-0000-4000-8000-000000000003'
};

await query(
  `INSERT INTO public.admins(id, role, is_active, disabled_at)
   VALUES ($1, 'Super Admin', true, NULL),
          ($2, 'Admin Verifikator', true, NULL),
          ($3, 'Super Admin', false, now())`,
  [ids.superAdmin, ids.verifier, ids.inactiveAdmin]
);
await query(
  `INSERT INTO public.pendaftar(id, email)
   VALUES ($1, 'old@example.test'), ($2, 'taken@example.test'), ($3, NULL)`,
  [ids.target, ids.competitor, ids.nullTarget]
);
await query(
  `INSERT INTO public.kdj_email_otp_auth(id, email, is_used) VALUES
   ('50000000-0000-4000-8000-000000000001', 'old@example.test', false),
   ('50000000-0000-4000-8000-000000000002', 'old@example.test', false),
   ('50000000-0000-4000-8000-000000000003', 'old@example.test', true)`
);

const first = (await rows(
  'SELECT public.kdj_admin_update_pendaftar_email($1, $2, $3, $4) AS result',
  [ids.target, ' NEW@EXAMPLE.TEST ', 'Koreksi alamat email pendaftar lama', ids.superAdmin]
))[0].result;
assert.equal(first.status, 'UPDATED');
assert.equal(Number(first.invalidated_otp_count), 2);
assert.equal(await value('SELECT email AS value FROM public.pendaftar WHERE id=$1', [ids.target]), 'new@example.test');
assert.equal(await value(`SELECT count(*)::text AS value FROM public.kdj_email_otp_auth
  WHERE email='old@example.test' AND is_used IS FALSE`), '0');
assert.equal(await value(`SELECT count(*)::text AS value FROM public.kdj_email_otp_auth
  WHERE email='old@example.test' AND is_used IS TRUE AND invalidated_at IS NOT NULL`), '2');
assert.equal(await value('SELECT count(*)::text AS value FROM public.kdj_pendaftar_email_change_events'), '1');

const event = (await rows(
  `SELECT old_email_hash, new_email_hash, had_previous_email, reason, invalidated_otp_count
   FROM public.kdj_pendaftar_email_change_events WHERE pendaftar_id=$1`,
  [ids.target]
))[0];
assert.equal(event.old_email_hash, createHash('sha256').update('old@example.test').digest('hex'));
assert.equal(event.new_email_hash, createHash('sha256').update('new@example.test').digest('hex'));
assert.equal(event.had_previous_email, true);
assert.equal(event.invalidated_otp_count, 2);
assert.equal(JSON.stringify(event).includes('old@example.test'), false);
assert.equal(JSON.stringify(event).includes('new@example.test'), false);

const noOp = (await rows(
  'SELECT public.kdj_admin_update_pendaftar_email($1, $2, $3, $4) AS result',
  [ids.target, 'new@example.test', 'Email sudah benar dan terverifikasi', ids.superAdmin]
))[0].result;
assert.equal(noOp.status, 'NOOP');
assert.equal(await value('SELECT count(*)::text AS value FROM public.kdj_pendaftar_email_change_events'), '1');

const conflict = (await rows(
  'SELECT public.kdj_admin_update_pendaftar_email($1, $2, $3, $4) AS result',
  [ids.target, 'TAKEN@EXAMPLE.TEST', 'Email tujuan telah dipastikan milik pendaftar ini', ids.superAdmin]
))[0].result;
assert.equal(conflict.status, 'EMAIL_ALREADY_IN_USE');
assert.equal(await value('SELECT email AS value FROM public.pendaftar WHERE id=$1', [ids.target]), 'new@example.test');
assert.equal(await value('SELECT count(*)::text AS value FROM public.kdj_pendaftar_email_change_events'), '1');

const linked = (await rows(
  'SELECT public.kdj_admin_update_pendaftar_email($1, $2, $3, $4) AS result',
  [ids.nullTarget, 'linked@example.test', 'Tautkan email pada akun lama tanpa alamat', ids.superAdmin]
))[0].result;
assert.equal(linked.status, 'UPDATED');
assert.equal(Number(linked.invalidated_otp_count), 0);
const linkedEvent = (await rows(
  'SELECT old_email_hash, new_email_hash, had_previous_email FROM public.kdj_pendaftar_email_change_events WHERE pendaftar_id=$1',
  [ids.nullTarget]
))[0];
assert.equal(linkedEvent.old_email_hash, null);
assert.equal(linkedEvent.new_email_hash, createHash('sha256').update('linked@example.test').digest('hex'));
assert.equal(linkedEvent.had_previous_email, false);
assert.equal(await value('SELECT count(*)::text AS value FROM public.kdj_pendaftar_email_change_events'), '2');

await expectError(
  query('SELECT public.kdj_admin_update_pendaftar_email($1, $2, $3, $4)', [
    ids.target, 'blocked@example.test', 'Percobaan oleh Verifikator', ids.verifier
  ]),
  '42501',
  'ADMIN_EMAIL_CHANGE_SUPER_ADMIN_REQUIRED'
);
await expectError(
  query('SELECT public.kdj_admin_update_pendaftar_email($1, $2, $3, $4)', [
    ids.target, 'blocked@example.test', 'Percobaan akun nonaktif', ids.inactiveAdmin
  ]),
  '42501',
  'ADMIN_EMAIL_CHANGE_SUPER_ADMIN_REQUIRED'
);
await expectError(
  query('SELECT public.kdj_admin_update_pendaftar_email($1, $2, $3, $4)', [
    ids.target, 'not-an-email', 'Alasan valid untuk email invalid', ids.superAdmin
  ]),
  '22023',
  'INVALID_ADMIN_EMAIL_ADDRESS'
);
await expectError(
  query('SELECT public.kdj_admin_update_pendaftar_email($1, $2, $3, $4)', [
    ids.target, 'valid@example.test', 'x', ids.superAdmin
  ]),
  '22023',
  'INVALID_ADMIN_EMAIL_CHANGE'
);
await expectError(
  query('SELECT public.kdj_admin_update_pendaftar_email($1, $2, $3, $4)', [
    '10000000-0000-4000-8000-000000000099', 'valid@example.test', 'Alasan untuk ID yang tidak ada', ids.superAdmin
  ]),
  'P0002',
  'PENDAFTAR_NOT_FOUND'
);

await expectError(
  query('UPDATE public.kdj_pendaftar_email_change_events SET reason = reason WHERE pendaftar_id=$1', [ids.target]),
  '55000',
  'PENDAFTAR_EMAIL_CHANGE_AUDIT_APPEND_ONLY'
);
await expectError(
  query('DELETE FROM public.kdj_pendaftar_email_change_events WHERE pendaftar_id=$1', [ids.target]),
  '55000',
  'PENDAFTAR_EMAIL_CHANGE_AUDIT_APPEND_ONLY'
);

const security = (await rows(`
  SELECT
    c.relrowsecurity AS rls_enabled,
    (SELECT count(*)::integer FROM pg_catalog.pg_policies p
      WHERE p.schemaname='public' AND p.tablename='kdj_pendaftar_email_change_events') AS policy_count,
    pg_catalog.has_table_privilege('anon','public.kdj_pendaftar_email_change_events','SELECT') AS anon_select,
    pg_catalog.has_table_privilege('authenticated','public.kdj_pendaftar_email_change_events','SELECT') AS authenticated_select,
    pg_catalog.has_table_privilege('service_role','public.kdj_pendaftar_email_change_events','SELECT') AS service_select,
    p.prosecdef AS rpc_security_definer,
    p.proconfig AS rpc_config,
    pg_catalog.has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
    pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute,
    pg_catalog.has_function_privilege('service_role',p.oid,'EXECUTE') AS service_execute
  FROM pg_catalog.pg_class c
  CROSS JOIN pg_catalog.pg_proc p
  WHERE c.oid='public.kdj_pendaftar_email_change_events'::regclass
    AND p.oid='public.kdj_admin_update_pendaftar_email(uuid,text,text,uuid)'::regprocedure
`))[0];
assert.equal(security.rls_enabled, true);
assert.equal(Number(security.policy_count), 0);
assert.equal(security.anon_select, false);
assert.equal(security.authenticated_select, false);
assert.equal(security.service_select, false);
assert.equal(security.rpc_security_definer, true);
assert.ok(security.rpc_config?.includes('search_path=""'));
assert.equal(security.anon_execute, false);
assert.equal(security.authenticated_execute, false);
assert.equal(security.service_execute, true);

console.log('[PASS] Email normalization and unique conflict return EMAIL_ALREADY_IN_USE.');
console.log('[PASS] OTPs for old email are invalidated atomically; already-used OTPs remain unchanged.');
console.log('[PASS] Audit stores SHA-256 hashes only, and no-op changes create no extra audit row.');
console.log('[PASS] Super Admin-only RPC, 404/400 mappings, immutable audit trigger, RLS/ACL, and pinned search_path verified.');

await db.close();
