import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationPath = path.join(root, "supabase", "migrations", "20261218172833_kdj_lead_data_retention_workflow.sql");
const migration = fs.readFileSync(migrationPath, "utf8").replace(/\r\n/g, "\n");
const h45FixMigrationPath = path.join(root, "supabase", "migrations", "20261230150000_kdj_fix_lead_retention_legacy_h45_refs_v1.sql");
const h45FixMigration = fs.readFileSync(h45FixMigrationPath, "utf8").replace(/\r\n/g, "\n");
const db = new PGlite();
const q = (sql, params = []) => db.query(sql, params);
const r = async (sql, params = []) => (await q(sql, params)).rows;
const value = async (sql, params = []) => (await r(sql, params))[0]?.value;
const expectError = async (promise, code, marker) => assert.rejects(promise, (error) => error.code === code && (!marker || String(error.message).includes(marker)));

const schema = [
"CREATE ROLE anon;",
"CREATE ROLE authenticated;",
"CREATE ROLE service_role;",
"CREATE TABLE public.admins(id uuid primary key, role text not null, is_active boolean not null default true);",
"CREATE TABLE public.pendaftar(id uuid primary key, no_wa text not null, phone text, status_pendaftaran text not null default 'Leads Baru', status_pembayaran text not null default 'Belum Bayar', bukti_bayar_url text, chat_handler text not null default 'BOT', created_at timestamptz not null default now(), updated_at timestamptz not null default now());",
"CREATE TABLE public.kdj_followup_profiles(profile_id uuid primary key, phone_local text not null unique, consent_granted boolean not null default false, consent_source text, consent_text_version text, consented_at timestamptz, consent_evidence jsonb not null default '{}'::jsonb, opted_out_at timestamptz, first_inbound_at timestamptz, last_inbound_at timestamptz, last_inbound_message_id text, sequence_id uuid, sequence_status text not null default 'IDLE', stop_reason text, admin_stopped_at timestamptz, admin_stopped_by uuid, admin_stop_reason text, consent_prompt_claimed_at timestamptz, consent_prompted_at timestamptz, consent_prompt_version text, consent_prompt_message_id text, consent_prompt_claim_token uuid, consent_prompt_lease_expires_at timestamptz, consent_prompt_sequence_id uuid, consent_prompt_send_started_at timestamptz, consent_prompt_outcome text, consent_prompt_failure_code text, consent_prompt_attempt_count integer not null default 0, updated_at timestamptz not null default now());",
"CREATE TABLE public.kdj_followup_control_events(id uuid primary key, profile_id uuid not null references public.kdj_followup_profiles(profile_id) on delete restrict, phone_local text not null constraint kdj_followup_control_events_phone_local_check check(phone_local ~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'), action text not null, actor_admin_id uuid, reason text not null, created_at timestamptz not null default now());",
"CREATE TABLE public.kdj_followup_consent_events(id uuid primary key, phone_local text not null constraint kdj_followup_consent_events_phone_local_check check(phone_local ~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'), action text not null constraint kdj_followup_consent_events_action_check check(action in ('GRANTED','WITHDRAWN')), source text not null constraint kdj_followup_consent_events_source_check check(source in ('PORTAL','WHATSAPP')), text_version text not null, consent_text text not null, evidence jsonb not null default '{}'::jsonb, created_at timestamptz not null default now());",
"CREATE TABLE public.kdj_followup_conversation_state(phone_local text primary key, conversation_status text not null, session_snapshot jsonb not null default '{}'::jsonb, last_inbound_at timestamptz, last_inbound_message_id text, last_activity_at timestamptz not null default now(), updated_at timestamptz not null default now());",
"CREATE TABLE public.kdj_followup_jobs(id uuid primary key, phone_local text not null, updated_at timestamptz not null default now());",
"CREATE TABLE public.kdj_followup_cloud_reply_events(id uuid primary key, provider_message_id text not null, phone_local text not null, message_preview text not null, is_opt_out boolean not null default false, received_at timestamptz not null default now(), created_at timestamptz not null default now());",
"CREATE TABLE public.kdj_lead_qualifications(id uuid primary key, phone_local text not null, updated_at timestamptz not null default now());",
"CREATE TABLE public.kdj_lead_qualification_events(id uuid primary key, qualification_id uuid not null references public.kdj_lead_qualifications(id) on delete restrict, phone_local text not null constraint kdj_lead_qualification_events_phone_local_check check(phone_local ~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'), actor_type text not null, actor_admin_id uuid, action text not null, previous_category text, previous_operational_status text, category text not null, operational_status text not null, rationale text, evidence jsonb not null default '{}'::jsonb, created_at timestamptz not null default now());",
"CREATE TABLE public.wa_contact_identity_map(phone_local text primary key, chat_id text not null, updated_at timestamptz not null default now());",
"CREATE TABLE public.otp_auth(id uuid primary key, no_wa text not null);",
"CREATE TABLE public.jadwal_konsultasi(id uuid primary key, no_wa text not null, nama_leads text not null default 'Lead', metode text not null default 'Zoom', jadwal_pilihan timestamptz not null, updated_at timestamptz not null default now(), status text not null default 'Terjadwal', topik text, catatan text, notification_error text);",
"CREATE TABLE public.booking_notification_outbox(id uuid primary key, booking_id uuid not null references public.jadwal_konsultasi(id) on delete cascade, event_type text not null, recipient_phone text not null, recipient_name text not null, booking_status text, previous_jadwal_pilihan timestamptz, jadwal_pilihan timestamptz not null, previous_metode text, metode text not null, idempotency_key text not null unique, status text not null, attempts integer not null default 0, manual_retry_count integer not null default 0, last_manual_retry_at timestamptz, next_attempt_at timestamptz not null default now(), locked_at timestamptz, claim_token uuid, last_error text, provider_message_id text, sent_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now());",
"CREATE TABLE public.dokumen_pendaftar(id uuid primary key, pendaftar_id uuid not null references public.pendaftar(id) on delete cascade, jenis_dokumen text not null default 'Dokumen', file_path text not null, status_dokumen text not null default 'Pending', created_at timestamptz not null default now(), updated_at timestamptz not null default now());",
"CREATE TABLE public.kdj_registration_payments(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_registration_payment_events(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_registration_events(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_departure_orders(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_departure_installments(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_departure_payment_events(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_financial_documents(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_student_progress(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_student_progress_documents(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_student_progress_events(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_registration_status_notification_outbox(id uuid primary key, pendaftar_id uuid not null);",
"CREATE TABLE public.kdj_departure_h45_exceptions(id uuid primary key, order_id uuid not null references public.kdj_departure_orders(id));"
].join("\n");

