import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = (name) => fs.readFileSync(path.join(root, 'supabase', 'migrations', name), 'utf8').replace(/\r\n/g, '\n');
const emailMigration = migration('20261229100000_kdj_admin_update_pendaftar_email_v1.sql');
const fkMigration = migration('20261229110000_kdj_lead_retention_fk_and_early_delete_v1.sql');
const db = new PGlite();
const query = (sql, params = []) => db.query(sql, params);
const rows = async (sql, params = []) => (await query(sql, params)).rows;
const value = async (sql, params = []) => (await rows(sql, params))[0]?.value;
const expectError = async (promise, code, marker) => assert.rejects(
  promise,
  (error) => error.code === code && (!marker || String(error.message).includes(marker))
);
const id = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const admin = '40000000-0000-4000-8000-000000000001';
const verifier = '40000000-0000-4000-8000-000000000002';

const schema = [
  'CREATE ROLE anon;',
  'CREATE ROLE authenticated;',
  'CREATE ROLE service_role;',
  'CREATE TABLE public.admins(id uuid PRIMARY KEY, role text NOT NULL, is_active boolean NOT NULL DEFAULT true, disabled_at timestamptz);',
  "CREATE TABLE public.pendaftar(id uuid PRIMARY KEY, no_wa text, phone text, email text, status_pendaftaran text NOT NULL DEFAULT 'Leads Baru', status_pembayaran text NOT NULL DEFAULT 'Belum Bayar', bukti_bayar_url text, chat_handler text NOT NULL DEFAULT 'BOT', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), CONSTRAINT pendaftar_email_normalized_check CHECK (email IS NULL OR (email=lower(btrim(email)) AND length(email) BETWEEN 3 AND 254 AND email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')));",
  "CREATE UNIQUE INDEX pendaftar_email_lower_unique_idx ON public.pendaftar(lower(btrim(email))) WHERE email IS NOT NULL AND btrim(email)<>'';",
  'CREATE TABLE public.kdj_email_otp_auth(id uuid PRIMARY KEY, email text NOT NULL, email_hash text NOT NULL, otp_hash text NOT NULL, purpose text NOT NULL DEFAULT \'login\', expires_at timestamptz NOT NULL DEFAULT now()+interval \'5 minutes\', is_used boolean NOT NULL DEFAULT false, used_at timestamptz, invalidated_at timestamptz, attempts integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());',
  'CREATE TABLE public.dokumen_pendaftar(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE CASCADE, file_path text);',
  'CREATE TABLE public.kdj_business_event_notification_outbox(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_conversation_messages(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_departure_installments(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_departure_orders(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_departure_payment_events(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_financial_documents(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_financial_document_outbox(id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES public.kdj_financial_documents(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_handover_sessions(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_pendaftar_archive_events(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_registration_events(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_registration_payment_events(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_registration_payments(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_registration_status_notification_outbox(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE CASCADE);',
  'CREATE TABLE public.kdj_student_progress(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_student_progress_document_events(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_student_progress_documents(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.kdj_student_progress_events(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  'CREATE TABLE public.refund_requests(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT);',
  "CREATE TABLE public.kdj_lead_retention_batches(id uuid PRIMARY KEY, status text NOT NULL, cutoff_at timestamptz NOT NULL DEFAULT now()-interval '12 months', total_items integer NOT NULL DEFAULT 0, eligible_items integer NOT NULL DEFAULT 0, blocked_items integer NOT NULL DEFAULT 0, preview_summary jsonb NOT NULL DEFAULT '{}'::jsonb, approved_at timestamptz, execution_summary jsonb NOT NULL DEFAULT '{}'::jsonb, executed_by_admin_id uuid, executed_at timestamptz, execution_reason text, updated_at timestamptz NOT NULL DEFAULT now());",
  'CREATE TABLE public.kdj_lead_retention_batch_items(id uuid PRIMARY KEY, batch_id uuid NOT NULL REFERENCES public.kdj_lead_retention_batches(id) ON DELETE CASCADE, entity_type text NOT NULL, pendaftar_id uuid, profile_id uuid, last_activity_at timestamptz NOT NULL DEFAULT now(), status text NOT NULL, block_reason text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());',
  'CREATE TABLE public.kdj_lead_retention_legal_holds(id uuid PRIMARY KEY, subject_type text NOT NULL, subject_key text NOT NULL, is_active boolean NOT NULL DEFAULT true, reason text NOT NULL, created_by_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT, created_at timestamptz NOT NULL DEFAULT now());',
  "CREATE TABLE public.kdj_lead_retention_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), batch_id uuid, batch_item_id uuid, actor_admin_id uuid, action text NOT NULL, reason text, details jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now());",
  "CREATE FUNCTION public.kdj_system_prepare_lead_retention_batch() RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$ SELECT '90000000-0000-4000-8000-000000000001'::uuid $fn$;",
  "CREATE FUNCTION public.kdj_admin_execute_lead_retention_batch(p_actor_admin_id uuid,p_batch_id uuid,p_reason text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $fn$ SELECT jsonb_build_object('batch_id',p_batch_id,'status','EXECUTED','deleted',0,'blocked',0,'stale',0,'suppression_profiles_retained',0,'storage_cleanup_pending',0) $fn$;"
].join('\n');

