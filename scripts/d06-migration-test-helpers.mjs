import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
export const portalRoot = path.resolve(scriptsDir, '..');
export const migrationDir = path.join(portalRoot, 'supabase', 'migrations');
export const FIRST_TARGET = '20261227150000';
export const LAST_TARGET = '20261228163000';
export const PG_CRON_MIGRATION = '20261109134305_kdj_enable_pg_cron_staging_20261109.sql';

export const ids = Object.freeze({
  super: '90000000-0000-4000-8000-000000000001',
  verifier: '90000000-0000-4000-8000-000000000002',
  consultant: '90000000-0000-4000-8000-000000000003',
  finance: '90000000-0000-4000-8000-000000000004',
  viewer: '90000000-0000-4000-8000-000000000005'
});

export const uuid = () => crypto.randomUUID();
export const sha256 = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
export const scalar = async (db, sql, params = []) => (await db.query(sql, params)).rows[0];
export const rows = async (db, sql, params = []) => (await db.query(sql, params)).rows;

export async function createD06Database() {
  const db = new PGlite({ extensions: { pgcrypto } });
  const files = fs.readdirSync(migrationDir).filter((name) => name.endsWith('.sql')).sort();
  const baseline = files.filter((name) => name < FIRST_TARGET);
  const target = files.filter((name) =>
    name.slice(0, 14) >= FIRST_TARGET && name.slice(0, 14) <= LAST_TARGET
  );
  assert.equal(baseline.length, 38, 'Expected 37 Production historical migrations plus the single pg_cron migration.');
  assert.equal(target.length, 17, 'Expected exactly protected D-01..D-06a target migrations #1-#17.');
  assert.equal(target[0], '20261227150000_kdj_admin_finance_role_v1.sql');
  assert.equal(target[1], '20261227153000_kdj_admin_finance_rpc_gates_v1.sql');
  assert.equal(target.at(-1), '20261228163000_kdj_auto_archive_and_daily_report_v1.sql');
  assert.ok(baseline.includes('20261125035817_support_jordan_yemen_whatsapp_numbers.sql'));

  await db.exec([
    'CREATE SCHEMA IF NOT EXISTS extensions;',
    'CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;',
    'CREATE SCHEMA IF NOT EXISTS storage;',
    'CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text NOT NULL,public boolean NOT NULL DEFAULT false,file_size_limit bigint,allowed_mime_types text[]);',
    'CREATE TABLE IF NOT EXISTS storage.objects(id text PRIMARY KEY,bucket_id text NOT NULL,name text NOT NULL);',
    'ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;',
    'DO $roles$ BEGIN',
    "IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;",
    "IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;",
    "IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;",
    "IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='postgres') THEN CREATE ROLE postgres SUPERUSER; END IF;",
    'END; $roles$;'
  ].join('\n'));

  async function applySql(file) {
    const sql = fs.readFileSync(path.join(migrationDir, file), 'utf8').replace(/^\uFEFF/, '');
    try {
      await db.exec(sql);
    } catch (error) {
      error.message = 'Raw migration replay failed at ' + file + ': ' + error.message;
      throw error;
    }
  }

  async function applyCutoverDoc(file) {
    const docPath = path.join(portalRoot, 'docs', 'cutover-20261228', file);
    const sql = fs.readFileSync(docPath, 'utf8').replace(/^\uFEFF/, '');
    try {
      await db.exec(sql);
    } catch (error) {
      error.message = 'Cutover delta replay failed at ' + file + ': ' + error.message;
      throw error;
    }
  }

  let appliedHistorical = 0;
  for (const file of baseline) {
    if (file === PG_CRON_MIGRATION) continue;
    await applySql(file);
    appliedHistorical += 1;
  }
  assert.equal(appliedHistorical, 37);

  // Production already has Admin Keuangan in admins_role_check, so #1 is skipped.
  // Delta A replaces #2 only for the financial-document resend gate; the other
  // Finance role predicates are already present in the historical Production base.
  await applyCutoverDoc('delta-a-resend-gate.sql');
  for (const file of target.slice(2, 6)) await applySql(file); // #3-#6

  // Retire the old empty H-45 tables/functions/trigger before #7 creates its
  // replacement ledger. The replacement trigger retains only general integrity.
  await applyCutoverDoc('delta-b-retire-old-h45-thin-trigger.sql');
  for (const file of target.slice(6)) await applySql(file); // #7-#17

  // Delta C is the forward-only per-account override guard after #17.
  await applySql('20261228170000_kdj_h45_exception_override_guard_v1.sql');

  return { db, baselineCount: appliedHistorical, targetCount: target.length };
}
export async function seedAdmins(db) {
  await db.query(
    `INSERT INTO public.admins(id,username,nama_admin,role,is_active)
     VALUES
       ($1,'d06-super','D06 Super Admin','Super Admin',true),
       ($2,'d06-verifier','D06 Verifikator','Admin Verifikator',true),
       ($3,'d06-consultant','D06 Konsultan','Admin Konsultan',true),
       ($4,'d06-finance','D06 Keuangan','Admin Keuangan',true),
       ($5,'d06-viewer','D06 Viewer','Admin Viewer',true)`,
    [ids.super, ids.verifier, ids.consultant, ids.finance, ids.viewer]
  );
}

export async function seedOtpOnly(db, phone, label = 'otp-only') {
  const id = uuid();
  const old = await scalar(db, "SELECT (pg_catalog.now() - interval '40 days')::timestamptz AS at");
  await db.query(
    `INSERT INTO public.pendaftar(
       id,no_wa,status_pendaftaran,status_pembayaran,created_at,updated_at
     ) VALUES($1,$2,'draft_berkas','Belum Bayar',$3,$3)`,
    [id, phone, old.at]
  );
  return { id, phone, label };
}

export async function assertReject(db, sql, params = [], pattern = undefined) {
  let error;
  try {
    await db.query(sql, params);
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'Expected database statement to reject: ' + sql);
  if (pattern) assert.match(error.message, pattern);
  return error;
}

export async function closeD06Database(db) {
  await db.close();
}
