import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');

const migration = read('supabase', 'migrations', '20261204150000_kdj_monthly_knowledge_v1.sql');
const route = read('app', 'api', 'admin', 'monthly-knowledge', 'route.js');
const panel = read('app', 'admin', 'components', 'AdminMonthlyKnowledgePanel.jsx');
const security = read('lib', 'security.js');
const adminPage = read('app', 'admin', 'page.js');

assert.match(migration, /CREATE TABLE public\.kdj_monthly_knowledge/);
assert.match(migration, /CREATE TABLE public\.kdj_monthly_knowledge_events/);
assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /REVOKE ALL ON TABLE public\.kdj_monthly_knowledge FROM PUBLIC, anon, authenticated/);
assert.match(migration, /SECURITY INVOKER/);
assert.match(migration, /kdj_save_monthly_knowledge/);
assert.match(migration, /timezone\('Asia\/Jakarta', now\(\)\)::date/);
assert.match(route, /requireAdminPermission\(req, MONTHLY_KNOWLEDGE_PERMISSION\)/);
assert.match(route, /supabase\.rpc\('kdj_save_monthly_knowledge'/);
assert.match(route, /timeZone: 'Asia\/Jakarta'/);
assert.match(security, /monthly_knowledge\.manage/);
assert.match(panel, /Simpan Draft/);
assert.match(panel, /Publikasikan/);
assert.match(panel, /Arsipkan/);
assert.match(panel, /Riwayat Perubahan/);
assert.match(panel, /Preview Promo/);
assert.match(adminPage, /AdminMonthlyKnowledgePanel/);
assert.match(adminPage, /monthly-knowledge/);
console.log('[PASS] Monthly promo Portal API, RBAC, UI, audit history, and Jakarta-date contract.');
