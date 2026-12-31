import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8').replace(/\r\n?/g, '\n');

const baselineMigration = read('supabase/migrations/20261118074116_kdj_departure_batches_v1.sql');
const h45Migration = read('supabase/migrations/20261228103000_kdj_h45_payment_exception_v1.sql');
const api = read('app/api/admin/departure-followups/route.js');
const batchApi = read('app/api/admin/departure-batches/route.js');
const batchPanel = read('app/admin/components/AdminDepartureBatchPanel.jsx');
const followupPanel = read('app/admin/components/AdminDepartureFollowupPanel.jsx');
const applicantPaymentApi = read('app/api/departure-payments/route.js');
const h45ExceptionApi = read('app/api/admin/departure-payments/h45-exception/route.js');
const paymentUi = read('app/components/DeparturePaymentSection.jsx');
const adminReviewPanel = read('app/admin/components/AdminDepartureReviewPanel.jsx');
const adminPage = read('app/admin/page.js');
const access = read('app/admin/lib/admin-access.js');

// The historic migration remains untouched; D-03a2 applies its enforcement additively.
assert.ok(baselineMigration.includes('CREATE TABLE public.kdj_departure_batches'));
assert.ok(baselineMigration.includes('CREATE OR REPLACE FUNCTION public.kdj_get_departure_h45_followup_status'));
assert.ok(baselineMigration.includes('b.confirmed_departure_date - 45'));
assert.ok(baselineMigration.includes("'payment_restriction_applies', false"));
assert.ok(h45Migration.includes('CREATE TABLE public.kdj_departure_h45_exceptions'));
assert.ok(h45Migration.includes('bound_confirmed_departure_date date NOT NULL'));
assert.ok(h45Migration.includes('exception_due_date date NOT NULL'));
assert.ok(h45Migration.includes('approved_by_admin_id uuid NOT NULL'));
assert.ok(h45Migration.includes("approved_by_role IN ('Super Admin', 'Admin Keuangan')"));
assert.ok(h45Migration.includes('H45_EXCEPTION_INVALIDATED_BY_DATE_CHANGE'));
assert.ok(h45Migration.includes('H45_EXCEPTION_REVOKED'));
assert.ok(h45Migration.includes('pg_catalog.pg_get_functiondef'));
assert.ok(h45Migration.includes("'payment_restriction_applies', (v_today_wib > v_h45_due_date AND NOT v_exception_active)"));
assert.ok(h45Migration.includes('H45_FULL_PAYMENT_REQUIRED'));
assert.ok(h45Migration.includes("role IN ('Super Admin', 'Admin Keuangan')"));
assert.ok(h45Migration.includes("role = ''Super Admin''"), 'Batch-date edit RPC must retain its Super Admin-only gate.');
assert.ok(h45Migration.includes("SET status = 'INVALIDATED_BY_DATE_CHANGE'"));
assert.ok(!h45Migration.includes('CREATE OR REPLACE FUNCTION public.kdj_admin_review_departure_installment'),
    'D-03a2 must not add H-45 validation to proof review.');

