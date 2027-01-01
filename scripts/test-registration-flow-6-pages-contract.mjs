import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');
const page = read('app', 'page.js');
const applicantRoute = read('app', 'api', 'pendaftar', 'route.js');
const uploadRoute = read('app', 'api', 'upload-dokumen', 'route.js');
const departureRoute = read('app', 'api', 'departure-payments', 'route.js');
const progressRoute = read('app', 'api', 'student-progress', 'route.js');
const downloadRoute = read('app', 'api', 'student-progress', '[documentId]', 'download', 'route.js');
const referralMigration = read('supabase', 'migrations', '20261228120000_kdj_referral_codes_engine_v1.sql');
const packageGateMigration = read('supabase', 'migrations', '20261228100000_kdj_registration_package_gate_v1.sql');
const h2PackageMigration = read('supabase', 'migrations', '20270101060000_kdj_h2_package_selection_custom_price_v1.sql');
const h2SelectionApi = read('app', 'api', 'departure-package-selection', 'route.js');
const h2SelectionComponent = read('app', 'components', 'H2DeparturePackageSelection.jsx');
const h3PackageSummary = read('app', 'components', 'DeparturePackageSummary.jsx');
const prd = read('docs', 'operations', 'PRD_V1.0_REGISTRATION_FLOW_6_PAGE_2026-12-31.md');
const changeControl = read('docs', 'change-control', 'CR-CIR_KDJ_REGISTRATION_FLOW_6_PAGE_v1.0_2026-12-31.md');
const traceability = read('docs', 'operations', 'PRD_V1.0_TRACEABILITY_GAP_REGISTER.md');
const departureSection = read('app', 'components', 'DeparturePaymentSection.jsx');
const financialDocumentsList = read('app', 'components', 'FinancialDocumentsList.jsx');

// Six pages are always represented in the navigation and page render branches.
assert.match(page, /WIZARD NAVIGATION \(6 HALAMAN PENDAFTARAN\)/);
for (const label of ['Data Diri', 'Pemilihan Kampus & Jurusan', 'Pembayaran Pendaftaran', 'Isi Berkas', 'Paket & Pembayaran', 'Status Keberangkatan']) {
    assert.ok(page.includes("label: '" + label + "'"), 'Missing stepper label: ' + label);
}
for (let n = 1; n <= 6; n += 1) assert.ok(page.includes('wizardStep === ' + n), 'Missing visible page ' + n);
const pageOrder = [1, 2, 3, 4, 5, 6].map((n) => page.indexOf('wizardStep === ' + n));
assert.deepEqual([...pageOrder].sort((a, b) => a - b), pageOrder, 'Rendered pages must follow the official 1-6 order.');

// H1 is a draft save only. H2 captures the package and initiates the registration invoice on first submission.
const h1Start = page.indexOf('wizardStep === 1');
const h2Start = page.indexOf('wizardStep === 2', h1Start);
const h3Start = page.indexOf('wizardStep === 3', h2Start);
const h4Start = page.indexOf('wizardStep === 4', h3Start);
const h5Start = page.indexOf('wizardStep === 5', h4Start);
const h6Start = page.indexOf('wizardStep === 6', h5Start);
const h1 = page.slice(h1Start, h2Start);
const h2 = page.slice(h2Start, h3Start);
const h3 = page.slice(h3Start, h4Start);
const h4 = page.slice(h4Start, h5Start);
const h5 = page.slice(h5Start, h6Start);
const h6 = page.slice(h6Start);
assert.match(h1, /handleSaveStep\(2\)/);
assert.doesNotMatch(h1, /handleSaveStep\('initial_payment'\)/);
assert.match(h2, /id="registration-referral-code"/);
assert.match(h2, /handleCheckReferralCode/);
assert.match(h2, /Simpan Pilihan Paket & Buat Tagihan/);
assert.match(h2, /handleSaveStep\('initial_payment'\)/);
assert.match(h2, /snapshot tagihan/);
assert.doesNotMatch(h2, /FinancialDocumentsList/, 'H2 must not duplicate the shared financial document list already shown in the profile sidebar.');

