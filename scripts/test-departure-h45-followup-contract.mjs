import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8').replace(/\r\n?/g, '\n');

const batchMigration = read('supabase/migrations/20261118074116_kdj_departure_batches_v1.sql');
const aclMigration = read('supabase/migrations/20261118074256_kdj_departure_batches_service_role_acl_hardening.sql');
const h45Migration = read('supabase/migrations/20261218155217_prd_v1_h45_exception_controls.sql');
const api = read('app/api/admin/departure-followups/route.js');
const paymentApi = read('app/api/departure-payments/route.js');
const paymentPanel = read('app/components/DeparturePaymentSection.jsx');
const panel = read('app/admin/components/AdminDepartureFollowupPanel.jsx');
const batchApi = read('app/api/admin/departure-batches/route.js');
const batchPanel = read('app/admin/components/AdminDepartureBatchPanel.jsx');
const adminPage = read('app/admin/page.js');
const security = read('lib/security.js');

assert.match(batchMigration, /CREATE TABLE public\.kdj_departure_batches/);
assert.match(batchMigration, /CREATE OR REPLACE FUNCTION public\.kdj_get_departure_h45_followup_status/);
assert.match(batchMigration, /CREATE OR REPLACE FUNCTION public\.kdj_admin_list_departure_h45_followups/);
assert.match(batchMigration, /CREATE OR REPLACE FUNCTION public\.kdj_get_nearest_departure_wave/);
assert.match(batchMigration, /'CONFIRMED'/);
assert.match(batchMigration, /'ESTIMATED'/);
assert.match(batchMigration, /'MONTH_ONLY'/);
assert.match(batchMigration, /b\.confirmed_departure_date - 45/);
assert.match(aclMigration, /REVOKE ALL ON TABLE public\.kdj_departure_batches FROM service_role/);
assert.match(aclMigration, /REVOKE ALL ON TABLE public\.kdj_departure_batch_events FROM service_role/);

assert.match(h45Migration, /CREATE TABLE IF NOT EXISTS public\.kdj_departure_h45_exceptions/);
assert.match(h45Migration, /CREATE TABLE IF NOT EXISTS public\.kdj_departure_h45_exception_events/);
assert.match(h45Migration, /approved_role IN \('Super Admin', 'Admin Keuangan'\)/);
assert.match(h45Migration, /CREATE OR REPLACE FUNCTION public\.kdj_admin_manage_departure_h45_exception/);
assert.match(h45Migration, /session_version = p_actor_session_version/);
assert.match(h45Migration, /permission = 'pendaftar\.finance\.h45_exception\.approve'/);
assert.match(h45Migration, /H45_EXCEPTION_PERMISSION_DENIED/);
assert.match(h45Migration, /role IN \('Super Admin', 'Admin Keuangan'\)/);
assert.match(h45Migration, /confirmed_departure_date - 45/);
assert.match(h45Migration, /p_new_due_date <= v_deadline/);
assert.match(h45Migration, /p_new_due_date >= v_batch\.confirmed_departure_date/);
assert.match(h45Migration, /'APPROVED', 'SUPERSEDED', 'REVOKED'/);
assert.match(h45Migration, /CREATE OR REPLACE FUNCTION public\.kdj_get_departure_payment_policy/);
assert.match(h45Migration, /full_balance_required/);
assert.match(h45Migration, /v_today >= v_exception\.approved_due_date/);
assert.match(h45Migration, /CREATE OR REPLACE FUNCTION public\.kdj_enforce_departure_h45_payment_policy/);
assert.match(h45Migration, /BEFORE INSERT OR UPDATE OF order_id, pendaftar_id, amount_idr\s+ON public\.kdj_departure_installments/);
assert.match(h45Migration, /NEW\.amount_idr <> v_order\.remaining_amount_idr/);
assert.match(h45Migration, /H45_FULL_BALANCE_REQUIRED/);
assert.match(h45Migration, /REVOKE ALL ON FUNCTION public\.kdj_admin_manage_departure_h45_exception/);
assert.match(h45Migration, /GRANT EXECUTE ON FUNCTION public\.kdj_admin_manage_departure_h45_exception/);
assert.match(h45Migration, /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public\.kdj_departure_h45_exception_events\s+FROM service_role/);

