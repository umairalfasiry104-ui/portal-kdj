import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');

const migration = read('supabase', 'migrations', '20261228120000_kdj_referral_codes_engine_v1.sql');
const adminRoute = read('app', 'api', 'admin', 'referral-codes', 'route.js');
const validateRoute = read('app', 'api', 'referral-codes', 'validate', 'route.js');
const applicantRoute = read('app', 'api', 'pendaftar', 'route.js');
const departureRoute = read('app', 'api', 'departure-payments', 'route.js');
const applicantPage = read('app', 'page.js');
const departureSection = read('app', 'components', 'DeparturePaymentSection.jsx');
const panel = read('app', 'admin', 'components', 'AdminReferralCodesPanel.jsx');
const adminPage = read('app', 'admin', 'page.js');
const pdfModule = read('lib', 'financial-document-pdf.mjs');
const financialDocumentsRoute = read('app', 'api', 'financial-documents', 'route.js');
const customerDocuments = read('app', 'components', 'FinancialDocumentsList.jsx');
const adminDocuments = read('app', 'admin', 'components', 'AdminFinancialDocumentsPanel.jsx');
const monthlyKnowledgeRoute = read('app', 'api', 'admin', 'monthly-knowledge', 'route.js');

assert.match(migration, /CREATE TABLE public\.referral_codes/);
assert.match(migration, /code_type text NOT NULL DEFAULT 'GENERAL_PROMO'/);
assert.match(migration, /CHECK \(code_type = 'GENERAL_PROMO'\)/);
assert.match(migration, /registration_discount_amount_idr integer NOT NULL DEFAULT 500000/);
assert.match(migration, /platinum_extra_discount_amount_idr integer NOT NULL DEFAULT 2000000/);
assert.match(migration, /registration_discount_amount_idr >= 0 AND registration_discount_amount_idr < 2000000/);
assert.match(migration, /quota_limit integer CHECK \(quota_limit IS NULL OR quota_limit > 0\)/);
assert.match(migration, /quota_used integer NOT NULL DEFAULT 0 CHECK \(quota_used >= 0\)/);
assert.match(migration, /referral_codes_quota_guard_check/);
assert.match(migration, /pg_catalog\.upper\(pg_catalog\.btrim\(code\)\)/);
assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /REVOKE ALL ON TABLE public\.referral_codes FROM PUBLIC, anon, authenticated/);
assert.match(migration, /kdj_referral_code_events/);
assert.match(migration, /kdj_admin_upsert_referral_code/);
assert.match(migration, /REFERRAL_CODE_SUPER_ADMIN_REQUIRED/);

assert.match(migration, /ADD COLUMN is_platinum boolean NOT NULL DEFAULT false/);
assert.match(migration, /WHERE id IN \('PLATINUM_SYARIAH', 'PLATINUM_EKONOMI'\)/);
assert.doesNotMatch(migration, /INSERT INTO public\.kdj_departure_packages/i);
assert.doesNotMatch(migration, /CREATE TABLE public\.kdj_departure_packages/i);

for (const column of [
    'base_amount_idr',
    'discount_amount_idr',
    'referral_code_id',
    'referral_code_snapshot',
    'referral_code_type_snapshot',
    'referral_registration_discount_snapshot_idr',
    'referral_platinum_extra_discount_snapshot_idr'
]) {
    assert.ok(migration.includes(column), 'Snapshot column must be present: ' + column);
}
assert.match(migration, /REGISTRATION_PAYMENT_REFERRAL_SNAPSHOT_IMMUTABLE/);
assert.match(migration, /REFERRAL_CODE_INVALID/);
assert.match(migration, /REFERRAL_CODE_INACTIVE/);
assert.match(migration, /REFERRAL_CODE_EXPIRED/);
assert.match(migration, /REFERRAL_CODE_QUOTA_EXHAUSTED/);
assert.match(migration, /FOR UPDATE/);
assert.match(migration, /quota_used = quota_used \+ 1/);
assert.match(migration, /kdj_resolve_departure_package_net_price/);
assert.match(migration, /referral_platinum_extra_discount_snapshot_idr/);
assert.match(migration, /kdj_select_departure_package/);
assert.match(migration, /kdj_admin_change_departure_package/);
assert.match(migration, /REFERRAL_PLATINUM_DISCOUNT_CONFIGURATION_INVALID/);
assert.match(migration, /guard_registration_payment_reopen_snapshot/);

const resolverPatch = migration.match(/DO \$patch_package_price_resolver\$[\s\S]*?\$patch_package_price_resolver\$;/)?.[0] || '';
assert.ok(resolverPatch, 'Snapshot-based package price resolver must be defined.');
assert.match(resolverPatch, /FROM public\.kdj_registration_payments AS payment/);
assert.doesNotMatch(resolverPatch, /FROM public\.referral_codes/);

