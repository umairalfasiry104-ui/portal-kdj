import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261229120000_kdj_lead_retention_rpc_only_acl_v1.sql'), 'utf8');
const db = new PGlite();
const q = (sql, params = []) => db.query(sql, params);
const rows = async (sql, params = []) => (await q(sql, params)).rows;
const expectDenied = async (promise, code = '42501') => assert.rejects(promise, (error) => error.code === code);

await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; " +
"CREATE TABLE public.admins(id uuid PRIMARY KEY, role text NOT NULL, is_active boolean NOT NULL DEFAULT true); " +
"CREATE TABLE public.pendaftar(id uuid PRIMARY KEY, no_wa text, phone text); " +
"CREATE TABLE public.kdj_followup_profiles(profile_id uuid PRIMARY KEY, phone_local text, opted_out_at timestamptz); " +
"CREATE TABLE public.kdj_lead_retention_batches(id uuid PRIMARY KEY, status text, retention_months integer, cutoff_at timestamptz, total_items integer, eligible_items integer, blocked_items integer, preview_summary jsonb, created_by_type text, created_at timestamptz, approved_at timestamptz, approval_reason text, executed_at timestamptz, execution_reason text, execution_summary jsonb); " +
"CREATE TABLE public.kdj_lead_retention_batch_items(id uuid PRIMARY KEY, batch_id uuid, entity_type text, pendaftar_id uuid, profile_id uuid, last_activity_at timestamptz, status text, block_reason text); " +
"CREATE TABLE public.kdj_lead_retention_legal_holds(id uuid PRIMARY KEY); " +
"CREATE TABLE public.kdj_lead_retention_suppressions(phone_local text PRIMARY KEY, opted_out_at timestamptz, source text); " +
"CREATE TABLE public.kdj_lead_retention_storage_queue(id uuid PRIMARY KEY, batch_id uuid, bucket_id text, object_path text, status text, created_at timestamptz); " +
"CREATE TABLE public.kdj_lead_retention_deletion_log(id uuid PRIMARY KEY, batch_id uuid, source_entity_type text, source_ref_hash text, retained_as_suppression boolean, deleted_tables text[], storage_objects_queued integer, deleted_at timestamptz); " +
"CREATE TABLE public.kdj_lead_retention_events(id uuid PRIMARY KEY); " +
"GRANT ALL PRIVILEGES ON TABLE public.kdj_lead_retention_batches, public.kdj_lead_retention_batch_items, public.kdj_lead_retention_legal_holds, public.kdj_lead_retention_suppressions, public.kdj_lead_retention_storage_queue, public.kdj_lead_retention_deletion_log, public.kdj_lead_retention_events TO service_role;");

const actor = '10000000-0000-4000-8000-000000000001';
const consultant = '10000000-0000-4000-8000-000000000002';
const batch = '20000000-0000-4000-8000-000000000001';
const item = '30000000-0000-4000-8000-000000000001';
const applicant = '40000000-0000-4000-8000-000000000001';
const profile = '50000000-0000-4000-8000-000000000001';
const queue = '60000000-0000-4000-8000-000000000001';
const deletion = '70000000-0000-4000-8000-000000000001';

await q('INSERT INTO public.admins(id, role, is_active) VALUES ($1, $2, true), ($3, $4, true), ($5, $6, false)', [
 actor, 'Super Admin', consultant, 'Admin Konsultan', '80000000-0000-4000-8000-000000000001', 'Super Admin'
]);
await q('INSERT INTO public.pendaftar(id,no_wa,phone) VALUES ($1,$2,$2)', [applicant, '081234567890']);
await q('INSERT INTO public.kdj_followup_profiles(profile_id,phone_local,opted_out_at) VALUES ($1,$2,now())', [profile, '081234567890']);
await q("INSERT INTO public.kdj_lead_retention_batches(id,status,retention_months,cutoff_at,total_items,eligible_items,blocked_items,preview_summary,created_by_type,created_at,approved_at,approval_reason,executed_at,execution_reason,execution_summary) VALUES ($1,'PREVIEW',12,now(),1,1,0,'{\"preview\":true}'::jsonb,'SYSTEM',now(),NULL,NULL,NULL,NULL,'{}'::jsonb)", [batch]);
await q("INSERT INTO public.kdj_lead_retention_batch_items(id,batch_id,entity_type,pendaftar_id,profile_id,last_activity_at,status,block_reason) VALUES ($1,$2,'PENDAFTAR',$3,$4,now(),'ELIGIBLE',NULL)", [item,batch,applicant,profile]);
await q('INSERT INTO public.kdj_lead_retention_storage_queue(id,batch_id,bucket_id,object_path,status,created_at) VALUES ($1,$2,$3,$4,$5,now())', [queue,batch,'berkas_kdj','private/object.pdf','PENDING']);
await q("INSERT INTO public.kdj_lead_retention_deletion_log(id,batch_id,source_entity_type,source_ref_hash,retained_as_suppression,deleted_tables,storage_objects_queued,deleted_at) VALUES ($1,$2,'PENDAFTAR','masked-hash',true,ARRAY['pendaftar'],1,now())", [deletion,batch]);

