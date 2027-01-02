import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');
const migration = read('supabase', 'migrations', '20270101060000_kdj_h2_package_selection_custom_price_v1.sql');
const financialMigration = read('supabase', 'migrations', '20261125040000_kdj_financial_documents_v1.sql');
const h2Route = read('app', 'api', 'departure-package-selection', 'route.js');
const studentRoute = read('app', 'api', 'pendaftar', 'route.js');
const h2Component = read('app', 'components', 'H2DeparturePackageSelection.jsx');
const h3Summary = read('app', 'components', 'DeparturePackageSummary.jsx');
const h5 = read('app', 'components', 'DeparturePaymentSection.jsx');
const departureRoute = read('app', 'api', 'departure-payments', 'route.js');
const page = read('app', 'page.js');
const adminPage = read('app', 'admin', 'page.js');
const adminApplicantRoute = read('app', 'api', 'admin', 'pendaftar', 'route.js');
const priceRoute = read('app', 'api', 'admin', 'departure-package-price', 'route.js');
const pricePanel = read('app', 'admin', 'components', 'AdminGeneralPackagePricePanel.jsx');
const financialDocumentsPanel = read('app', 'admin', 'components', 'AdminFinancialDocumentsPanel.jsx');
const referralRoute = read('app', 'api', 'referral-codes', 'validate', 'route.js');
const referralAdminRoute = read('app', 'api', 'admin', 'referral-codes', 'route.js');
const referralPanel = read('app', 'admin', 'components', 'AdminReferralCodesPanel.jsx');
const changePackageRoute = read('app', 'api', 'admin', 'departure-payments', 'change-package', 'route.js');
const pricingHelper = read('lib', 'h2-package-pricing.mjs');

assert.match(migration, /^-- H2 package selection[\s\S]*BEGIN;/);
assert.match(migration, /ALTER TABLE public\.referral_codes[\s\S]*ADD COLUMN IF NOT EXISTS target_scope/);
for (const value of ['REGISTRATION_ONLY', 'DEPARTURE_ONLY', 'BOTH', 'FIXED', 'PERCENT', 'ALL', 'PLATINUM_ONLY']) {
  assert.ok(migration.includes(value), 'Missing referral scope/type: ' + value);
}
assert.match(migration, /CASE WHEN platinum_extra_discount_amount_idr > 0 THEN 'PLATINUM_ONLY' ELSE 'ALL' END/);
assert.match(migration, /WHEN registration_discount_amount_idr > 0 AND platinum_extra_discount_amount_idr > 0 THEN 'BOTH'/);
assert.match(migration, /WHEN platinum_extra_discount_amount_idr > 0 THEN 'DEPARTURE_ONLY'/);
assert.match(migration, /ELSE 'REGISTRATION_ONLY'/);
assert.match(migration, /registration_discount_value <= 100/);
assert.match(migration, /departure_discount_value <= 100/);
assert.match(migration, /kdj_sync_legacy_referral_configuration/);
assert.match(migration, /kdj_admin_update_referral_code_scopes/);
assert.match(migration, /INSERT INTO public\.kdj_referral_code_events/);

const selectionRpc = migration.match(/CREATE OR REPLACE FUNCTION public\.kdj_student_save_h2_package_selection[\s\S]*?\$function\$;/)?.[0] || '';
assert.ok(selectionRpc, 'H2 package-selection RPC must exist.');
assert.match(selectionRpc, /REFERRAL_CODE_QUOTA_EXHAUSTED/);
assert.match(selectionRpc, /valid_from/);
assert.match(selectionRpc, /valid_until/);
assert.match(selectionRpc, /kdj_is_departure_package_eligible/);
assert.match(selectionRpc, /p_selection_kind = 'JURUSAN_UMUM'/);
assert.match(selectionRpc, /v_student\.pilihan_kampus <> 'Markaz Lughah \(WISE University\)'/);
assert.doesNotMatch(selectionRpc, /quota_used\s*=\s*quota_used\s*\+\s*1/);
assert.match(selectionRpc, /referral_discount_value_snapshot/);
assert.match(selectionRpc, /custom_price_set_by_admin_id/);

const paymentSnapshotPatch = migration.match(/DO \$patch_registration_payment_h2_referral\$[\s\S]*?\$patch_registration_payment_h2_referral\$;/)?.[0] || '';
assert.ok(paymentSnapshotPatch, 'Registration invoice must consume H2 referral snapshot.');
assert.match(paymentSnapshotPatch, /REFERRAL_CODE_QUOTA_EXHAUSTED/);
assert.match(paymentSnapshotPatch, /registration_discount_amount_snapshot_idr/);
assert.match(paymentSnapshotPatch, /quota_used = quota_used \+ 1/);