await db.exec(schema);
const cronStart = migration.indexOf("DO $cron$");
assert.notEqual(cronStart, -1, "Migration must schedule the daily preview batch.");
await db.exec(migration.slice(0, cronStart));

await db.exec(`
ALTER FUNCTION public.kdj_system_prepare_lead_retention_batch()
  RENAME TO kdj_system_prepare_lead_retention_batch_legacy_v1;
ALTER FUNCTION public.kdj_admin_execute_lead_retention_batch(uuid, uuid, text)
  RENAME TO kdj_admin_execute_lead_retention_batch_legacy_v1;
`);
await db.exec(h45FixMigration);
await db.exec(`
CREATE OR REPLACE FUNCTION public.kdj_system_prepare_lead_retention_batch()
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $fn$ SELECT public.kdj_system_prepare_lead_retention_batch_legacy_v1() $fn$;
CREATE OR REPLACE FUNCTION public.kdj_admin_execute_lead_retention_batch(
  p_actor_admin_id uuid, p_batch_id uuid, p_reason text
)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $fn$ SELECT public.kdj_admin_execute_lead_retention_batch_legacy_v1($1, $2, $3) $fn$;
REVOKE ALL ON FUNCTION public.kdj_system_prepare_lead_retention_batch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_system_prepare_lead_retention_batch() TO service_role;
REVOKE ALL ON FUNCTION public.kdj_admin_execute_lead_retention_batch(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_execute_lead_retention_batch(uuid, uuid, text) TO service_role;
`);