await db.exec(schema);
await db.exec(emailMigration);
await db.exec(fkMigration);
await query(
  "INSERT INTO public.admins(id,role,is_active,disabled_at) VALUES ($1,'Super Admin',true,NULL),($2,'Admin Verifikator',true,NULL)",
  [admin, verifier]
);

await query(
  "INSERT INTO public.pendaftar(id,no_wa,status_pendaftaran,created_at,updated_at) VALUES ($1,'081234567890','Leads Baru',now()-interval '10 days',now()-interval '10 days')",
  [id(1)]
);
const eligiblePreview = (await rows(
  'SELECT public.kdj_admin_preview_empty_lead_early($1,$2) AS result',
  [id(1), admin]
))[0].result;
assert.equal(eligiblePreview.status, 'ELIGIBLE');
assert.deepEqual(eligiblePreview.blockers, []);

const deleted = (await rows(
  'SELECT public.kdj_admin_delete_empty_lead_early($1,$2,$3,$4) AS result',
  [id(1), admin, 'Penghapusan lead uji coba yang dipastikan kosong', 'HAPUS DATA']
))[0].result;
assert.equal(deleted.status, 'DELETED');
assert.equal(deleted.retention_tier, 'EARLY_MANUAL_EMPTY');
assert.equal(await value('SELECT count(*)::text AS value FROM public.pendaftar WHERE id=$1', [id(1)]), '0');
assert.equal(await value('SELECT count(*)::text AS value FROM public.kdj_lead_retention_early_manual_delete_log WHERE pendaftar_id=$1', [id(1)]), '1');

await query(
  "INSERT INTO public.pendaftar(id,no_wa,status_pendaftaran,created_at,updated_at) VALUES ($1,'081234567891','Leads Baru',now()-interval '5 days',now()-interval '5 days')",
  [id(2)]
);
await query(
  "INSERT INTO public.kdj_lead_retention_legal_holds(id,subject_type,subject_key,is_active,reason,created_by_admin_id) VALUES ('50000000-0000-4000-8000-000000000001','PENDAFTAR',md5($1),true,'Legal hold aktif',$2)",
  [id(2), admin]
);
const held = (await rows(
  'SELECT public.kdj_admin_delete_empty_lead_early($1,$2,$3,$4) AS result',
  [id(2), admin, 'Data ini sedang dalam peninjauan hukum', 'HAPUS DATA']
))[0].result;
assert.equal(held.status, 'BLOCKED');
assert.ok(held.blockers.includes('LEGAL_HOLD'));
assert.equal(await value('SELECT count(*)::text AS value FROM public.pendaftar WHERE id=$1', [id(2)]), '1');

