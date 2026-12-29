import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261229130000_kdj_admin_financial_doc_prerender_list_v1.sql'), 'utf8');
const db = new PGlite();
const q = (sql, params = []) => db.query(sql, params);
const rows = async (sql, params = []) => (await q(sql, params)).rows;
const expectDenied = async (promise) => assert.rejects(promise, (error) => error.code === '42501');

await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; " +
"CREATE TABLE public.admins(id uuid PRIMARY KEY, role text NOT NULL, is_active boolean NOT NULL DEFAULT true); " +
"CREATE TABLE public.kdj_financial_documents(id uuid PRIMARY KEY, pendaftar_id uuid NOT NULL, document_type text NOT NULL, document_number text NOT NULL, amount_idr integer NOT NULL, currency text NOT NULL, status text NOT NULL, issued_at timestamptz NOT NULL, due_at timestamptz, paid_at timestamptz, supersedes_document_id uuid, document_snapshot jsonb NOT NULL, storage_bucket text NOT NULL, storage_path text, sha256 text, rendered_at timestamptz); " +
"CREATE TABLE public.kdj_financial_document_outbox(id uuid PRIMARY KEY, document_id uuid NOT NULL, status text NOT NULL);");

const actor = '10000000-0000-4000-8000-000000000001';
const consultant = '10000000-0000-4000-8000-000000000002';
const ids = {
 issued: '20000000-0000-4000-8000-000000000001',
 paid: '20000000-0000-4000-8000-000000000002',
 rendered: '20000000-0000-4000-8000-000000000003',
 superseded: '20000000-0000-4000-8000-000000000004',
 failed: '20000000-0000-4000-8000-000000000005',
 voided: '20000000-0000-4000-8000-000000000006'
};
await q('INSERT INTO public.admins(id,role,is_active) VALUES ($1,$2,true),($3,$4,true),($5,$6,false)', [
 actor,'Super Admin',consultant,'Admin Konsultan','10000000-0000-4000-8000-000000000003','Super Admin'
]);
for (const [key,id,status,renderedAt] of [
 ['issued',ids.issued,'ISSUED',null],['paid',ids.paid,'PAID',null],
 ['rendered',ids.rendered,'ISSUED','2026-12-01T00:00:00Z'],
 ['superseded',ids.superseded,'SUPERSEDED',null],['failed',ids.failed,'ISSUED',null],
 ['voided',ids.voided,'VOID',null]
]) {
 await q("INSERT INTO public.kdj_financial_documents(id,pendaftar_id,document_type,document_number,amount_idr,currency,status,issued_at,due_at,paid_at,document_snapshot,storage_bucket,storage_path,sha256,rendered_at) VALUES ($1,$2,$3,$4,1000,'IDR',$5,'2026-11-01T00:00:00Z',NULL,$6,'{\"issuer\":{},\"customer\":{}}'::jsonb,'kdj-financial-documents',NULL,NULL,$7)", [
 id,'30000000-0000-4000-8000-000000000001',key === 'voided' ? 'INVOICE' : 'INVOICE','INV-TEST-'+key.toUpperCase(),status,status==='PAID'?'2026-11-02T00:00:00Z':null,renderedAt
 ]);
}
await q("INSERT INTO public.kdj_financial_document_outbox(id,document_id,status) VALUES ($1,$2,'FAILED')", ['40000000-0000-4000-8000-000000000001',ids.failed]);
await db.exec(migration);

const overview = (await rows('SELECT public.kdj_admin_list_financial_document_prerender($1) AS result',[actor]))[0].result;
assert.deepEqual(overview.summary,{ready_to_render:2,already_rendered:1,excluded:3});
assert.deepEqual(overview.eligible_documents.map((d)=>d.document_id).sort(),[ids.issued,ids.paid].sort());
assert.equal(overview.excluded_documents.length,3);
assert.ok(overview.excluded_documents.some((d)=>d.document_id===ids.superseded && d.reason==='SUPERSEDED'));
assert.ok(overview.excluded_documents.some((d)=>d.document_id===ids.failed && d.reason==='OUTBOX_FAILED'));
assert.ok(overview.excluded_documents.some((d)=>d.document_id===ids.voided && d.reason==='STATUS_NOT_RENDERABLE'));

const prepareIssued=(await rows('SELECT public.kdj_admin_prepare_financial_document_prerender($1,$2) AS result',[actor,ids.issued]))[0].result;
assert.equal(prepareIssued.eligible,true);
assert.equal(prepareIssued.status,'ISSUED');
assert.equal(prepareIssued.document.id,ids.issued);
assert.equal(prepareIssued.document.document_snapshot.customer.constructor,Object);
const preparePaid=(await rows('SELECT public.kdj_admin_prepare_financial_document_prerender($1,$2) AS result',[actor,ids.paid]))[0].result;
assert.equal(preparePaid.eligible,true);
assert.equal(preparePaid.status,'PAID');
for (const [id,code] of [
 [ids.superseded,'SUPERSEDED_DOCUMENT'],
 [ids.failed,'OUTBOX_FAILED'],
 [ids.rendered,'ALREADY_RENDERED'],
 [ids.voided,'DOCUMENT_NOT_RENDERABLE'],
 ['90000000-0000-4000-8000-000000000001','FINANCIAL_DOCUMENT_NOT_FOUND']
]) {
 const prepared=(await rows('SELECT public.kdj_admin_prepare_financial_document_prerender($1,$2) AS result',[actor,id]))[0].result;
 assert.equal(prepared.eligible,false);
 assert.equal(prepared.error_code,code);
}
await expectDenied(q('SELECT public.kdj_admin_list_financial_document_prerender($1)',[consultant]));
await expectDenied(q('SELECT public.kdj_admin_list_financial_document_prerender($1)',['10000000-0000-4000-8000-000000000003']));
await expectDenied(q('SELECT public.kdj_admin_list_financial_document_prerender($1)',['30000000-0000-4000-8000-000000000001']));

const outbox = await rows('SELECT status,count(*)::int AS count FROM public.kdj_financial_document_outbox GROUP BY status');
assert.deepEqual(outbox,[{status:'FAILED',count:1}]);

const grants=await rows("SELECT p.proname,p.prosecdef,p.proconfig,has_function_privilege('service_role',p.oid,'EXECUTE') AS service_exec,has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec,has_function_privilege('authenticated',p.oid,'EXECUTE') AS auth_exec FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=ANY($1::text[])",[['kdj_admin_list_financial_document_prerender','kdj_admin_prepare_financial_document_prerender']]);
assert.equal(grants.length,2);
for(const fn of grants){
 assert.equal(fn.prosecdef,true);
 assert.ok((fn.proconfig||[]).includes('search_path=""'));
 assert.equal(fn.service_exec,true);
 assert.equal(fn.anon_exec,false);
 assert.equal(fn.auth_exec,false);
}

await db.close();
console.log('[PASS] Financial pre-render list counts ready / rendered / excluded without exposing document snapshots.');
console.log('[PASS] ISSUED and PAID are eligible; SUPERSEDED, FAILED outbox, rendered and VOID are guarded.');
console.log('[PASS] RPCs enforce active Super Admin and service_role-only execute; outbox status is unchanged.');