const dollar = String.fromCharCode(36);
function getPatch(name) {
  const open = 'DO ' + dollar + name + dollar;
  const close = dollar + name + dollar + ';';
  const start = migration.indexOf(open);
  const end = migration.indexOf(close, start);
  assert.ok(start >= 0 && end > start, 'Missing normalized patch block: ' + name);
  return migration.slice(start, end + close.length);
}
function getAnchor(patch, variable, tag) {
  const open = '  ' + variable + ' text := ' + dollar + tag + dollar;
  const close = dollar + tag + dollar + ';';
  const start = patch.indexOf(open);
  const end = patch.indexOf(close, start + open.length);
  assert.ok(start >= 0 && end > start, 'Missing anchor ' + variable);
  return patch.slice(start + open.length, end);
}
const anchorPatchSpecs = [
  ['patch_registration_referral_scope', ['v_old', 'v_new']],
  ['patch_registration_markaz_major', ['v_old', 'v_new', 'v_live']],
  ['patch_registration_payment_h2_referral', ['v_old_decl', 'v_new_decl', 'v_old', 'v_new']],
  ['patch_general_package_change', ['v_old_validation', 'v_new_validation', 'v_old_order', 'v_new_order']],
  ['patch_package_invoice_null_idempotency', ['v_old', 'v_new']],
  ['patch_general_to_regular_order_snapshot', ['v_old', 'v_new', 'v_old_return', 'v_new_return']]
];
for (const [name, variables] of anchorPatchSpecs) {
  const patch = getPatch(name);
  const fnNorm = "  v_definition := pg_catalog.replace(pg_catalog.replace(v_definition, E'\\r\\n', E'\\n'), E'\\r', E'\\n');";
  assert.ok(patch.includes(fnNorm), 'Missing CRLF normalization for function definition: ' + name);
  for (const variable of variables) {
    const expected = "  " + variable + " := pg_catalog.replace(pg_catalog.replace(" + variable + ", E'\\r\\n', E'\\n'), E'\\r', E'\\n');";
    assert.ok(patch.includes(expected), 'Missing CRLF normalization for ' + variable + ' in ' + name);
  }
}
const markazPatch = getPatch('patch_registration_markaz_major');
assert.ok(markazPatch.includes("NULLIF(pg_catalog.btrim(v_pendaftar.pilihan_jurusan), '') IS NULL\n       AND v_pendaftar.pilihan_kampus <> 'Markaz Lughah (WISE University)'"), 'Live Markaz-order no-op anchor must be accepted.');
assert.ok(markazPatch.includes("AND pg_catalog.strpos(v_definition, v_live) = 0 THEN"), 'Live Markaz-order fallback must be idempotent.');
const paymentPatch = getPatch('patch_registration_payment_h2_referral');
assert.ok(paymentPatch.includes("v_invoice_ref text;\n$decl_old$ || E'    \\n' || $decl_old$    v_inserted boolean := false;"), 'Exact live payment declaration, including four-space blank line, must anchor.');
assert.ok(paymentPatch.includes("v_inserted boolean := false;\n    v_h2_selection public.kdj_departure_package_selections%ROWTYPE;"), 'H2 selection declaration must follow v_inserted.');
assert.ok(paymentPatch.includes('v_h2_selection public.kdj_departure_package_selections%ROWTYPE;'), 'H2 selection declaration must be injected.');
const packagePatch = getPatch('patch_general_package_change');
assert.ok((packagePatch.match(/PACKAGE_CHANGE_ORDER_NOT_ACTIVE/g) || []).length >= 2, 'Both package-change order anchors must retain the ACTIVE guard.');
const snapshotPatch = getPatch('patch_general_to_regular_order_snapshot');
const snapshotNew = getAnchor(snapshotPatch, 'v_new', 'new');
assert.equal((snapshotNew.match(/base_amount_idr = v_base_amount_idr/g) || []).length, 1, 'Do not duplicate live base amount assignment.');
assert.equal((snapshotNew.match(/discount_amount_idr = v_discount_amount_idr/g) || []).length, 1, 'Do not duplicate live discount assignment.');
assert.ok(snapshotNew.includes("package_kind = 'REGULAR'") && snapshotNew.includes('package_name_snapshot = v_package.name'), 'Regular kind and package-name snapshot are required.');
assert.ok(snapshotPatch.includes('RETURNING * INTO v_order;\n\n    UPDATE public.kdj_departure_package_selections'), 'Return anchor must remain exact and precede H2 selection synchronization.');

assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.kdj_departure_package_selections/);
assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.kdj_departure_package_price_events/);
assert.match(migration, /selection_kind text NOT NULL CHECK \(selection_kind IN \('REGULAR', 'JURUSAN_UMUM'\)\)/);
assert.match(migration, /custom_price_idr integer CHECK \(custom_price_idr IS NULL OR custom_price_idr > 0\)/);
assert.match(migration, /previous_custom_price_idr integer/);
assert.match(migration, /new_custom_price_idr integer NOT NULL CHECK \(new_custom_price_idr > 0\)/);
assert.match(migration, /ALTER TABLE public\.kdj_departure_orders\s+ALTER COLUMN package_id DROP NOT NULL/);
assert.match(migration, /package_kind = 'REGULAR' AND package_id IS NOT NULL/);
assert.match(migration, /package_kind = 'JURUSAN_UMUM' AND package_id IS NULL/);
assert.match(migration, /package_name_snapshot = package_name/);
assert.match(migration, /ALTER TABLE public\.refund_requests\s+ALTER COLUMN source_package_id DROP NOT NULL/);
assert.match(migration, /IS NOT DISTINCT FROM v_order\.package_id/);
assert.match(migration, /source_package_id/);

for (const table of ['kdj_departure_package_selections', 'kdj_departure_package_price_events']) {
  assert.match(migration, new RegExp('ALTER TABLE public\\.' + table + ' ENABLE ROW LEVEL SECURITY'));
  assert.match(migration, new RegExp('REVOKE ALL ON TABLE public\\.' + table + ' FROM PUBLIC, anon, authenticated, service_role'));
  assert.match(migration, new RegExp('GRANT SELECT ON TABLE public\\.' + table + ' TO service_role'));
}
assert.doesNotMatch(migration, /CREATE POLICY[^;]+kdj_departure_package_(selections|price_events)/i);
for (const functionName of [
  'kdj_student_save_h2_package_selection',
  'kdj_admin_set_departure_custom_price',
  'kdj_admin_maybe_issue_departure_package_invoice',
  'kdj_admin_update_referral_code_scopes'
]) {
  const functionStart = migration.indexOf('CREATE OR REPLACE FUNCTION public.' + functionName);
  assert.ok(functionStart >= 0, 'Missing RPC: ' + functionName);
  const functionBody = migration.slice(functionStart, migration.indexOf('$function$;', functionStart) + 11);
  assert.match(functionBody, /SECURITY DEFINER/);
  assert.match(functionBody, /SET search_path = ''/);
  assert.match(migration, new RegExp('REVOKE ALL ON FUNCTION public\\.' + functionName + '\\('));
  assert.match(migration, new RegExp('GRANT EXECUTE ON FUNCTION public\\.' + functionName + '\\('));
}
assert.match(migration, /kdj_admin_maybe_issue_departure_package_invoice\(p_pendaftar_id\)/);
assert.match(migration, /AFTER UPDATE OF status ON public\.kdj_registration_payments/);
assert.match(migration, /NEW\.status = 'PAID'/);
assert.match(migration, /CUSTOM_PRICE_REQUIRED/);
assert.match(migration, /PACKAGE_SELECTED/);
assert.match(financialMigration, /kdj_create_financial_document/);
assert.match(financialMigration, /source_key/);
assert.match(financialMigration, /INV\/KDJ\/|document_number/);
assert.match(migration, /kdj_admin_change_departure_package/);
assert.match(migration, /package_kind = 'REGULAR'/);
assert.match(migration, /UPDATE public\.kdj_departure_package_selections/);
assert.match(migration, /kdj_resolve_departure_package_net_price/);

