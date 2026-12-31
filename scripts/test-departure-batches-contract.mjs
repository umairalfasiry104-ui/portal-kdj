import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');

const migration = read('supabase', 'migrations', '20261118074116_kdj_departure_batches_v1.sql');
const aclMigration = read('supabase', 'migrations', '20261118074256_kdj_departure_batches_service_role_acl_hardening.sql');
const h45Migration = read('supabase', 'migrations', '20261228103000_kdj_h45_payment_exception_v1.sql');
const api = read('app', 'api', 'admin', 'departure-followups', 'route.js');
const panel = read('app', 'admin', 'components', 'AdminDepartureFollowupPanel.jsx');
const batchApi = read('app', 'api', 'admin', 'departure-batches', 'route.js');
const batchPanel = read('app', 'admin', 'components', 'AdminDepartureBatchPanel.jsx');
const customerPaymentUi = read('app', 'components', 'DeparturePaymentSection.jsx');
const adminPaymentReview = read('app', 'api', 'admin', 'departure-payments', 'review', 'route.js');
const adminPage = read('app', 'admin', 'page.js');
const access = read('app', 'admin', 'lib', 'admin-access.js');
const security = read('lib', 'security.js');

assert.match(migration, /CREATE TABLE public\.kdj_departure_batches/);
assert.match(migration, /CREATE OR REPLACE FUNCTION public\.kdj_get_departure_h45_followup_status/);
assert.match(migration, /CREATE OR REPLACE FUNCTION public\.kdj_admin_list_departure_h45_followups/);
assert.match(migration, /CREATE OR REPLACE FUNCTION public\.kdj_get_nearest_departure_wave/);
assert.match(migration, /'CONFIRMED'/);
assert.match(migration, /'ESTIMATED'/);
assert.match(migration, /'MONTH_ONLY'/);
assert.match(migration, /COALESCE\(b\.confirmed_departure_date, b\.estimated_departure_date\)/);
assert.ok(!migration.includes('pg_catalog.coalesce'), 'COALESCE must remain SQL syntax, not a schema-qualified function');
assert.match(migration, /p_departure_month < pg_catalog\.date_trunc\('month', pg_catalog\.now\(\) AT TIME ZONE 'Asia\/Jakarta'\)::date/);
assert.match(migration, /ESTIMATED_DEPARTURE_DATE_IN_PAST/);
assert.match(migration, /CONFIRMED_DEPARTURE_DATE_IN_PAST/);
assert.match(migration, /WHERE o\.remaining_amount_idr > 0/);
assert.match(migration, /o\.payment_status IS DISTINCT FROM 'PAID'/);
assert.match(migration, /pending_verification_count integer/);
assert.match(migration, /b\.confirmed_departure_date - 45/);
assert.match(migration, /<= 45 THEN 'H45_FOLLOW_UP'/);
assert.match(migration, /<= 30 THEN 'H30_TARGET'/);
assert.match(migration, /<= 7 THEN 'H7_URGENT'/);
assert.match(migration, /payment_restriction_applies', false/);
assert.match(migration, /REVOKE ALL ON FUNCTION public\.kdj_admin_list_departure_h45_followups\(\) FROM PUBLIC, anon, authenticated/);
assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.kdj_admin_list_departure_h45_followups\(\) TO service_role/);
assert.match(migration, /REVOKE ALL ON FUNCTION public\.kdj_get_nearest_departure_wave\(\) FROM PUBLIC, anon, authenticated/);
assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.kdj_get_nearest_departure_wave\(\) TO service_role/);
assert.match(migration, /GRANT SELECT ON TABLE public\.kdj_departure_batches TO service_role/);
assert.ok(!migration.includes('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.kdj_departure_batches'), 'Service role uses audited mutation RPCs rather than direct table writes');
assert.match(aclMigration, /REVOKE ALL ON TABLE public\.kdj_departure_batches FROM service_role/);
assert.match(aclMigration, /REVOKE ALL ON TABLE public\.kdj_departure_batch_events FROM service_role/);
assert.match(aclMigration, /GRANT SELECT ON TABLE public\.kdj_departure_batches TO service_role/);
assert.match(aclMigration, /GRANT SELECT ON TABLE public\.kdj_departure_batch_events TO service_role/);

// Baseline remains historical; the new additive migration enforces payment restrictions.
const policyFunction = migration.split('CREATE OR REPLACE FUNCTION public.kdj_get_departure_h45_followup_status')[1];
assert.ok(policyFunction, 'Legacy H-45 follow-up helper exists');
assert.ok(policyFunction.includes('v_batch.confirmed_departure_date - 45'));
assert.ok(!policyFunction.includes('v_batch.estimated_departure_date - 45'), 'Estimate must never drive H-45');
assert.ok(policyFunction.includes("'payment_restriction_applies', false"), 'The historic function remains untouched.');
assert.ok(!policyFunction.includes('partial_installments_allowed'));
assert.ok(h45Migration.includes("'payment_restriction_applies', (v_today_wib > v_h45_due_date AND NOT v_exception_active)"));
assert.ok(h45Migration.includes('H45_FULL_PAYMENT_REQUIRED'));
assert.ok(h45Migration.includes("status = 'CONFIRMED'"));
assert.ok(h45Migration.includes('v_today_wib <= v_exception.exception_due_date'));
assert.ok(h45Migration.includes('bound_confirmed_departure_date = v_batch.confirmed_departure_date'));
assert.ok(h45Migration.includes('H45_EXCEPTION_INVALIDATED_BY_DATE_CHANGE'));