assert.doesNotMatch(h45FixMigration, /kdj_departure_h45_exception_events|hx\.pendaftar_id/);
assert.match(h45FixMigration, /JOIN public\.kdj_departure_orders o ON o\.id = hx\.order_id[\s\S]*?WHERE o\.pendaftar_id = p\.id/);
assert.match(h45FixMigration, /JOIN public\.kdj_departure_orders o ON o\.id = hx\.order_id[\s\S]*?WHERE o\.pendaftar_id = v_p\.id/);
const legacyAcl = await r(`
  SELECT p.proname, p.prosecdef, p.proconfig, p.proacl::text AS proacl,
         has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_execute,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_execute,
         has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_execute
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname IN (
    'kdj_system_prepare_lead_retention_batch_legacy_v1',
    'kdj_admin_execute_lead_retention_batch_legacy_v1'
  )`);
assert.equal(legacyAcl.length, 2);
for (const fn of legacyAcl) {
  assert.equal(fn.prosecdef, true, fn.proname + ' must remain SECURITY DEFINER');
  assert.ok(fn.proconfig.includes('search_path=""'), fn.proname + ' must retain an empty search_path');
  assert.equal((fn.proacl || '').split(',').some((entry) => entry.startsWith('=X/')), false, fn.proname + ' must not grant EXECUTE to PUBLIC');
  assert.equal(fn.anon_execute, false);
  assert.equal(fn.authenticated_execute, false);
  assert.equal(fn.service_role_execute, false);
}
console.log('PASS: both legacy function ACL/security contracts remain locked');

const ids = {
  admin: "40000000-0000-4000-8000-000000000001",
  consultant: "40000000-0000-4000-8000-000000000002",
  safe: "10000000-0000-4000-8000-000000000001",
  safeProfile: "20000000-0000-4000-8000-000000000001",
  noProfile: "10000000-0000-4000-8000-000000000006",
  human: "10000000-0000-4000-8000-000000000002",
  humanProfile: "20000000-0000-4000-8000-000000000002",
  finance: "10000000-0000-4000-8000-000000000003",
  future: "10000000-0000-4000-8000-000000000004",
  hold: "10000000-0000-4000-8000-000000000005",
  holdProfile: "20000000-0000-4000-8000-000000000005",
  optedProfile: "20000000-0000-4000-8000-000000000003",
  newlyRegisteredProfile: "20000000-0000-4000-8000-000000000004",
  pendingNotification: "10000000-0000-4000-8000-000000000007",
  newlyRegisteredPendaftar: "10000000-0000-4000-8000-000000000008",
  h45: "10000000-0000-4000-8000-000000000009",
  h45Order: "30000000-0000-4000-8000-000000000001",
  h45Exception: "31000000-0000-4000-8000-000000000001"
};
const phone = {
  safe: "081234567890",
  noProfile: "081234567891",
  human: "081234567892",
  finance: "081234567893",
  future: "081234567894",
  hold: "081234567895",
  optedProfile: "081234567896",
  pendingNotification: "081234567897",
  newlyRegistered: "081234567898",
  h45: "081234567899"
};
const oldAt = (await value("SELECT (now() - interval '13 months')::text AS value"));

