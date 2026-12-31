import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationPath = path.join(root, 'supabase/migrations/20261231131500_kdj_backup_export_lead_retention_rpc_v1.sql');
const migration = fs.readFileSync(migrationPath, 'utf8');
const exporter = fs.readFileSync(path.join(root, 'scripts/backup/export-kdj-backup.mjs'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'scripts/backup/tables.json'), 'utf8'));
const db = new PGlite();
const q = (sql, params = []) => db.query(sql, params);
const expectCode = async (promise, code) => assert.rejects(promise, (error) => error.code === code);

const tables = [
  'kdj_lead_retention_batches',
  'kdj_lead_retention_batch_items',
  'kdj_lead_retention_legal_holds',
  'kdj_lead_retention_suppressions',
  'kdj_lead_retention_storage_queue',
  'kdj_lead_retention_deletion_log',
  'kdj_lead_retention_events'
];
const expectedPrimaryKeys = new Map([
  ['kdj_lead_retention_batches', 'id'],
  ['kdj_lead_retention_batch_items', 'id'],
  ['kdj_lead_retention_legal_holds', 'id'],
  ['kdj_lead_retention_suppressions', 'phone_local'],
  ['kdj_lead_retention_storage_queue', 'id'],
  ['kdj_lead_retention_deletion_log', 'id'],
  ['kdj_lead_retention_events', 'id']
]);

assert.doesNotMatch(migration, /GRANT\s+[\s\S]{0,100}?ON\s+TABLE/i, 'Migration must not grant direct table privileges.');
assert.equal(migration.includes('kdj_auth_throttle_state'), false, 'Migration must not modify the OTP throttle table.');
for (const table of tables) {
  assert.ok(migration.includes("WHEN '" + table + "' THEN"), table + ' must have an explicit allowlist mapping');
}
assert.match(migration, /REVOKE ALL ON FUNCTION public\.kdj_backup_export_lead_retention_rows_v1\(text, integer, integer\)\s+FROM PUBLIC, anon, authenticated/i);
assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.kdj_backup_export_lead_retention_rows_v1\(text, integer, integer\)\s+TO service_role/i);
assert.match(migration, /SET search_path = ''/);
assert.match(migration, /STABLE/);
assert.match(migration, /SECURITY DEFINER/);
assert.match(migration, /IF p_offset IS NULL OR p_limit IS NULL/);
assert.match(migration, /p_limit > 500/);
assert.match(migration, /IF p_table_name IS NULL/);
assert.match(migration, /Table not allowed for backup export/);
assert.match(migration, /ORDER BY t\.%I ASC OFFSET \$1 LIMIT \$2/);

assert.equal(manifest.page_size, 500);
assert.equal(manifest.tables.length, 58);
const manifestRpcTables = manifest.tables.filter((table) => table.name.startsWith('kdj_lead_retention_'));
assert.deepEqual(manifestRpcTables.map((table) => table.name).sort(), [...tables].sort());
for (const [name, primaryKey] of expectedPrimaryKeys) {
  const item = manifest.tables.find((table) => table.name === name);
  assert.deepEqual(item.primary_key, [primaryKey], name + ' primary key');
}
const excluded = manifest.tables.filter((table) => table.backup_exclude_reason);
assert.equal(excluded.length, 1);
assert.equal(excluded[0].name, 'kdj_auth_throttle_state');
assert.ok(excluded[0].backup_exclude_reason);