const relationCases = [
  ['dokumen_pendaftar','FK_DOKUMEN_PENDAFTAR'],
  ['kdj_business_event_notification_outbox','FK_KDJ_BUSINESS_EVENT_NOTIFICATION_OUTBOX'],
  ['kdj_conversation_messages','FK_KDJ_CONVERSATION_MESSAGES'],
  ['kdj_departure_installments','FK_KDJ_DEPARTURE_INSTALLMENTS'],
  ['kdj_departure_orders','FK_KDJ_DEPARTURE_ORDERS'],
  ['kdj_departure_payment_events','FK_KDJ_DEPARTURE_PAYMENT_EVENTS'],
  ['kdj_financial_documents','FK_KDJ_FINANCIAL_DOCUMENTS'],
  ['kdj_handover_sessions','FK_KDJ_HANDOVER_SESSIONS'],
  ['kdj_pendaftar_archive_events','FK_KDJ_PENDAFTAR_ARCHIVE_EVENTS'],
  ['kdj_registration_events','FK_KDJ_REGISTRATION_EVENTS'],
  ['kdj_registration_payment_events','FK_KDJ_REGISTRATION_PAYMENT_EVENTS'],
  ['kdj_registration_payments','FK_KDJ_REGISTRATION_PAYMENTS'],
  ['kdj_registration_status_notification_outbox','FK_KDJ_REGISTRATION_STATUS_NOTIFICATION_OUTBOX'],
  ['kdj_student_progress','FK_KDJ_STUDENT_PROGRESS'],
  ['kdj_student_progress_document_events','FK_KDJ_STUDENT_PROGRESS_DOCUMENT_EVENTS'],
  ['kdj_student_progress_documents','FK_KDJ_STUDENT_PROGRESS_DOCUMENTS'],
  ['kdj_student_progress_events','FK_KDJ_STUDENT_PROGRESS_EVENTS'],
  ['refund_requests','FK_REFUND_REQUESTS']
];

let nextApplicant = 10;
let nextChild = 1000;
for (const [table, blocker] of relationCases) {
  const applicantId = id(nextApplicant++);
  await query(
    "INSERT INTO public.pendaftar(id,no_wa,status_pendaftaran,created_at,updated_at) VALUES ($1,'081234567892','Leads Baru',now()-interval '7 days',now()-interval '7 days')",
    [applicantId]
  );
  await query(
    'INSERT INTO public.' + table + '(id,pendaftar_id) VALUES ($1,$2)',
    [id(nextChild++), applicantId]
  );
  const precheck = (await rows(
    'SELECT public.kdj_admin_preview_empty_lead_early($1,$2) AS result',
    [applicantId, admin]
  ))[0].result;
  assert.equal(precheck.status, 'BLOCKED', table + ' must block preview.');
  assert.ok(precheck.blockers.includes(blocker), table + ' must include ' + blocker + '.');
  const blocked = (await rows(
    'SELECT public.kdj_admin_delete_empty_lead_early($1,$2,$3,$4) AS result',
    [applicantId, admin, 'Relasi terkait mengharuskan data masuk arsip', 'HAPUS DATA']
  ))[0].result;
  assert.equal(blocked.status, 'BLOCKED', table + ' must block deletion.');
  assert.ok(blocked.blockers.includes(blocker), table + ' deletion must report ' + blocker + '.');
  assert.equal(await value('SELECT count(*)::text AS value FROM public.pendaftar WHERE id=$1', [applicantId]), '1');
}

const outboxOwner = id(90);
await query(
  "INSERT INTO public.pendaftar(id,no_wa,status_pendaftaran,created_at,updated_at) VALUES ($1,'081234567893','Leads Baru',now()-interval '8 days',now()-interval '8 days')",
  [outboxOwner]
);
const documentId = id(91);
await query('INSERT INTO public.kdj_financial_documents(id,pendaftar_id) VALUES ($1,$2)', [documentId, outboxOwner]);
await query('INSERT INTO public.kdj_financial_document_outbox(id,document_id) VALUES ($1,$2)', [id(92), documentId]);
const outboxBlockers = (await rows(
  'SELECT public.kdj_lead_retention_pendaftar_fk_blockers($1) AS result',
  [outboxOwner]
))[0].result;
assert.ok(outboxBlockers.includes('FK_KDJ_FINANCIAL_DOCUMENTS'));
assert.ok(outboxBlockers.includes('FK_KDJ_FINANCIAL_DOCUMENT_OUTBOX'));