await q("INSERT INTO public.admins(id,role,is_active) VALUES ($1,'Super Admin',true),($2,'Admin Konsultan',true)", [ids.admin, ids.consultant]);
await q(
  "INSERT INTO public.pendaftar(id,no_wa,phone,status_pendaftaran,status_pembayaran,chat_handler,created_at,updated_at) VALUES " +
  "($1,$2,$2,'Leads Baru','Belum Bayar','BOT',$3,$3),($4,$5,$5,'Leads Baru','Belum Bayar','BOT',$3,$3),($6,$7,$7,'Leads Baru','Belum Bayar','BOT',$3,$3),($8,$9,$9,'Leads Baru','Belum Bayar','BOT',$3,$3),($10,$11,$11,'Leads Baru','Belum Bayar','BOT',$3,$3)",
  [ids.safe, phone.safe, oldAt, ids.human, phone.human, ids.finance, phone.finance, ids.future, phone.future, ids.hold, phone.hold]
);
await q("INSERT INTO public.pendaftar(id,no_wa,phone,status_pendaftaran,status_pembayaran,chat_handler,created_at,updated_at) VALUES ($1,$2,$2,'Leads Baru','Belum Bayar','BOT',$3,$3),($4,$5,$5,'Leads Baru','Belum Bayar','BOT',$3,$3)", [ids.noProfile, phone.noProfile, oldAt, ids.pendingNotification, phone.pendingNotification]);
await q("INSERT INTO public.pendaftar(id,no_wa,phone,status_pendaftaran,status_pembayaran,chat_handler,created_at,updated_at) VALUES ($1,$2,$2,'Leads Baru','Belum Bayar','BOT',$3,$3)", [ids.h45, phone.h45, oldAt]);
await q("INSERT INTO public.kdj_departure_orders(id,pendaftar_id) VALUES ($1,$2)", [ids.h45Order, ids.h45]);
await q("INSERT INTO public.kdj_departure_h45_exceptions(id,order_id) VALUES ($1,$2)", [ids.h45Exception, ids.h45Order]);
assert.equal(await value("SELECT EXISTS (SELECT 1 FROM public.kdj_departure_h45_exceptions hx JOIN public.kdj_departure_orders o ON o.id = hx.order_id WHERE o.pendaftar_id = $1) AS value", [ids.h45]), true);
await q(
  "INSERT INTO public.kdj_followup_profiles(profile_id,phone_local,first_inbound_at,last_inbound_at,updated_at,consent_evidence) VALUES " +
  "($1,$2,$6,$6,$6,'{}'::jsonb),($3,$4,$6,$6,$6,'{}'::jsonb),($5,$7,$6,$6,$6,'{}'::jsonb)",
  [ids.safeProfile, phone.safe, ids.humanProfile, phone.human, ids.holdProfile, oldAt, phone.hold]
);
await q(
  "INSERT INTO public.kdj_followup_profiles(profile_id,phone_local,first_inbound_at,last_inbound_at,updated_at,consent_evidence) " +
  "VALUES ($1,$2,$3,$3,$3,'{}'::jsonb),($4,$5,$3,$3,$3,'{}'::jsonb)",
  [ids.optedProfile, phone.optedProfile, oldAt, ids.newlyRegisteredProfile, phone.newlyRegistered]
);
await q(
  "INSERT INTO public.kdj_followup_consent_events(id,phone_local,action,source,text_version,consent_text,evidence,created_at) VALUES " +
  "('50000000-0000-4000-8000-000000000001',$1,'WITHDRAWN','WHATSAPP','fu-v1','Saya berhenti',jsonb_build_object('message','hapus nomor'),$3)," +
  "('50000000-0000-4000-8000-000000000002',$2,'WITHDRAWN','PORTAL','fu-v1','Saya berhenti',jsonb_build_object('message','hapus nomor'),$3)",
  [phone.noProfile, phone.optedProfile, oldAt]
);
await q("INSERT INTO public.kdj_lead_qualifications(id,phone_local,updated_at) VALUES ('a1000000-0000-4000-8000-000000000001',$1,$2)", [phone.safe, oldAt]);
await q(
  "INSERT INTO public.kdj_lead_qualification_events(id,qualification_id,phone_local,actor_type,actor_admin_id,action,category,operational_status,rationale,evidence,created_at) " +
  "VALUES ('a2000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001',$1,'ADMIN',$2,'ADMIN_CONFIRMED','DINGIN','NORMAL','Konteks personal lead',jsonb_build_object('note','detail pribadi'),$3)",
  [phone.safe, ids.consultant, oldAt]
);
await q(
  "INSERT INTO public.kdj_followup_control_events(id,profile_id,phone_local,action,actor_admin_id,reason,created_at) " +
  "VALUES ('60000000-0000-4000-8000-000000000001',$1,$2,'TAKEOVER',$3,'Pelanggan ditangani Admin',$4)",
  [ids.safeProfile, phone.safe, ids.consultant, oldAt]
);
await q("INSERT INTO public.kdj_followup_conversation_state(phone_local,conversation_status,last_activity_at,updated_at) VALUES ($1,'HUMAN',$2,$2)", [phone.human, oldAt]);
await q("INSERT INTO public.kdj_registration_payments(id,pendaftar_id) VALUES ('70000000-0000-4000-8000-000000000001',$1)", [ids.finance]);
await q(
  "INSERT INTO public.jadwal_konsultasi(id,no_wa,nama_leads,metode,jadwal_pilihan,updated_at,status,topik,catatan,notification_error) VALUES " +
  "('80000000-0000-4000-8000-000000000001',$1,'Future','Zoom',now() + interval '3 days',$2,'Terjadwal',NULL,NULL,NULL)," +
  "('80000000-0000-4000-8000-000000000002',$3,'History','Offline',now() - interval '13 months',$2,'Selesai','Konsultasi program','Catatan pribadi','error detail')," +
  "('80000000-0000-4000-8000-000000000003',$4,'Pending notice','Zoom',now() - interval '13 months',$2,'Selesai',NULL,NULL,NULL)",
  [phone.future, oldAt, phone.safe, phone.pendingNotification]
);
await q(
  "INSERT INTO public.booking_notification_outbox(id,booking_id,event_type,recipient_phone,recipient_name,booking_status,jadwal_pilihan,metode,idempotency_key,status,last_error,provider_message_id,sent_at,created_at,updated_at) VALUES " +
  "('81000000-0000-4000-8000-000000000001','80000000-0000-4000-8000-000000000002','BOOKING_CREATED',$1,'History','Selesai',now() - interval '13 months','Offline','booking-safe-1','SENT','old provider detail','provider-msg-safe',now() - interval '13 months',$2,$2)," +
  "('81000000-0000-4000-8000-000000000002','80000000-0000-4000-8000-000000000003','BOOKING_CREATED',$3,'Pending notice','Selesai',now() - interval '13 months','Zoom','booking-pending-1','PENDING',NULL,NULL,NULL,$2,$2)",
  [phone.safe, oldAt, phone.pendingNotification]
);
await q("INSERT INTO public.dokumen_pendaftar(id,pendaftar_id,file_path) VALUES ('90000000-0000-4000-8000-000000000001',$1,'lead-docs/safe.pdf')", [ids.safe]);
await q(
  "INSERT INTO public.kdj_lead_retention_legal_holds(subject_type,subject_key,is_active,reason,created_by_admin_id) VALUES ('PENDAFTAR',md5($1),true,'Sengketa aktif',$2)",
  [ids.hold, ids.admin]
);