await db.exec(migration);
const tables = ['kdj_lead_retention_batches','kdj_lead_retention_batch_items','kdj_lead_retention_legal_holds','kdj_lead_retention_suppressions','kdj_lead_retention_storage_queue','kdj_lead_retention_deletion_log','kdj_lead_retention_events'];
const security = await rows("SELECT c.relname,c.relrowsecurity,(SELECT count(*)::int FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,has_table_privilege('service_role',c.oid,'SELECT') AS s,has_table_privilege('service_role',c.oid,'INSERT') AS i,has_table_privilege('service_role',c.oid,'UPDATE') AS u,has_table_privilege('service_role',c.oid,'DELETE') AS d FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY c.relname", [tables]);
assert.equal(security.length, 7);
for (const row of security) {
 assert.equal(row.relrowsecurity, true, row.relname);
 assert.equal(Number(row.policies), 0, row.relname);
 for (const privilege of ['s','i','u','d']) assert.equal(row[privilege], false, row.relname + ' service_role ' + privilege);
}
const listed = (await rows('SELECT public.kdj_admin_get_lead_retention_batches($1) AS result', [actor]))[0].result;
assert.equal(listed.batches.length, 1);
assert.equal(listed.batches[0].id, batch);
const snapshot = (await rows('SELECT public.kdj_admin_get_lead_retention_batch_snapshot($1,$2,0,200) AS result', [actor,batch]))[0].result;
assert.equal(snapshot.batch.id, batch);
assert.equal(snapshot.items_count, 1);
assert.equal(snapshot.items[0].phone_masked, '0812*****890');
assert.equal(snapshot.items[0].opt_out, true);
assert.equal(snapshot.status_counts.eligible, 1);
assert.equal(snapshot.storage.pending, 1);
assert.equal(snapshot.deletion_logs.length, 1);
assert.equal(snapshot.deletion_logs[0].source_ref_hash, 'masked-hash');
const queueRows = await rows('SELECT * FROM public.kdj_admin_get_lead_retention_storage_queue($1,$2,100)', [actor,batch]);
assert.equal(queueRows.length, 1);
assert.equal(queueRows[0].id, queue);
const counts = (await rows('SELECT public.kdj_admin_get_lead_retention_storage_counts($1,$2) AS result', [actor,batch]))[0].result;
assert.deepEqual(counts, { pending: 1, failed: 0, done: 0 });
await expectDenied(q('SELECT public.kdj_admin_get_lead_retention_batches($1)', [consultant]));
await expectDenied(q('SELECT public.kdj_admin_get_lead_retention_batches($1)', ['80000000-0000-4000-8000-000000000001']));
await q('SET ROLE service_role');
await expectDenied(q('SELECT * FROM public.kdj_lead_retention_batches'));
await q('RESET ROLE');
const functionSecurity = await rows("SELECT p.proname,p.prosecdef,p.proconfig,has_function_privilege('service_role',p.oid,'EXECUTE') AS service_exec,has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec,has_function_privilege('authenticated',p.oid,'EXECUTE') AS auth_exec FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=ANY($1::text[])", [['kdj_admin_get_lead_retention_batches','kdj_admin_get_lead_retention_batch_snapshot','kdj_admin_get_lead_retention_storage_queue','kdj_admin_get_lead_retention_storage_counts']]);
assert.equal(functionSecurity.length, 4);
for (const fn of functionSecurity) {
 assert.equal(fn.prosecdef, true, fn.proname);
 assert.ok((fn.proconfig || []).some((setting) => setting === 'search_path=""'), fn.proname);
 assert.equal(fn.service_exec, true, fn.proname);
 assert.equal(fn.anon_exec, false, fn.proname);
 assert.equal(fn.auth_exec, false, fn.proname);
}
await db.close();
console.log('[PASS] PR #18 retention RPC-only ACL: all seven tables RLS/no-policy and service_role has no direct CRUD.');
console.log('[PASS] Batch, snapshot, masked phone, status counts, Storage queue, and deletion-log JSON contracts.');
console.log('[PASS] Narrow RPCs require active Super Admin and expose execute only to service_role.');
