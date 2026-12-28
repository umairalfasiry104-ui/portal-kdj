import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationPath = path.join(root, 'supabase', 'migrations', '20261218155217_prd_v1_h45_exception_controls.sql');
const migration = fs.readFileSync(migrationPath, 'utf8').replace(/\r\n/g, '\n');
const db = new PGlite();

async function query(sql, params = []) { return db.query(sql, params); }
async function scalar(sql, params = []) { return (await query(sql, params)).rows[0]?.value; }
async function expectDbError(promise, code, message) {
  await assert.rejects(promise, (error) => error.code === code && (!message || String(error.message).includes(message)));
}

await db.exec(`
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE public.pendaftar (id uuid PRIMARY KEY);
CREATE TABLE public.admins (
  id uuid PRIMARY KEY,
  role text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  disabled_at timestamptz,
  session_version integer NOT NULL DEFAULT 1
);
CREATE TABLE public.admin_permission_overrides (
  admin_id uuid NOT NULL,
  permission text NOT NULL,
  is_allowed boolean NOT NULL,
  PRIMARY KEY (admin_id, permission)
);
CREATE TABLE public.kdj_departure_batches (
  id uuid PRIMARY KEY,
  status text NOT NULL,
  confirmed_departure_date date
);
CREATE TABLE public.kdj_departure_orders (
  id uuid PRIMARY KEY,
  pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
  departure_batch_id uuid REFERENCES public.kdj_departure_batches(id),
  remaining_amount_idr integer NOT NULL
);
CREATE TABLE public.kdj_departure_installments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id),
  pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
  amount_idr integer NOT NULL
);
`);

await db.exec(migration);

const ids = {
  applicant: '10000000-0000-4000-8000-000000000001',
  batchBefore: '20000000-0000-4000-8000-000000000001',
  batchH45: '20000000-0000-4000-8000-000000000002',
  batchUnconfirmed: '20000000-0000-4000-8000-000000000003',
  orderBefore: '30000000-0000-4000-8000-000000000001',
  orderH45: '30000000-0000-4000-8000-000000000002',
  orderUnconfirmed: '30000000-0000-4000-8000-000000000003',
  finance: '40000000-0000-4000-8000-000000000001',
  superAdmin: '40000000-0000-4000-8000-000000000002',
  verifier: '40000000-0000-4000-8000-000000000003',
  financeDenied: '40000000-0000-4000-8000-000000000004'
};

await query(`INSERT INTO public.pendaftar(id) VALUES ($1)`, [ids.applicant]);
await query(`
INSERT INTO public.admins(id,role,is_active,session_version) VALUES
($1,'Admin Keuangan',true,7),($2,'Super Admin',true,9),($3,'Admin Verifikator',true,2),($4,'Admin Keuangan',true,5)
`, [ids.finance, ids.superAdmin, ids.verifier, ids.financeDenied]);
await query(`INSERT INTO public.admin_permission_overrides(admin_id,permission,is_allowed) VALUES ($1,'pendaftar.finance.h45_exception.approve',false)`, [ids.financeDenied]);
await query(`
INSERT INTO public.kdj_departure_batches(id,status,confirmed_departure_date) VALUES
($1,'CONFIRMED',(now() AT TIME ZONE 'Asia/Jakarta')::date + 46),
($2,'CONFIRMED',(now() AT TIME ZONE 'Asia/Jakarta')::date + 45),
($3,'DRAFT',NULL)
`, [ids.batchBefore, ids.batchH45, ids.batchUnconfirmed]);
await query(`
INSERT INTO public.kdj_departure_orders(id,pendaftar_id,departure_batch_id,remaining_amount_idr) VALUES
($1,$4,$2,10000000),($3,$4,$5,15000000),('30000000-0000-4000-8000-000000000003',$4,$6,12000000)
`, [ids.orderBefore, ids.batchBefore, ids.orderH45, ids.applicant, ids.batchH45, ids.batchUnconfirmed]);

const preH45Policy = await scalar(`SELECT public.kdj_get_departure_payment_policy($1) AS value`, [ids.orderBefore]);
assert.equal(preH45Policy.full_balance_required, false);
assert.equal(preH45Policy.policy_code, 'FLEXIBLE_INSTALLMENTS');
await query(`INSERT INTO public.kdj_departure_installments(order_id,pendaftar_id,amount_idr) VALUES ($1,$2,5000000)`, [ids.orderBefore, ids.applicant]);

const h45Policy = await scalar(`SELECT public.kdj_get_departure_payment_policy($1) AS value`, [ids.orderH45]);
assert.equal(h45Policy.full_balance_required, true);
assert.equal(h45Policy.policy_code, 'FULL_BALANCE_REQUIRED');
assert.equal(h45Policy.required_payment_amount_idr, 15000000);
await expectDbError(
  query(`INSERT INTO public.kdj_departure_installments(order_id,pendaftar_id,amount_idr) VALUES ($1,$2,5000000)`, [ids.orderH45, ids.applicant]),
  '23514',
  'H45_FULL_BALANCE_REQUIRED'
);
await query(`INSERT INTO public.kdj_departure_installments(order_id,pendaftar_id,amount_idr) VALUES ($1,$2,15000000)`, [ids.orderH45, ids.applicant]);