let batchId = await value("SELECT public.kdj_system_prepare_lead_retention_batch() AS value");
const batch = (await r("SELECT status,total_items,eligible_items,blocked_items FROM public.kdj_lead_retention_batches WHERE id=$1", [batchId]))[0];
assert.equal(batch.status, "PREVIEW");
assert.equal(Number(batch.total_items), 10);
assert.equal(Number(batch.eligible_items), 4);
assert.equal(Number(batch.blocked_items), 6);
const h45Item = (await r("SELECT status, block_reason FROM public.kdj_lead_retention_batch_items WHERE batch_id=$1 AND pendaftar_id=$2", [batchId, ids.h45]))[0];
assert.ok(h45Item, "H-45-linked pendaftar must be included in the aged preview audit");
assert.equal(h45Item.status, "BLOCKED");
assert.equal(h45Item.block_reason, "REGISTRATION_OR_FINANCIAL_ARTIFACT");
console.log("PASS: preview executes without legacy H-45 references and blocks an order-linked H-45 applicant");

const previousPreviewId = batchId;
batchId = await value("SELECT public.kdj_system_prepare_lead_retention_batch() AS value");
assert.notEqual(batchId, previousPreviewId, "A scheduled run must refresh an unapproved preview.");
assert.equal(await value("SELECT status AS value FROM public.kdj_lead_retention_batches WHERE id=$1", [previousPreviewId]), "EXPIRED");

let items = await r("SELECT id,pendaftar_id,profile_id,status,block_reason FROM public.kdj_lead_retention_batch_items WHERE batch_id=$1", [batchId]);
const safeItem = items.find((item) => item.pendaftar_id === ids.safe);
assert.ok(safeItem, "Safe candidate must appear in the preview.");

await q("SELECT public.kdj_admin_set_lead_retention_hold($1,$2,true,'Temporary legal hold review')", [ids.admin, safeItem.id]);
await q("SELECT public.kdj_admin_set_lead_retention_hold($1,$2,true,'Update legal hold review')", [ids.admin, safeItem.id]);
assert.equal(await value("SELECT count(*)::text AS value FROM public.kdj_lead_retention_legal_holds WHERE subject_type='PENDAFTAR' AND subject_key=md5($1) AND is_active IS TRUE", [ids.safe]), "1");
await q("SELECT public.kdj_admin_set_lead_retention_hold($1,$2,false,'Legal hold released after review')", [ids.admin, safeItem.id]);
assert.equal(await value("SELECT count(*)::text AS value FROM public.kdj_lead_retention_legal_holds WHERE subject_type='PENDAFTAR' AND subject_key=md5($1) AND is_active IS FALSE", [ids.safe]), "1");