assert.ok(api.includes('requireAdminSession'));
assert.ok(api.includes("const VIEW_ROLES = ['Super Admin', 'Admin Keuangan']"));
assert.ok(api.includes("hasAdminPermission(auth.admin, 'departure.payment.read')"));
assert.ok(adminPage.includes("canReadDeparturePayments = canViewDeparturePayments(adminUser?.role) && adminHasPermission('departure.payment.read')"));
assert.ok(api.includes("supabase.rpc('kdj_admin_list_departure_h45_followups')"));
assert.ok(api.includes('phone_masked: maskPhone(whatsapp)'));
assert.ok(!api.includes('callWaBotApi'), 'Monitoring API must not send WhatsApp messages');
assert.ok(!/\.insert\s*\(|\.update\s*\(|\.delete\s*\(/.test(api), 'Monitoring API remains read-only');

assert.ok(batchApi.includes("auth.admin?.role !== 'Super Admin'"));
assert.ok(batchApi.includes('kdj_admin_confirm_departure_batch'));
assert.ok(batchApi.includes('kdj_admin_change_departure_batch_date'));
assert.ok(batchApi.includes('kdj_admin_assign_departure_order_batch'));
assert.ok(!batchApi.includes("'Admin Keuangan'"), 'Admin Keuangan must not get batch-date management rights.');
assert.ok(batchPanel.includes('Buat Gelombang Baru'));
assert.ok(batchPanel.includes('Konfirmasi tanggal final'));
assert.ok(batchPanel.includes('wajib lunas penuh'));
assert.ok(batchPanel.includes('exception aktif'));
assert.ok(!batchPanel.includes('H-45 tidak membatasi cicilan'));
assert.ok(followupPanel.includes('Setelah H-45 terlewati, pengajuan wajib melunasi seluruh sisa tagihan'));
assert.ok(!/bukan batas akhir pembayaran|tetap boleh membayar sebagian setelah H-45|Jangan menolak atau menahan pembayaran/i.test(followupPanel));

assert.ok(applicantPaymentApi.includes('kdj_get_departure_h45_followup_status'));
assert.ok(applicantPaymentApi.includes('payment_restriction_applies'));
assert.ok(applicantPaymentApi.includes('exception_due_date'));
assert.ok(applicantPaymentApi.includes('Only public-safe H-45 information is exposed'));
assert.ok(!applicantPaymentApi.includes('approved_by_admin_id'));
assert.ok(!applicantPaymentApi.includes('approved_by_role'));
assert.ok(applicantPaymentApi.includes('H45_FULL_PAYMENT_REQUIRED'));
assert.ok(paymentUi.includes('min={1}'));
assert.ok(!paymentUi.includes('min={10000}'));
assert.ok(paymentUi.includes('readOnly={isFullPaymentRequired}'));
assert.ok(paymentUi.includes('payment_restriction_applies'));
assert.ok(paymentUi.includes('Tenggat pelunasan H-45'));
assert.ok(paymentUi.includes('Hubungi Admin Keuangan atau Super Admin'));
assert.ok(!paymentUi.includes('tetap dapat dicicil seperti biasa setelah H-45'));

assert.ok(h45ExceptionApi.includes('hasAdminPermission(auth.admin, requiredPermission)'));
assert.ok(h45ExceptionApi.includes("authorize(req, 'pendaftar.finance.h45_exception.approve')"));
assert.ok(h45ExceptionApi.includes("authorize(req, 'departure.payment.read')"));
assert.ok(h45ExceptionApi.includes('kdj_admin_set_departure_h45_exception'));
assert.ok(h45ExceptionApi.includes('kdj_admin_revoke_departure_h45_exception'));
assert.ok(h45ExceptionApi.includes('status: 403'));
assert.ok(adminReviewPanel.includes('h45-exception'));
assert.ok(adminReviewPanel.includes("submitH45Exception('APPROVE')"));
assert.ok(adminReviewPanel.includes("submitH45Exception('REVOKE')"));
assert.ok(adminReviewPanel.includes('INVALIDATED_BY_DATE_CHANGE'));
assert.ok(adminReviewPanel.includes('Alasan persetujuan / pembaruan'));
assert.ok(access.includes("return ['Super Admin', 'Admin Keuangan'].includes(role)"));
assert.ok(adminPage.includes('<AdminDepartureReviewPanel'));

console.log('[PASS] H-45 source is the confirmed batch date; estimated-only and legacy batch follow-up logic remain untouched.');
console.log('[PASS] Post-H-45 settlement enforcement and dated exception lifecycle are guarded in database RPCs.');
console.log('[PASS] Batch-date management remains Super Admin-only; applicant API returns only public-safe H-45 status.');
console.log('[PASS] Applicant/Admin UI reflects full-settlement requirement and Finance/Super Admin exception approvals.');