assert.match(api, /requireAdminSession/);
assert.match(api, /const VIEW_ROLES = \['Super Admin', 'Admin Keuangan'\]/);
assert.match(api, /KDJ_DEPARTURE_BATCH_FEATURE_ENABLED !== 'true'/);
assert.match(api, /supabase\.rpc\('kdj_admin_list_departure_h45_followups'\)/);
assert.match(api, /const \{ whatsapp, \.\.\.safeRow \} = row/);
assert.match(api, /phone_masked: maskPhone\(whatsapp\)/);
assert.ok(!api.includes('callWaBotApi'));
assert.ok(!/\.insert\s*\(|\.update\s*\(|\.delete\s*\(/.test(api));

assert.match(access, /canViewDeparturePayments\(role\)[\s\S]*?\['Super Admin', 'Admin Keuangan'\]/);
const financePermissions = security.match(/'Admin Keuangan': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const verifierPermissions = security.match(/'Admin Verifikator': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const viewerPermissions = security.match(/'Admin Viewer': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
assert.match(financePermissions, /departure\.payment\.read/);
assert.match(financePermissions, /departure\.payment\.review/);
assert.doesNotMatch(verifierPermissions, /departure\.payment\.(read|review)/);
assert.doesNotMatch(viewerPermissions, /departure\.payment\.(read|review)/);
assert.match(adminPage, /canViewDeparturePayments\(adminUser\?\.role\) \? \[\{ id: 'departure-followups'/);
assert.match(adminPage, /onClick=\{\(\) => handleNavigateTab\(item\.id\)\}/);
assert.match(adminPage, /activeTab === 'departure-followups' && canViewDeparturePayments\(adminUser\.role\) && <AdminDepartureFollowupPanel \/>/);
assert.match(adminPage, /adminUser\?\.role === 'Super Admin' \? \[\{ id: 'departure-packages'/);
assert.match(adminPage, /adminUser\?\.role === 'Super Admin' \? \[\{ id: 'lead-retention'/);
assert.match(adminPage, /canAccessHandoverTab\(adminUser\?\.role\) \? \[\{ id: 'handover'/);
assert.match(adminPage, /activeTab === 'handover' && canAccessHandoverTab\(adminUser\?\.role\) && <AdminHandoverPanel adminUser=\{adminUser\} \/>/);

assert.match(batchApi, /requireAdminSession/);
assert.match(batchApi, /auth\.admin\?\.role !== 'Super Admin'/);
assert.match(batchApi, /KDJ_DEPARTURE_BATCH_FEATURE_ENABLED !== 'true'/);
for (const action of ['CREATE', 'UPDATE_ESTIMATE', 'CONFIRM_DATE', 'CHANGE_DATE', 'ASSIGN_ORDER']) {
    assert.ok(batchApi.includes("'" + action + "'"), 'Batch API must support ' + action);
}
assert.match(batchApi, /kdj_admin_list_departure_h45_followups|kdj_departure_orders/);
assert.match(batchApi, /student_name: student\.nama_lengkap/);
assert.ok(!batchApi.includes(".gt('remaining_amount_idr', 0)"));
assert.ok(!/\.insert\s*\(|\.update\s*\(|\.delete\s*\(/.test(batchApi));
assert.match(batchPanel, /Buat Gelombang Baru/);
assert.match(batchPanel, /Perkiraan tanggal keberangkatan/);
assert.match(batchPanel, /Konfirmasi tanggal final/);
assert.match(batchPanel, /tanggal final terkonfirmasi/);
assert.match(batchPanel, /Penempatan Order/);
assert.match(batchPanel, /Riwayat Gelombang/);
assert.ok(batchPanel.includes('wajib lunas penuh'));
assert.ok(batchPanel.includes('exception aktif'));
assert.ok(!batchPanel.includes('H-45 tidak membatasi cicilan'));
assert.match(batchApi, /currentJakartaDate/);
assert.match(batchApi, /currentJakartaMonthStart/);
assert.match(adminPage, /adminUser\?\.role === 'Super Admin' \? \[\{ id: 'departure-batches'/);
assert.match(adminPage, /activeTab === 'departure-batches' && adminUser\.role === 'Super Admin' && <AdminDepartureBatchPanel \/>/);

assert.match(customerPaymentUi, /wajib berupa pelunasan penuh/);
assert.match(customerPaymentUi, /payment_restriction_applies/);
assert.ok(!customerPaymentUi.includes('tetap dapat dicicil seperti biasa setelah H-45'));
assert.match(adminPaymentReview, /BELUM LUNAS \(PEMBAYARAN BERTAHAP\)/);
assert.ok(!adminPaymentReview.includes('H-45'));
assert.ok(!adminPaymentReview.includes('Maksimal H-45'));

console.log('[PASS] Departure batch month/year, estimate/final separation, audit/RBAC, and confirmed-date H-45 enforcement contract.');