assert.doesNotMatch(migration, /CREATE\s+TABLE\s+public\.(invoices|payment_transactions|receipts|referral_redemptions)/i);

assert.match(adminRoute, /auth\.admin\?\.role !== 'Super Admin'/);
assert.match(adminRoute, /status: 403/);
assert.match(adminRoute, /kdj_admin_upsert_referral_code/);
assert.match(adminRoute, /export async function GET/);
assert.match(adminRoute, /export async function POST/);
assert.match(adminRoute, /export async function PATCH/);

assert.match(validateRoute, /checkSharedRateLimit/);
assert.match(validateRoute, /registration_discount_amount_idr/);
assert.match(validateRoute, /platinum_extra_discount_amount_idr/);
assert.match(validateRoute, /valid:\s*true/);
assert.doesNotMatch(validateRoute, /quota_limit:\s*referral|quota_used:\s*referral/);

assert.match(applicantRoute, /referral_code/);
assert.match(applicantRoute, /p_referral_code/);
assert.match(applicantRoute, /REFERRAL_CODE_QUOTA_EXHAUSTED/);
assert.match(applicantPage, /handleCheckReferralCode/);
assert.match(applicantPage, /api\/referral-codes\/validate/);
assert.match(applicantPage, /Cek Kode/);
assert.match(applicantPage, /Potongan tambahan paket Platinum/);
assert.match(applicantPage, /referral_code: isInitialSubmit/);

assert.match(departureRoute, /is_platinum/);
assert.match(departureRoute, /referral_platinum_extra_discount_snapshot_idr/);
assert.match(departureRoute, /estimated_base_amount_idr/);
assert.match(departureRoute, /estimated_discount_amount_idr/);
assert.match(departureRoute, /estimated_net_amount_idr/);
assert.match(departureSection, /Ringkasan Paket Terpilih/);
assert.match(departureSection, /base_amount_idr|custom_price_idr/);
assert.match(departureSection, /departure_discount_amount_idr/);
assert.match(departureSection, /total_amount_idr/);
assert.match(departureSection, /Ganti Paket/);

assert.match(panel, /registration_discount_amount_idr/);
assert.match(panel, /platinum_extra_discount_amount_idr/);
assert.match(panel, /quota_limit/);
assert.match(panel, /quota_used/);
assert.match(panel, /type="month"/);
assert.match(panel, /TOGGLE_ACTIVE/);
assert.match(adminPage, /AdminReferralCodesPanel/);
assert.match(adminPage, /activeTab === 'referral-codes' && adminUser\.role === 'Super Admin'/);

assert.match(pdfModule, /drawDeductionRow/);
assert.match(pdfModule, /resolveDocumentDeduction/);
assert.match(pdfModule, /package_base_amount_idr/);
assert.match(pdfModule, /package_discount_amount_idr/);
assert.match(pdfModule, /package_referral_code_snapshot/);
assert.match(pdfModule, /package_net_amount_idr/);
assert.match(pdfModule, /base_amount_idr/);
assert.match(pdfModule, /discount_amount_idr/);
assert.match(pdfModule, /referral_code_snapshot/);
assert.match(pdfModule, /referral_registration_discount_snapshot_idr/);
assert.doesNotMatch(pdfModule, /referral_platinum_extra_discount_snapshot_idr/, 'Potential Platinum discount must not be rendered as a registration-fee deduction.');
assert.match(pdfModule, /net_amount_idr/);
assert.match(pdfModule, /Potongan Referral/);
assert.match(pdfModule, /Potongan Platinum/);
assert.match(financialDocumentsRoute, /document_type, document_number, amount_idr/);
assert.doesNotMatch(financialDocumentsRoute, /document_snapshot|discount_summary/, 'Document listing endpoint intentionally omits immutable financial snapshots.');

// Monthly knowledge discount remains descriptive metadata and is never composed into checkout pricing.
assert.doesNotMatch(migration, /kdj_monthly_knowledge/);
assert.doesNotMatch(applicantRoute, /kdj_monthly_knowledge/);
assert.doesNotMatch(monthlyKnowledgeRoute, /kdj_start_registration_payment|referral_codes/);

console.log('[PASS] GENERAL_PROMO schema/defaults, normalization, quota constraints, RLS and management audit.');
console.log('[PASS] Registration fee snapshots, immutable retry/reopen semantics, fail-loud errors and snapshot-only Platinum pricing.');
console.log('[PASS] Only Super Admin can manage referral codes; public validation is rate-limited and returns safe fields.');
console.log('[PASS] Applicant form, package preview, Super Admin panel, financial-document list and PDF contracts.');
console.log('[PASS] No duplicated financial ledgers, no package-master CRUD/new Platinum package, and no monthly-knowledge discount stacking.');