const unconfirmedPolicy = await scalar(`SELECT public.kdj_get_departure_payment_policy($1) AS value`, [ids.orderUnconfirmed]);
assert.equal(unconfirmedPolicy.full_balance_required, false);
assert.equal(unconfirmedPolicy.policy_code, 'FINAL_DEPARTURE_DATE_NOT_CONFIRMED');
await query(`INSERT INTO public.kdj_departure_installments(order_id,pendaftar_id,amount_idr) VALUES ($1,$2,3000000)`, [ids.orderUnconfirmed, ids.applicant]);

const today = await scalar(`SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date::text AS value`);
const dueDate = new Date(`${today}T00:00:00Z`);
dueDate.setUTCDate(dueDate.getUTCDate() + 3);
const dueDateText = dueDate.toISOString().slice(0, 10);

await expectDbError(
  query(`SELECT public.kdj_admin_manage_departure_h45_exception($1,$2,2,'APPROVE',$3,'Jadwal cicilan khusus','Uji penolakan Verifikator') AS value`, [ids.orderUnconfirmed, ids.verifier, dueDateText]),
  '42501',
  'H45_EXCEPTION_APPROVAL_REQUIRES_FINANCE_OR_SUPER_ADMIN'
);
await expectDbError(
  query(`SELECT public.kdj_admin_manage_departure_h45_exception($1,$2,5,'APPROVE',$3,'Jadwal cicilan khusus','Uji penolakan override') AS value`, [ids.orderUnconfirmed, ids.financeDenied, dueDateText]),
  '42501',
  'H45_EXCEPTION_PERMISSION_DENIED'
);

const approved = await scalar(
  `SELECT public.kdj_admin_manage_departure_h45_exception($1,$2,7,'APPROVE',$3,'Cicilan bertahap sesuai jadwal khusus','Permohonan tertulis dan kemampuan pembayaran diverifikasi') AS value`,
  [ids.orderH45, ids.finance, dueDateText]
);
assert.equal(approved.success, true);
assert.equal(approved.exception.approved_role, 'Admin Keuangan');
assert.equal(approved.exception.approved_due_date, dueDateText);

const exceptionPolicy = await scalar(`SELECT public.kdj_get_departure_payment_policy($1) AS value`, [ids.orderH45]);
assert.equal(exceptionPolicy.full_balance_required, false);
assert.equal(exceptionPolicy.exception_active, true);
assert.equal(exceptionPolicy.policy_code, 'APPROVED_SPECIAL_SCHEDULE');
await query(`INSERT INTO public.kdj_departure_installments(order_id,pendaftar_id,amount_idr) VALUES ($1,$2,2000000)`, [ids.orderH45, ids.applicant]);

const revoked = await scalar(
  `SELECT public.kdj_admin_manage_departure_h45_exception($1,$2,9,'REVOKE',NULL,NULL,'Jadwal khusus dicabut setelah evaluasi ulang') AS value`,
  [ids.orderH45, ids.superAdmin]
);
assert.equal(revoked.success, true);
assert.equal(revoked.action, 'REVOKE');
await expectDbError(
  query(`INSERT INTO public.kdj_departure_installments(order_id,pendaftar_id,amount_idr) VALUES ($1,$2,1000000)`, [ids.orderH45, ids.applicant]),
  '23514',
  'H45_FULL_BALANCE_REQUIRED'
);

assert.equal(await scalar(`SELECT count(*)::text AS value FROM public.kdj_departure_h45_exception_events WHERE order_id=$1`, [ids.orderH45]), '2');
assert.equal(await scalar(`SELECT relrowsecurity AS value FROM pg_class WHERE oid='public.kdj_departure_h45_exceptions'::regclass`), true);
assert.equal(await scalar(`SELECT relrowsecurity AS value FROM pg_class WHERE oid='public.kdj_departure_h45_exception_events'::regclass`), true);
assert.equal(await scalar(`SELECT has_function_privilege('service_role','public.kdj_get_departure_payment_policy(uuid)','EXECUTE') AS value`), true);
assert.equal(await scalar(`SELECT has_function_privilege('authenticated','public.kdj_get_departure_payment_policy(uuid)','EXECUTE') AS value`), false);

console.log('PASS: H-45 SQL migration, Jakarta deadline calculation, partial/full installment enforcement, unconfirmed-date safety, Finance/Super Admin exception approval, Verifikator/denied-permission rejection, revoke/audit, RLS and function ACL.');
await db.close();
