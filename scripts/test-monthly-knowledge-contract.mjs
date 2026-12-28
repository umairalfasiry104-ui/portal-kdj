import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');

const migration = read('supabase', 'migrations', '20261204141447_kdj_monthly_knowledge_v1.sql');
const tierMigration = read('supabase', 'migrations', '20261228150000_kdj_knowledge_tiers_v1.sql');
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

assert.match(tierMigration, /knowledge_tier text NOT NULL DEFAULT 'TEMPORARY'/);
assert.match(tierMigration, /'PERMANENT', 'TEMPORARY'/);
assert.match(tierMigration, /'DRAFT', 'REVIEW', 'PUBLISHED', 'EXPIRED', 'ARCHIVED'/);
assert.match(tierMigration, /CREATE TABLE public\.kdj_knowledge_versions/);
assert.match(tierMigration, /UNIQUE \(knowledge_id, version_number\)/);
assert.match(tierMigration, /kdj_rollback_knowledge_version/);
assert.match(tierMigration, /kdj_get_bot_knowledge_context/);
assert.match(tierMigration, /kdj_get_bot_master_data_context/);
assert.doesNotMatch(tierMigration, /'quota_limit'\s*,|'quota_used'\s*,/,
    'Internal promo quota columns must not be serialized into the public Master Data JSON.');

assert.match(route, /requireAdminPermission\(req, MONTHLY_KNOWLEDGE_PERMISSION\)/);
assert.match(route, /supabase\.rpc\('kdj_save_monthly_knowledge'/);
assert.match(route, /kdj_transition_knowledge_status/);
assert.match(route, /kdj_rollback_knowledge_version/);
assert.match(route, /knowledge_tier/);
assert.match(route, /version_number/);
assert.match(route, /snapshot_hash/);
assert.match(route, /timeZone: 'Asia\/Jakarta'/);
assert.match(security, /monthly_knowledge\.manage/);

assert.match(panel, /Simpan Draft/);
assert.match(panel, /PERMANENT/);
assert.match(panel, /TEMPORARY/);
assert.match(panel, /Kirim ke Review/);
assert.match(panel, /Publikasikan/);
assert.match(panel, /Pulihkan versi ini/);
assert.match(panel, /Riwayat Versi/);
assert.match(panel, /snapshot_hash/);
assert.match(adminPage, /AdminMonthlyKnowledgePanel/);
assert.match(adminPage, /monthly-knowledge/);

const referralMigration = read('supabase', 'migrations', '20261228120000_kdj_referral_codes_engine_v1.sql');
const applicantRoute = read('app', 'api', 'pendaftar', 'route.js');
assert.match(referralMigration, /registration_discount_amount_idr/);
assert.match(referralMigration, /referral_platinum_extra_discount_snapshot_idr/);
assert.doesNotMatch(referralMigration, /kdj_monthly_knowledge/,
    'Monthly knowledge discount_amount_idr must not enter referral or transaction calculation.');
assert.doesNotMatch(applicantRoute, /kdj_monthly_knowledge/);
assert.match(applicantRoute, /p_referral_code/);
assert.doesNotMatch(applicantRoute, /monthly.*discount_amount_idr|discount_amount_idr.*monthly/i);
assert.doesNotMatch(tierMigration, /UPDATE\s+public\.kdj_departure_packages/i);
assert.doesNotMatch(tierMigration, /UPDATE\s+public\.kdj_registration_payments/i);
assert.doesNotMatch(tierMigration, /UPDATE\s+public\.kdj_departure_payment_installments/i);

console.log('[PASS] Knowledge tiers, statuses, immutable version history, rollback RPC, Bot read RPCs and Super Admin API/UI contract.');
console.log('[PASS] Monthly knowledge discount_amount_idr remains promo metadata and is not combined into referral or transaction calculations.');