batchId = await value("SELECT public.kdj_admin_refresh_lead_retention_batch($1,'Refresh after legal hold release') AS value", [ids.admin]);
items = await r("SELECT id,pendaftar_id,profile_id,status,block_reason FROM public.kdj_lead_retention_batch_items WHERE batch_id=$1", [batchId]);
const refreshedBatch = (await r("SELECT total_items,eligible_items,blocked_items FROM public.kdj_lead_retention_batches WHERE id=$1", [batchId]))[0];
assert.equal(Number(refreshedBatch.total_items), 10);
assert.equal(Number(refreshedBatch.eligible_items), 4);
assert.equal(Number(refreshedBatch.blocked_items), 6);
const newlyRegisteredItem = items.find((item) => item.profile_id === ids.newlyRegisteredProfile);
assert.ok(newlyRegisteredItem, "New profile-only candidate must be in the refreshed preview.");
await q(
  "INSERT INTO public.pendaftar(id,no_wa,phone,status_pendaftaran,status_pembayaran,chat_handler,created_at,updated_at) " +
  "VALUES ($1,$2,$2,'Leads Baru','Belum Bayar','BOT',now(),now())",
  [ids.newlyRegisteredPendaftar, phone.newlyRegistered]
);
const byApplicant = new Map(items.map((item) => [item.pendaftar_id, item]));
assert.equal(byApplicant.get(ids.human).block_reason, "HUMAN_HANDOVER");
assert.equal(byApplicant.get(ids.finance).block_reason, "REGISTRATION_OR_FINANCIAL_ARTIFACT");
assert.equal(byApplicant.get(ids.future).block_reason, "ACTIVE_OR_FUTURE_SCHEDULE");
assert.equal(byApplicant.get(ids.hold).block_reason, "LEGAL_HOLD");
assert.equal(byApplicant.get(ids.pendingNotification).block_reason, "BOOKING_NOTIFICATION_UNRESOLVED");
assert.equal(byApplicant.get(ids.safe).status, "ELIGIBLE");
assert.equal(byApplicant.get(ids.noProfile).status, "ELIGIBLE");

await expectError(
  q("SELECT public.kdj_admin_approve_lead_retention_batch($1,$2,'Tidak berwenang')", [ids.consultant, batchId]),
  "42501",
  "LEAD_RETENTION_FORBIDDEN"
);
await q("SELECT public.kdj_admin_approve_lead_retention_batch($1,$2,'Review retensi sesuai jadwal')", [ids.admin, batchId]);
const execution = (await r("SELECT public.kdj_admin_execute_lead_retention_batch($1,$2,'Penghapusan lead melewati retensi') AS value", [ids.admin, batchId]))[0].value;

assert.equal(execution.status, "EXECUTED");
assert.equal(Number(execution.deleted), 3);
assert.equal(Number(execution.blocked), 1);
assert.equal(Number(execution.storage_cleanup_pending), 1);