const exportStart = exporter.indexOf('async function exportTable(');
const exportEnd = exporter.indexOf('\nasync function listAllBucketObjects', exportStart);
assert.ok(exportStart >= 0 && exportEnd > exportStart, 'Could not isolate exportTable()');
const exportFunction = exporter.slice(exportStart, exportEnd);
assert.match(exporter, /const LEAD_RETENTION_BACKUP_RPC_TABLES = new Set\(\[/);
for (const table of tables) assert.ok(exporter.includes("'" + table + "'"), table + ' must be in exporter allowlist');
assert.match(exporter, /const LEAD_RETENTION_BACKUP_RPC = 'kdj_backup_export_lead_retention_rows_v1'/);
assert.match(exportFunction, /LEAD_RETENTION_BACKUP_RPC_TABLES\.has\(table\.name\)/);
assert.match(exportFunction, /supabase\.rpc\(LEAD_RETENTION_BACKUP_RPC/);
assert.match(exportFunction, /p_table_name:\s*table\.name/);
assert.match(exportFunction, /p_offset:\s*offset/);
assert.match(exportFunction, /p_limit:\s*PAGE_SIZE/);
assert.match(exportFunction, /supabase\.from\(table\.name\)\.select\('\*'\)/);
assert.match(exportFunction, /\.order\(key,\s*\{\s*ascending:\s*true\s*\}\)/);
assert.match(exportFunction, /\.range\(offset,\s*offset\s*\+\s*PAGE_SIZE\s*-\s*1\)/);
assert.match(exportFunction, /!useBackupRpc\s*&&\s*table\.optional_until_retention_migration/);
assert.match(exportFunction, /error\.code\s*\|\|\s*'NO_CODE'/);
assert.match(exportFunction, /error\.message/);
assert.match(exportFunction, /data\.length\s*<\s*PAGE_SIZE/);
assert.match(exporter, /if \(table\.backup_exclude_reason\) \{[\s\S]*?continue;/);
const rpcManifestRows = manifest.tables.filter((table) => !table.backup_exclude_reason && tables.includes(table.name));
const directManifestRows = manifest.tables.filter((table) => !table.backup_exclude_reason && !tables.includes(table.name));
assert.equal(rpcManifestRows.length, 7);
assert.equal(directManifestRows.length, 50);

await db.exec(
  'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; ' +
  'CREATE TABLE public.kdj_lead_retention_batches(id uuid PRIMARY KEY, label text); ' +
  'CREATE TABLE public.kdj_lead_retention_batch_items(id uuid PRIMARY KEY); ' +
  'CREATE TABLE public.kdj_lead_retention_legal_holds(id uuid PRIMARY KEY); ' +
  'CREATE TABLE public.kdj_lead_retention_suppressions(phone_local text PRIMARY KEY, source text); ' +
  'CREATE TABLE public.kdj_lead_retention_storage_queue(id uuid PRIMARY KEY); ' +
  'CREATE TABLE public.kdj_lead_retention_deletion_log(id uuid PRIMARY KEY); ' +
  'CREATE TABLE public.kdj_lead_retention_events(id uuid PRIMARY KEY); ' +
  tables.map((table) => 'ALTER TABLE public.' + table + ' ENABLE ROW LEVEL SECURITY;').join(' ')
);

await q(
  'INSERT INTO public.kdj_lead_retention_batches(id,label) VALUES ' +
  "('00000000-0000-4000-8000-000000000003','third')," +
  "('00000000-0000-4000-8000-000000000001','first')," +
  "('00000000-0000-4000-8000-000000000002','second')"
);
await q(
  'INSERT INTO public.kdj_lead_retention_suppressions(phone_local,source) VALUES ' +
  "('081400000003','third'),('081200000001','first'),('081300000002','second')"
);

await db.exec(migration);
const functionRows = (await q(
  "SELECT p.prosecdef,p.provolatile,p.proconfig," +
  "has_function_privilege('service_role',p.oid,'EXECUTE') AS service_exec," +
  "has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec," +
  "has_function_privilege('authenticated',p.oid,'EXECUTE') AS auth_exec " +
  "FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace " +
  "WHERE n.nspname='public' AND p.proname='kdj_backup_export_lead_retention_rows_v1'"
)).rows;
assert.equal(functionRows.length, 1);
const fn = functionRows[0];
assert.equal(fn.prosecdef, true);
assert.equal(fn.provolatile, 's');
assert.ok((fn.proconfig || []).includes('search_path=""'));
assert.equal(fn.service_exec, true);
assert.equal(fn.anon_exec, false);
assert.equal(fn.auth_exec, false);

const privileges = (await q(
  "SELECT c.relname,has_table_privilege('service_role',c.oid,'SELECT') AS can_select," +
  "has_table_privilege('anon',c.oid,'SELECT') AS anon_can_select," +
  "has_table_privilege('authenticated',c.oid,'SELECT') AS auth_can_select " +
  "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace " +
  "WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY c.relname",
  [tables]
)).rows;
assert.equal(privileges.length, 7);
for (const row of privileges) {
  assert.equal(row.can_select, false, row.relname + ' service_role SELECT');
  assert.equal(row.anon_can_select, false, row.relname + ' anon SELECT');
  assert.equal(row.auth_can_select, false, row.relname + ' authenticated SELECT');
}

await q('SET ROLE service_role');
for (const table of tables) {
  await expectCode(q('SELECT * FROM public.' + table), '42501');
}

const runRpc = async (table, offset, limit) => (
  await q(
    'SELECT row_json FROM public.kdj_backup_export_lead_retention_rows_v1($1,$2,$3) AS exported(row_json)',
    [table, offset, limit]
  )
).rows.map((row) => row.row_json);

const firstBatchPage = await runRpc('kdj_lead_retention_batches', 0, 2);
assert.deepEqual(firstBatchPage.map((row) => row.label), ['first', 'second']);
assert.equal(typeof firstBatchPage[0], 'object');
assert.equal(firstBatchPage[0].id, '00000000-0000-4000-8000-000000000001');
const secondBatchPage = await runRpc('kdj_lead_retention_batches', 2, 2);
assert.deepEqual(secondBatchPage.map((row) => row.label), ['third']);
assert.equal(typeof secondBatchPage[0].label, 'string');

const firstSuppressionPage = await runRpc('kdj_lead_retention_suppressions', 0, 2);
assert.deepEqual(firstSuppressionPage.map((row) => row.phone_local), ['081200000001', '081300000002']);
const secondSuppressionPage = await runRpc('kdj_lead_retention_suppressions', 2, 2);
assert.deepEqual(secondSuppressionPage.map((row) => row.phone_local), ['081400000003']);

for (const tableName of ['admins', 'kdj_lead_retention_batches; DROP TABLE public.admins', null]) {
  await expectCode(
    q('SELECT * FROM public.kdj_backup_export_lead_retention_rows_v1($1,0,10)', [tableName]),
    '22023'
  );
}
for (const args of [
  ['kdj_lead_retention_batches', null, 5],
  ['kdj_lead_retention_batches', 0, null],
  ['kdj_lead_retention_batches', -1, 5],
  ['kdj_lead_retention_batches', 0, 0],
  ['kdj_lead_retention_batches', 0, 501]
]) {
  await expectCode(
    q('SELECT * FROM public.kdj_backup_export_lead_retention_rows_v1($1,$2,$3)', args),
    '22023'
  );
}
await q('RESET ROLE');
await db.close();

console.log('[PASS] Migration uses exact seven-table allowlist, PK ordering, NULL/pagination guards, and no direct table grants.');
console.log('[PASS] SECURITY DEFINER/STABLE/search_path empty; EXECUTE is limited to service_role; anon/authenticated denied.');
console.log('[PASS] service_role direct SELECT remains denied on all seven retention tables.');
console.log('[PASS] RPC rejects unlisted/injection/NULL names and NULL/negative/zero/over-limit pagination with 22023.');
console.log('[PASS] Stable pagination/order and JSON objects verified for id PK and phone_local PK tables.');
console.log('[PASS] Exporter routes exactly 7 retention tables through RPC; 50 others retain direct select; auth throttle remains excluded.');