assert.match(api, /requireAdminSession/);
assert.match(api, /authorizeFinance\(req, 'pendaftar\.finance\.read'\)/);
assert.match(api, /authorizeFinance\(req, 'pendaftar\.finance\.h45_exception\.approve'\)/);
assert.match(api, /supabase\.rpc\('kdj_admin_list_departure_h45_followups'\)/);
assert.match(api, /supabase\.rpc\('kdj_admin_manage_departure_h45_exception'/);
assert.match(api, /p_actor_session_version: access\.auth\.admin\.session_version/);
assert.match(api, /new_due_date/);
assert.match(api, /special_schedule/);
assert.match(api, /reason/);
assert.match(api, /phone_masked: maskPhone\(whatsapp\)/);
assert.ok(!api.includes('callWaBotApi'), 'H-45 exception API must not send WhatsApp messages.');
assert.ok(!/\.insert\s*\(|\.update\s*\(|\.delete\s*\(/.test(api), 'Admin exception API must use audited RPCs, not direct DML.');

assert.match(paymentApi, /kdj_get_departure_payment_policy/);
assert.match(paymentApi, /DEPARTURE_PAYMENT_POLICY_UNAVAILABLE/);
assert.match(paymentApi, /kdj_submit_departure_installment/);
assert.match(paymentApi, /H45_FULL_BALANCE_REQUIRED/);
assert.match(paymentPanel, /payment_policy/);
assert.match(paymentPanel, /fullBalanceRequired/);
assert.match(paymentPanel, /setPaymentPolicy\(data\.payment_policy \|\| null\)/);
assert.match(paymentPanel, /Pada atau setelah H-45, seluruh sisa saldo wajib dilunasi/);
assert.match(paymentPanel, /Pengecualian disetujui sampai/);
assert.doesNotMatch(paymentPanel, /Pembayaran tetap dapat dicicil seperti biasa setelah H-45/);

assert.match(panel, /pendaftar\.finance\.h45_exception\.approve/);
assert.match(panel, /Pengecualian H-45 disetujui/);
assert.match(panel, /Tanggal pelunasan khusus/);
assert.match(panel, /Jadwal khusus \/ kesepakatan pembayaran/);
assert.match(panel, /Alasan persetujuan/);
assert.match(panel, /submitH45Exception\('APPROVE'/);
assert.match(panel, /submitH45Exception\('REVOKE'/);
assert.doesNotMatch(panel, /hanya memulai pengingat dan monitoring, bukan batas akhir pembayaran/i);
assert.doesNotMatch(panel, /tetap boleh membayar sebagian setelah H-45/i);
assert.match(adminPage, /<AdminDepartureFollowupPanel adminUser=\{adminUser\} \/>/);
assert.match(security, /'pendaftar\.finance\.h45_exception\.approve'/);
assert.match(security, /'Admin Keuangan': Object\.freeze\(\[[\s\S]*?'pendaftar\.finance\.h45_exception\.approve'/);

assert.match(batchApi, /requireAdminSession/);
assert.match(batchApi, /auth\.admin\?\.role !== 'Super Admin'/);
assert.match(batchApi, /KDJ_DEPARTURE_BATCH_FEATURE_ENABLED !== 'true'/);
for (const action of ['CREATE', 'UPDATE_ESTIMATE', 'CONFIRM_DATE', 'CHANGE_DATE', 'ASSIGN_ORDER']) {
    assert.ok(batchApi.includes("'" + action + "'"), 'Batch API must support ' + action);
}
assert.ok(!/\.insert\s*\(|\.update\s*\(|\.delete\s*\(/.test(batchApi), 'Batch management API must use audited RPCs, not direct DML.');
assert.match(batchPanel, /Buat Gelombang Baru/);
assert.match(batchPanel, /Perkiraan tanggal keberangkatan/);
assert.match(batchPanel, /Konfirmasi tanggal final/);
assert.match(batchPanel, /tanggal final yang dikonfirmasi/);
assert.match(batchPanel, /Setelah H-45 seluruh saldo harus lunas/);
assert.doesNotMatch(batchPanel, /H-45 tidak membatasi cicilan atau mewajibkan pelunasan penuh/);

console.log('[PASS] PRD v1.0 H-45: full balance after H-45, Finance/Super Admin exception approval, audit, and server-side enforcement contracts.');