assert.equal(await value("SELECT count(*)::text AS value FROM public.pendaftar WHERE id=$1", [ids.safe]), "0");
assert.equal(await value("SELECT count(*)::text AS value FROM public.dokumen_pendaftar WHERE pendaftar_id=$1", [ids.safe]), "0");
assert.equal(await value("SELECT count(*)::text AS value FROM public.kdj_followup_profiles WHERE profile_id=$1", [ids.safeProfile]), "0");
assert.equal(await value("SELECT count(*)::text AS value FROM public.kdj_followup_control_events WHERE profile_id IS NULL AND phone_local LIKE 'REDACTED:%' AND is_redacted IS TRUE"), "1");
assert.equal(await value("SELECT count(*)::text AS value FROM public.kdj_lead_qualifications WHERE phone_local=$1", [phone.safe]), "0");
const qualificationAudit = (await r("SELECT qualification_id,phone_local,actor_type,actor_admin_id,action,category,operational_status,rationale,evidence,is_redacted FROM public.kdj_lead_qualification_events WHERE id='a2000000-0000-4000-8000-000000000001'"))[0];
assert.equal(qualificationAudit.qualification_id, null);
assert.ok(qualificationAudit.phone_local.startsWith("REDACTED:"));
assert.equal(qualificationAudit.actor_type, "ADMIN");
assert.equal(qualificationAudit.actor_admin_id, ids.consultant);
assert.equal(qualificationAudit.action, "ADMIN_CONFIRMED");
assert.equal(qualificationAudit.category, "DINGIN");
assert.equal(qualificationAudit.operational_status, "NORMAL");
assert.equal(qualificationAudit.rationale, "[REDACTED AFTER 12-MONTH LEAD RETENTION]");
assert.equal(qualificationAudit.evidence.retention_redacted, true);
assert.equal(qualificationAudit.is_redacted, true);
assert.equal(await value("SELECT count(*)::text AS value FROM public.kdj_lead_retention_storage_queue WHERE batch_id=$1 AND status='PENDING' AND object_path='lead-docs/safe.pdf'", [batchId]), "1");
const retainedSchedule = (await r("SELECT no_wa,nama_leads,metode,status,topik,catatan,notification_error FROM public.jadwal_konsultasi WHERE id='80000000-0000-4000-8000-000000000002'"))[0];
assert.ok(retainedSchedule.no_wa.startsWith("REDACTED:"));
assert.equal(retainedSchedule.nama_leads, "Lead dihapus sesuai retensi");
assert.equal(retainedSchedule.metode, "Offline");
assert.equal(retainedSchedule.status, "Selesai");
assert.equal(retainedSchedule.topik, null);
assert.equal(retainedSchedule.catatan, null);
assert.equal(retainedSchedule.notification_error, "Notification error detail redacted under lead retention workflow");
const retainedOutbox = (await r("SELECT recipient_phone,recipient_name,event_type,status,idempotency_key,last_error,provider_message_id,sent_at FROM public.booking_notification_outbox WHERE id='81000000-0000-4000-8000-000000000001'"))[0];
assert.ok(retainedOutbox.recipient_phone.startsWith("REDACTED:"));
assert.equal(retainedOutbox.recipient_name, "Lead dihapus sesuai retensi");
assert.equal(retainedOutbox.event_type, "BOOKING_CREATED");
assert.equal(retainedOutbox.status, "SENT");
assert.equal(retainedOutbox.idempotency_key, "booking-safe-1");
assert.equal(retainedOutbox.last_error, "Provider error detail redacted under lead retention workflow");
assert.equal(retainedOutbox.provider_message_id, "provider-msg-safe");
assert.ok(retainedOutbox.sent_at);

const redacted = await r("SELECT phone_local,action,source,text_version,consent_text,evidence,is_redacted FROM public.kdj_followup_consent_events WHERE phone_local LIKE 'REDACTED:%'");
assert.equal(redacted.length, 2);
assert.ok(redacted.every((event) => event.is_redacted === true));
assert.ok(redacted.every((event) => event.action === "WITHDRAWN"));
assert.ok(redacted.every((event) => event.consent_text.includes("REDACTED")));
assert.ok(redacted.every((event) => event.evidence.retention_redacted === true));
assert.equal(await value("SELECT count(*)::text AS value FROM public.kdj_lead_retention_suppressions WHERE phone_local IN ($1,$2)", [phone.noProfile, phone.optedProfile]), "2");

const preserved = (await r("SELECT opted_out_at,consent_granted,sequence_status,stop_reason FROM public.kdj_followup_profiles WHERE profile_id=$1", [ids.optedProfile]))[0];
assert.ok(preserved.opted_out_at);
assert.equal(preserved.consent_granted, false);
assert.equal(preserved.sequence_status, "STOPPED");
assert.equal(preserved.stop_reason, "RETENTION_SUPPRESSION_ONLY");