// The H2 confirmation calls the DB RPC; the DB calculates the live discount and snapshots it idempotently.
assert.match(applicantRoute, /kdj_start_registration_payment/);
assert.match(applicantRoute, /p_referral_code: is_initial_submit && !isRevisionServer \? referralCode \|\| null : null/);
assert.match(referralMigration, /registration_discount_amount_idr/);
assert.match(referralMigration, /referral_registration_discount_snapshot_idr/);
assert.match(referralMigration, /REGISTRATION_PAYMENT_REFERRAL_SNAPSHOT_IMMUTABLE/);
const existingPaymentCheck = referralMigration.indexOf('IF FOUND THEN');
const referralValidation = referralMigration.indexOf('IF NULLIF(pg_catalog.btrim(p_referral_code)');
assert.ok(existingPaymentCheck >= 0 && referralValidation > existingPaymentCheck, 'Existing payment must return before referral quota validation.');

// H3 retains registration payment status and displays server snapshots, all statuses, a 24-hour deadline and BSI destination.
assert.match(page, /PENDING_PAYMENT/);
assert.match(page, /PROOF_SUBMITTED/);
assert.match(page, /REVISION_REQUIRED/);
assert.match(page, /PAID/);
assert.match(page, /EXPIRED/);
assert.match(page, /REOPENED/);
assert.match(h3, /Batas Pembayaran 24 Jam/);
assert.match(h3, /7169735128/);
assert.match(h3, /Yayasan Generasi Cerdas Akhlakul Karimah/);
assert.match(h3, /Tarif dasar pendaftaran/);
assert.match(h3, /Potongan referral tersimpan/);
assert.doesNotMatch(h3, /FinancialDocumentsList|Invoice & Kwitansi Pendaftaran/, 'H3 must not render a duplicate invoice and receipt card.');
assert.match(h3, /href="#financial-documents-sidebar"/, 'H3 must provide a mobile shortcut to the shared document card.');
assert.match(page, /id="financial-documents-sidebar"/, 'The shared document card must be reachable by the H3 mobile shortcut.');
assert.match(page, /title="Invoice & Kwitansi Pembayaran"/, 'The profile sidebar must retain the shared payment document list.');
const sidebarStart = page.indexOf('<section id="financial-documents-sidebar"');
const sidebarEnd = page.indexOf('</section>', sidebarStart);
const studentFinancialListRenders = page.match(/<FinancialDocumentsList\b/g) || [];
assert.equal(studentFinancialListRenders.length, 1, 'The student portal must render FinancialDocumentsList exactly once.');
const financialListRenderIndex = page.indexOf('<FinancialDocumentsList');
assert.ok(sidebarStart >= 0 && sidebarEnd > sidebarStart && financialListRenderIndex > sidebarStart && financialListRenderIndex < sidebarEnd, 'The only FinancialDocumentsList render must be inside the right profile sidebar.');
assert.doesNotMatch(h1 + h2 + h3 + h4 + h5 + h6, /<FinancialDocumentsList\\b|Invoice & Kwitansi Pendaftaran/, 'No H1-H6 main-column panel may render a duplicate sidebar invoice/receipt list.');
assert.doesNotMatch(h4, /FinancialDocumentsList|Invoice & Kwitansi Pendaftaran/, 'H4 must not render a duplicate registration invoice panel.');
assert.doesNotMatch(h5, /FinancialDocumentsList|Invoice & Kwitansi/, 'H5 must keep package payment/installment controls without another financial document list.');
assert.doesNotMatch(departureSection, /FinancialDocumentsList|financialDocumentsVersion/, 'DeparturePaymentSection must not render another financial document list.');
assert.match(departureSection, /type="file"/, 'Installment proof upload must remain available.');
assert.match(departureSection, /kdj:financial-documents-updated/, 'H5 payment actions must signal the shared sidebar list to refresh.');
assert.match(financialDocumentsList, /kdj:financial-documents-updated/, 'The shared sidebar list must refresh after H5 payment actions.');
assert.match(financialDocumentsList, /fetch\(['"]\/api\/financial-documents['"]/, 'The sidebar must load the complete financial document list without a category filter.');
assert.match(financialDocumentsList, /Perbarui/, 'The shared document list must retain its refresh action.');
assert.match(financialDocumentsList, /Unduh PDF/, 'The shared document list must retain PDF downloads.');
assert.match(uploadRoute, /initial_submission_at, deadline_at/, 'The student payment payload must include the original payment deadline.');
assert.match(page, /registration_payment: data\.registration_payment \|\| null/, 'The portal must map the payment row including deadline_at into student state.');
assert.match(page, /const \[countdownNow, setCountdownNow\] = useState\(null\)/, 'The clock must use a deterministic null initial state during prerender and hydration.');
assert.match(page, /setTimeout\(\(\) => setCountdownNow\(Date\.now\(\)\), 0\)/, 'The initial clock read must be deferred to the effect.');
assert.match(page, /setInterval\(\(\) => setCountdownNow\(Date\.now\(\)\), 1000\)/, 'The clock must update every second from the effect.');
assert.match(page, /clearTimeout\(initialTimer\)[\s\S]*clearInterval\(interval\)/, 'Both clock timers must be cleaned up.');
assert.match(page, /function isMinorByBirthDate\(dateOfBirth, nowMs\)/, 'The birth-date helper must receive the effect-populated clock.');
assert.match(page, /formatToParts\(new Date\(nowMs\)\)/, 'The age helper must not read the current date during render.');
assert.doesNotMatch(page, /new Date\(\)/, 'No zero-argument Date constructor may run during prerender or render.');
assert.match(page, /isMinorByBirthDate\(formData\.tanggal_lahir, countdownNow\)/, 'Minor-consent rendering must use the deterministic clock state.');
assert.match(h3, /paymentDeadlineLabel && \['PENDING_PAYMENT', 'REVISION_REQUIRED', 'REOPENED'\]\.includes\(paymentStatus\)/, 'All active payment states must render the live 24-hour countdown.');
assert.match(h3, /paymentCountdown/, 'The live countdown must show hours, minutes, and seconds.');
assert.match(page, /timeZone: 'Asia\/Jakarta'/, 'The payment deadline must be formatted in WIB.');
assert.match(h3, /paymentStatus === 'PROOF_SUBMITTED'[\s\S]*?Timer pembayaran dijeda[\s\S]*?Batas waktu pembayaran asli/, 'Submitted proof must show its original deadline and explain that the timer is paused.');
assert.match(h3, /paymentStatus === 'EXPIRED'/, 'Expired payments must retain their explicit status without a countdown.');
assert.match(h3, /hasPaidRegistration &&/, 'Paid payments must retain their explicit paid status without a countdown.');
assert.match(uploadRoute, /base_amount_idr, discount_amount_idr, referral_code_snapshot/);
assert.match(h4, /Halaman 4 tetap tersedia, tetapi terkunci/);

// H4 remains visible but locked until PAID; the upload API repeats the gate before Storage.
assert.match(h4, /Halaman 4 tetap tersedia, tetapi terkunci/);
assert.doesNotMatch(h4, /membuat tagihan|kode referral/i, 'H4 must not instruct applicants to create the invoice or enter a referral.');
assert.match(h4, /!isAcademicLocked && hasPaidRegistration/);
assert.match(h4, /Kirim Berkas untuk Verifikasi/);
const uploadGateIndex = uploadRoute.indexOf("if (paymentRecord?.status !== 'PAID' && !isLegacyPaid)");
const uploadStorageIndex = uploadRoute.indexOf(".upload(safeObjectPath", uploadGateIndex);
assert.ok(uploadGateIndex >= 0 && uploadStorageIndex > uploadGateIndex, 'Academic payment gate must run before Storage upload.');
assert.match(uploadRoute, /REGISTRATION_PAYMENT_REQUIRED/);
assert.match(uploadRoute, /code: 'REGISTRATION_PAYMENT_REQUIRED'[\s\S]*?message: 'Berkas akademik hanya dapat diunggah setelah pembayaran pendaftaran dikonfirmasi lunas\.'[\s\S]*?\{ status: 403 \}/);

// H2 captures the required package choice; H5 is a payment/installment summary only.
assert.match(h2, /<H2DeparturePackageSelection/);
assert.match(h2SelectionComponent, /Markaz Lughah/);
assert.match(h2SelectionComponent, /Tanya Admin/);
assert.match(h2SelectionComponent, /Paket Keberangkatan \(Wajib Dipilih di H2\)/);
assert.match(h2SelectionApi, /kdj_departure_package_eligibility/);
assert.match(h2SelectionApi, /selection_current/);
assert.match(h2SelectionApi, /major_required: campus !== 'Markaz Lughah \(WISE University\)'/);
assert.match(page, /const requiredAcademicDocs = \[\s*'pasfoto', 'ijazah', 'transkrip', 'akta_kelahiran'/, 'The invoice gate must require PAS FOTO plus the three core documents.');
assert.match(page, /\.\.\.\(formData\.passport_status === 'SUDAH_ADA' \? \['paspor'\]/, 'The invoice gate must add passport only when passport status is SUDAH_ADA.');
assert.match(h2PackageMigration, /kdj_admin_maybe_issue_departure_package_invoice/);
assert.match(h2PackageMigration, /CUSTOM_PRICE_REQUIRED/);
assert.match(h2PackageMigration, /NEW\.status = 'PAID'/);
assert.match(h2PackageMigration, /REQUIRED_DOCUMENTS_NOT_APPROVED/);
assert.match(h2PackageMigration, /status_dokumen/);
assert.match(h2PackageMigration, /passport_status = 'SUDAH_ADA'/);
assert.match(h2PackageMigration, /p_selection_kind = 'JURUSAN_UMUM'/);
assert.match(h2PackageMigration, /kdj_student_save_h2_package_selection/);
assert.doesNotMatch(h5, /canAccessDeparturePackage|pendingRequiredDocs|Jurusan Umum memerlukan konsultasi/);
assert.match(h5, /<DeparturePaymentSection/);
assert.match(departureSection, /Ringkasan Paket Terpilih/);
assert.match(departureRoute, /PACKAGE_SELECTION_MOVED_TO_H2/);
assert.doesNotMatch(departureRoute, /kdj_select_departure_package|BLOCKED_UMUM_CONSULTATION/);
assert.match(packageGateMigration, /status = 'PAID'/);
assert.match(packageGateMigration, /status_dokumen = 'approved'/);
assert.match(h3PackageSummary, /Ringkasan Paket Terpilih/);
assert.match(departureSection, /Lengkapi Pilihan Paket di Halaman 2/);

// H6 is always visible; server controls downloads and the DEPARTED API transition.
assert.match(h6, /LOA, Suketmah, Visa, Tiket/);
assert.match(h6, /TRANSLATION_AND_CAMPUS_REGISTRATION/);
assert.match(h6, /WAITING_DEPARTURE/);
assert.match(h6, /DEPARTED/);
assert.match(downloadRoute, /departureOrder\?\.payment_status === 'PAID'/);
assert.match(downloadRoute, /paidAmount >= totalAmount/);
assert.match(downloadRoute, /remainingAmount <= 0/);
assert.match(downloadRoute, /total_amount_idr, paid_amount_idr, remaining_amount_idr/);
assert.match(departureSection, /paidPackageAmount >= totalPackageAmount/);
assert.match(departureSection, /remainingPackageAmount <= 0/);
assert.match(downloadRoute, /errorResponse\(403,/);
assert.match(progressRoute, /DEPARTURE_PACKAGE_NOT_FULLY_PAID/);
assert.match(progressRoute, /code: 'DEPARTURE_PACKAGE_NOT_FULLY_PAID',[\s\S]*?message: 'Transisi ke ' \+ body\.progress_status \+ ' ditolak\. Pembayaran paket harus LUNAS 100%/);
assert.match(progressRoute, /DEPARTURE_DOCUMENTS_NOT_PUBLISHED/);
assert.match(progressRoute, /\['WAITING_DEPARTURE', 'DEPARTED'\]\.includes\(body\.progress_status\)/);
assert.match(progressRoute, /code: 'DEPARTURE_DOCUMENTS_NOT_PUBLISHED',[\s\S]*?message: 'Transisi ke ' \+ body\.progress_status \+ ' ditolak\. Dokumen wajib berikut belum lengkap atau belum dipublikasikan Admin:/);
assert.match(progressRoute, /\{ status: 409 \}/);
assert.match(progressRoute, /payment_status === 'PAID'/);
for (const type of ['LOA', 'SUKETMAH', 'VISA', 'TICKET']) assert.ok(progressRoute.includes("type: '" + type + "'"), 'DEPARTED gate missing ' + type);
const departedGateIndex = progressRoute.indexOf("if (['WAITING_DEPARTURE', 'DEPARTED'].includes(body.progress_status))");
const transitionRpcIndex = progressRoute.indexOf("supabase.rpc('kdj_admin_transition_student_progress'");
assert.ok(departedGateIndex >= 0 && transitionRpcIndex > departedGateIndex, 'DEPARTED preflight must precede the transition RPC.');

// Existing accounts map to the new page without changing existing payment/status records.
assert.match(page, /paymentState === 'PAID'[\s\S]*?setWizardStep\(4\)/);
assert.match(page, /paymentState\)[\s\S]*?setWizardStep\(3\)/);
assert.match(page, /st === 'approved'[\s\S]*?setWizardStep\(data.student_progress\?\.progress_status === 'DEPARTED' \? 6 : 5\)/);
assert.match(page, /st === 'draft_berkas' \|\| st === 'rejected'[\s\S]*?setWizardStep\(2\)/);

// Current PRD addendum records the date and the six-page contract.
assert.match(prd, /2026-12-31/);
assert.match(prd, /Rp2\.000\.000/);
assert.match(prd, /Halaman 4/);
assert.match(prd, /Halaman 5/);
assert.match(prd, /DEPARTED/);
assert.match(prd, /GENERAL_PROMO/);
assert.match(prd, /Rp500\.000/);
assert.match(prd, /Rp2\.000\.000/);
assert.match(changeControl, /Dokumen PRD kanonis untuk ruang lingkup alur pendaftaran/);
assert.match(traceability, /Registration-flow six-page alignment/);
assert.match(traceability, /1 active and currently usable code/);
assert.match(traceability, /Rp500\.000/);

console.log('[PASS] Six-page navigation and H1/H2 invoice-timer boundary.');
console.log('[PASS] H3 payment/referral snapshot, statuses, 24-hour deadline and BSI account.');
console.log('[PASS] H4 pre-PAID lock plus matching server-side upload gate.');
console.log('[PASS] H5 visible checklist and server-side package-selection gate.');
console.log('[PASS] H6 published-document download gate and DEPARTED hard-block.');
console.log('[PASS] Existing draft/payment/Approved/DEPARTED applicant landing compatibility.');
console.log('[PASS] Canonical in-repository PRD and dated change-control reference are aligned to the Production-read-only referral evidence.');