const emailOwner = id(93);
await query(
  "INSERT INTO public.pendaftar(id,no_wa,status_pendaftaran,created_at,updated_at) VALUES ($1,'081234567894','Leads Baru',now()-interval '9 days',now()-interval '9 days')",
  [emailOwner]
);
await query(
  "INSERT INTO public.kdj_pendaftar_email_change_events(pendaftar_id,changed_by_admin_id,new_email_hash,had_previous_email,reason) VALUES ($1,$2,repeat('a',64),false,'Audit penautan email lama')",
  [emailOwner, admin]
);
const emailBlockers = (await rows(
  'SELECT public.kdj_lead_retention_pendaftar_fk_blockers($1) AS result',
  [emailOwner]
))[0].result;
assert.ok(emailBlockers.includes('FK_KDJ_PENDAFTAR_EMAIL_CHANGE_EVENTS'));

await expectError(
  query('SELECT public.kdj_admin_delete_empty_lead_early($1,$2,$3,$4)', [id(10), verifier, 'Percobaan non-super-admin untuk lead kosong', 'HAPUS DATA']),
  '42501',
  'EARLY_MANUAL_DELETE_SUPER_ADMIN_REQUIRED'
);
await expectError(
  query('SELECT public.kdj_admin_delete_empty_lead_early($1,$2,$3,$4)', [id(10), admin, 'Alasan cukup panjang tetapi frasa salah', 'HAPUS']),
  '22023',
  'INVALID_EARLY_MANUAL_DELETE_REQUEST'
);
await expectError(
  query('SELECT public.kdj_admin_delete_empty_lead_early($1,$2,$3,$4)', [id(10), admin, 'x', 'HAPUS DATA']),
  '22023',
  'INVALID_EARLY_MANUAL_DELETE_REQUEST'
);
const oldLead = id(94);
await query(
  "INSERT INTO public.pendaftar(id,no_wa,status_pendaftaran,created_at,updated_at) VALUES ($1,'081234567895','Leads Baru',now()-interval '13 months',now()-interval '13 months')",
  [oldLead]
);
await expectError(
  query('SELECT public.kdj_admin_delete_empty_lead_early($1,$2,$3,$4)', [oldLead, admin, 'Lead berusia lebih dari dua belas bulan', 'HAPUS DATA']),
  '22023',
  'EARLY_MANUAL_DELETE_REQUIRES_UNDER_12_MONTHS'
);

const previewBatch = '90000000-0000-4000-8000-000000000001';
const previewItem = '90000000-0000-4000-8000-000000000002';
const previewLead = id(95);
await query(
  "INSERT INTO public.pendaftar(id,no_wa,status_pendaftaran,created_at,updated_at) VALUES ($1,'081234567896','Leads Baru',now()-interval '13 months',now()-interval '13 months')",
  [previewLead]
);
await query('INSERT INTO public.kdj_registration_events(id,pendaftar_id) VALUES ($1,$2)', [id(96), previewLead]);
await query("INSERT INTO public.kdj_lead_retention_batches(id,status) VALUES ($1,'PREVIEW')", [previewBatch]);
await query(
  "INSERT INTO public.kdj_lead_retention_batch_items(id,batch_id,entity_type,pendaftar_id,status) VALUES ($1,$2,'PENDAFTAR',$3,'ELIGIBLE')",
  [previewItem, previewBatch, previewLead]
);
const refreshed = await value('SELECT public.kdj_system_prepare_lead_retention_batch() AS value');
assert.equal(refreshed, previewBatch);
assert.equal(await value('SELECT status AS value FROM public.kdj_lead_retention_batch_items WHERE id=$1', [previewItem]), 'BLOCKED');
assert.match(await value('SELECT block_reason AS value FROM public.kdj_lead_retention_batch_items WHERE id=$1', [previewItem]), /FK_KDJ_REGISTRATION_EVENTS/);