assert.match(h2Route, /from\('kdj_departure_package_selections'\)/);
assert.match(h2Route, /from\('kdj_departure_orders'\)/);
assert.match(h2Route, /package_name_snapshot \|\| order\.package_name/);
assert.match(h2Route, /is_general_major/);
assert.match(h2Route, /major_required: campus !== 'Markaz Lughah \(WISE University\)'/);
assert.match(studentRoute, /kdj_student_save_h2_package_selection/);
assert.match(studentRoute, /kdj_admin_maybe_issue_departure_package_invoice/);
assert.match(studentRoute, /H2_PACKAGE_SELECTION_REQUIRED/);
assert.match(h2Component, /Tanya Admin/);
assert.match(h2Component, /Markaz Lughah/);
assert.match(h2Component, /Paket Keberangkatan \(Wajib Dipilih di H2\)/);
assert.match(h3Summary, /Ringkasan Paket Terpilih/);
assert.match(page, /<H2DeparturePackageSelection/);
assert.match(page, /<DeparturePackageSummary/);
assert.match(page, /onChangePackage=\{\(\) => setWizardStep\(2\)\}/);
assert.doesNotMatch(page.slice(page.indexOf('wizardStep === 5'), page.indexOf('wizardStep === 6')), /canAccessDeparturePackage|pendingRequiredDocs/);
assert.match(h5, /Lengkapi Pilihan Paket di Halaman 2/);
assert.match(h5, /Ganti Paket/);
assert.match(h5, /packageChangeLocked/);
assert.match(departureRoute, /PACKAGE_SELECTION_MOVED_TO_H2/);
assert.match(changePackageRoute, /body\.expected_package_id === null \? null/);
assert.match(changePackageRoute, /expectedPackageId !== null && \(!expectedPackageId/);

assert.match(priceRoute, /new Set\(\['Super Admin', 'Admin Keuangan'\]\)/);
assert.match(priceRoute, /from\('kdj_departure_package_price_events'\)/);
assert.match(priceRoute, /select\('id, previous_custom_price_idr, new_custom_price_idr, created_at'\)/);
assert.match(priceRoute, /order\('created_at', \{ ascending: false \}\)[\s\S]*?limit\(50\)/);
assert.match(priceRoute, /price_history: priceHistoryResult\.data \|\| \[\]/);
assert.match(priceRoute, /status: 403/);
assert.match(priceRoute, /Number\.isSafeInteger\(price\)/);
assert.match(priceRoute, /kdj_admin_set_departure_custom_price/);
assert.match(pricePanel, /Harga Paket Khusus \(Jurusan Umum\)/);
assert.match(pricePanel, /Simpan Harga/);
assert.match(pricePanel, /Harga mengikuti paket reguler/);
assert.match(pricePanel, /state\.locked/);
assert.match(pricePanel, /calculateReferralDepartureDiscount/);
assert.match(pricePanel, /Riwayat Perubahan Harga/);
assert.match(pricePanel, /state\?\.price_history/);
assert.match(pricePanel, /new_custom_price_idr/);
assert.match(pricePanel, /new CustomEvent\('kdj:financial-documents-updated', \{ detail: \{ pendaftarId \} \}\)/);
assert.match(financialDocumentsPanel, /useEffect\(\(\) => \{[\s\S]*?addEventListener\('kdj:financial-documents-updated'/);
assert.match(financialDocumentsPanel, /removeEventListener\('kdj:financial-documents-updated'/);
assert.match(financialDocumentsPanel, /updatedPendaftarId[\s\S]*?String\(updatedPendaftarId\) !== String\(pendaftarId\)/);
const pembayarPanel = adminPage.slice(adminPage.indexOf("id=\"applicant-detail-panel-pembayaran\""), adminPage.indexOf("id=\"applicant-detail-panel-paket-progres\""));
assert.match(pembayarPanel, /pendaftar\.finance\.read/);
assert.match(pembayarPanel, /pendaftar\.registration_payment\.review/);
assert.match(pembayarPanel, /\['Super Admin', 'Admin Keuangan'\]/);
assert.match(pembayarPanel, /AdminGeneralPackagePricePanel/);
assert.match(adminApplicantRoute, /kdj_admin_maybe_issue_departure_package_invoice/);

assert.match(referralRoute, /target_scope/);
assert.match(referralRoute, /registration_discount_type/);
assert.match(referralRoute, /departure_discount_apply_to/);
assert.match(referralAdminRoute, /kdj_admin_update_referral_code_scopes/);
assert.match(referralPanel, /REGISTRATION_ONLY/);
assert.match(referralPanel, /DEPARTURE_ONLY/);
assert.match(referralPanel, /PERCENT/);
assert.match(pricingHelper, /calculateReferralDepartureDiscount/);
assert.match(pricingHelper, /PLATINUM_ONLY/);

assert.doesNotMatch(migration, /DROP\s+COLUMN|DROP\s+TABLE|TRUNCATE|DELETE\s+FROM/i);
assert.match(migration, /BEGIN;/);
assert.match(migration, /COMMIT;/);
console.log('[PASS] H2 selection, referral snapshots/quota, Jurusan Umum pricing, invoice triggers, NULL package downstream, and security contracts.');