await q(
  "INSERT INTO public.kdj_followup_profiles(profile_id,phone_local,consent_granted,sequence_status,consent_evidence) " +
  "VALUES ('a0000000-0000-4000-8000-000000000001',$1,true,'READY','{\"new\":true}'::jsonb)",
  [phone.noProfile]
);
await q(
  "UPDATE public.kdj_followup_profiles SET consent_granted=true,consent_source='PORTAL',consent_text_version='new-consent',consented_at=now(),first_inbound_at=now(),last_inbound_message_id='new-message',sequence_status='READY',consent_prompt_message_id='new-prompt' WHERE phone_local=$1",
  [phone.noProfile]
);
const recreated = (await r("SELECT consent_granted,consent_source,consent_text_version,consented_at,opted_out_at,first_inbound_at,last_inbound_message_id,sequence_status,stop_reason,consent_prompt_message_id,consent_evidence FROM public.kdj_followup_profiles WHERE phone_local=$1", [phone.noProfile]))[0];
assert.equal(recreated.consent_granted, false);
assert.equal(recreated.consent_source, null);
assert.equal(recreated.consent_text_version, null);
assert.equal(recreated.consented_at, null);
assert.ok(recreated.opted_out_at);
assert.equal(recreated.first_inbound_at, null);
assert.equal(recreated.last_inbound_message_id, null);
assert.equal(recreated.sequence_status, "STOPPED");
assert.equal(recreated.stop_reason, "RETENTION_SUPPRESSION_ONLY");
assert.equal(recreated.consent_prompt_message_id, null);
assert.equal(recreated.consent_evidence.retained_for, "suppression_only");

assert.equal(await value("SELECT count(*)::text AS value FROM public.pendaftar WHERE id IN ($1,$2,$3,$4,$5,$6)", [ids.human, ids.finance, ids.future, ids.hold, ids.pendingNotification, ids.newlyRegisteredPendaftar]), "6");
assert.equal(await value("SELECT status AS value FROM public.kdj_lead_retention_batch_items WHERE id=$1", [newlyRegisteredItem.id]), "BLOCKED");
assert.equal(await value("SELECT block_reason AS value FROM public.kdj_lead_retention_batch_items WHERE id=$1", [newlyRegisteredItem.id]), "REGISTRATION_CREATED_AFTER_PREVIEW");
assert.equal(await value("SELECT count(*)::text AS value FROM public.kdj_lead_retention_deletion_log WHERE batch_id=$1", [batchId]), "3");
assert.ok((await r("SELECT deleted_tables FROM public.kdj_lead_retention_deletion_log WHERE batch_id=$1", [batchId]))[0].deleted_tables.includes("kdj_lead_qualification_events:redacted"));
await expectError(
  q("SELECT public.kdj_admin_execute_lead_retention_batch($1,$2,'Eksekusi ditolak')", [ids.consultant, batchId]),
  "42501",
  "LEAD_RETENTION_FORBIDDEN"
);
assert.equal(await value("SELECT has_function_privilege('authenticated','public.kdj_admin_execute_lead_retention_batch(uuid,uuid,text)','EXECUTE') AS value"), false);
assert.equal(await value("SELECT relrowsecurity AS value FROM pg_class WHERE oid='public.kdj_lead_retention_batches'::regclass"), true);
assert.equal(await value("SELECT relrowsecurity AS value FROM pg_class WHERE oid='public.kdj_lead_retention_suppressions'::regclass"), true);

const storageQueueId = await value(
  "SELECT id::text AS value FROM public.kdj_lead_retention_storage_queue WHERE batch_id=$1 AND status='PENDING' LIMIT 1",
  [batchId]
);
assert.ok(storageQueueId);
await q(
  "SELECT public.kdj_admin_record_lead_retention_storage_result($1,ARRAY[$2]::uuid[],true,NULL)",
  [ids.admin, storageQueueId]
);
assert.equal(await value("SELECT status AS value FROM public.kdj_lead_retention_storage_queue WHERE id=$1", [storageQueueId]), "DONE");
assert.equal(await value("SELECT object_path AS value FROM public.kdj_lead_retention_storage_queue WHERE id=$1", [storageQueueId]), null);
assert.equal(await value("SELECT count(*)::text AS value FROM public.kdj_lead_retention_events WHERE batch_id=$1 AND action='STORAGE_DONE'", [batchId]), "1");

console.log("PASS: lead 12-month retention preview; Super Admin approval/execution; HUMAN/finance/future schedule/pending booking notice/legal-hold blockers; control/consent/qualification audit redaction; opt-out preservation and re-created profile guard; historical schedule/outbox anonymization; Storage queue; deletion log; RLS and RPC ACL.");
await db.close();