const execBatch = '90000000-0000-4000-8000-000000000003';
const execItem = '90000000-0000-4000-8000-000000000004';
const execLead = id(97);
await query(
  "INSERT INTO public.pendaftar(id,no_wa,status_pendaftaran,created_at,updated_at) VALUES ($1,'081234567897','Leads Baru',now()-interval '13 months',now()-interval '13 months')",
  [execLead]
);
await query('INSERT INTO public.kdj_registration_events(id,pendaftar_id) VALUES ($1,$2)', [id(98), execLead]);
await query("INSERT INTO public.kdj_lead_retention_batches(id,status,approved_at) VALUES ($1,'APPROVED',now())", [execBatch]);
await query(
  "INSERT INTO public.kdj_lead_retention_batch_items(id,batch_id,entity_type,pendaftar_id,status) VALUES ($1,$2,'PENDAFTAR',$3,'ELIGIBLE')",
  [execItem, execBatch, execLead]
);
const execResult = (await rows(
  'SELECT public.kdj_admin_execute_lead_retention_batch($1,$2,$3) AS result',
  [admin, execBatch, 'Pelaksanaan retensi dengan pemeriksaan relasi lengkap']
))[0].result;
assert.equal(Number(execResult.fk_blocked), 1);
assert.equal(Number(execResult.blocked), 1);
assert.equal(await value('SELECT status AS value FROM public.kdj_lead_retention_batch_items WHERE id=$1', [execItem]), 'BLOCKED');
assert.equal(await value('SELECT count(*)::text AS value FROM public.pendaftar WHERE id=$1', [execLead]), '1');

await expectError(
  query('UPDATE public.kdj_lead_retention_early_manual_delete_log SET reason=reason WHERE pendaftar_id=$1', [id(1)]),
  '55000',
  'EARLY_MANUAL_DELETE_AUDIT_APPEND_ONLY'
);
await expectError(
  query('DELETE FROM public.kdj_lead_retention_early_manual_delete_log WHERE pendaftar_id=$1', [id(1)]),
  '55000',
  'EARLY_MANUAL_DELETE_AUDIT_APPEND_ONLY'
);

const security = (await rows(
  "SELECT c.relrowsecurity AS rls_enabled, (SELECT count(*)::integer FROM pg_catalog.pg_policies p WHERE p.schemaname='public' AND p.tablename='kdj_lead_retention_early_manual_delete_log') AS policy_count, pg_catalog.has_table_privilege('anon','public.kdj_lead_retention_early_manual_delete_log','SELECT') AS anon_select, pg_catalog.has_table_privilege('authenticated','public.kdj_lead_retention_early_manual_delete_log','SELECT') AS authenticated_select, pg_catalog.has_table_privilege('service_role','public.kdj_lead_retention_early_manual_delete_log','SELECT') AS service_select, pg_catalog.has_function_privilege('anon','public.kdj_admin_delete_empty_lead_early(uuid,uuid,text,text)','EXECUTE') AS anon_execute, pg_catalog.has_function_privilege('authenticated','public.kdj_admin_delete_empty_lead_early(uuid,uuid,text,text)','EXECUTE') AS authenticated_execute, pg_catalog.has_function_privilege('service_role','public.kdj_admin_delete_empty_lead_early(uuid,uuid,text,text)','EXECUTE') AS service_execute FROM pg_catalog.pg_class c WHERE c.oid='public.kdj_lead_retention_early_manual_delete_log'::regclass"
))[0];
assert.equal(security.rls_enabled, true);
assert.equal(Number(security.policy_count), 0);
assert.equal(security.anon_select, false);
assert.equal(security.authenticated_select, false);
assert.equal(security.service_select, false);
assert.equal(security.anon_execute, false);
assert.equal(security.authenticated_execute, false);
assert.equal(security.service_execute, true);

console.log('[PASS] Early empty-lead deletion, age/status/phrase/RBAC/legal-hold gates, and append-only audit.');
console.log('[PASS] All 18 inbound FKs, the indirect financial outbox relation, and the email-change audit block deletion.');
console.log('[PASS] PR #18 preview and execute wrappers label all FK-related applicants BLOCKED without raw FK exceptions.');
console.log('[PASS] Early-delete audit RLS/ACL and immutable trigger are enforced.');

await db.close();
