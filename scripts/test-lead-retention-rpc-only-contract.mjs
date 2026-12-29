import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const route = fs.readFileSync(path.join(root, 'app/api/admin/lead-retention/route.js'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261229120000_kdj_lead_retention_rpc_only_acl_v1.sql'), 'utf8');
const tables = [
 'kdj_lead_retention_batches','kdj_lead_retention_batch_items','kdj_lead_retention_legal_holds',
 'kdj_lead_retention_suppressions','kdj_lead_retention_storage_queue',
 'kdj_lead_retention_deletion_log','kdj_lead_retention_events'
];
for (const table of tables) {
 assert.equal(route.includes(".from('" + table + "')"), false, table + ' must not be queried directly by Portal route');
 assert.match(migration, new RegExp('REVOKE ALL PRIVILEGES ON TABLE public\\.' + table + ' FROM PUBLIC, anon, authenticated, service_role'));
}
for (const rpc of [
 'kdj_admin_get_lead_retention_batches',
 'kdj_admin_get_lead_retention_batch_snapshot',
 'kdj_admin_get_lead_retention_storage_queue',
 'kdj_admin_get_lead_retention_storage_counts',
 'kdj_admin_record_lead_retention_storage_result'
]) assert.ok(route.includes(rpc), 'Expected narrow RPC ' + rpc);
for (const rpc of [
 'kdj_admin_get_lead_retention_batches','kdj_admin_get_lead_retention_batch_snapshot',
 'kdj_admin_get_lead_retention_storage_queue','kdj_admin_get_lead_retention_storage_counts'
]) {
 assert.match(migration, new RegExp('CREATE OR REPLACE FUNCTION public\\.' + rpc));
}
assert.match(route, /auth\.admin\?\.role !== 'Super Admin'/);
assert.match(route, /auth\.admin\?\.is_active === false/);
assert.match(route, /supabase\.storage\s*\.from\(bucketId\)\s*\.remove/);
assert.doesNotMatch(route, /console\.error\([^;]*error\?\.message/);
assert.doesNotMatch(route, /supabase\.from\(/);
assert.equal((route.match(/\.from\(/g) || []).length, 1, 'Only the Storage SDK .storage.from(bucketId) call may remain.');
assert.match(migration, /LEAD_RETENTION_POLICY_PRECONDITION_FAILED/);
assert.match(migration, /SECURITY DEFINER/);
assert.match(migration, /SET search_path = ''/);
assert.match(migration, /WHERE a\.id = p_actor_admin_id[\s\S]*?a\.role = 'Super Admin'[\s\S]*?a\.is_active IS TRUE/);
assert.match(migration, /GRANT EXECUTE ON FUNCTION[\s\S]*?TO service_role/);
console.log('[PASS] Lead-retention route has no direct access to the seven protected tables.');
console.log('[PASS] Storage API removal remains separate; route reads/writes operational state only via narrow RPCs.');
