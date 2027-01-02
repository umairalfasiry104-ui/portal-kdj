import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// All scanned source files are LF-normalized before assertions (LF-normalized contract).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');

const adminPage = read('app', 'admin', 'page.js');
const listApi = read('app', 'api', 'admin', 'pendaftar', 'route.js');
const deleteApi = read('app', 'api', 'admin', 'pendaftar', '[pendaftarId]', 'manual-delete', 'route.js');
const archiveApi = read('app', 'api', 'admin', 'pendaftar', '[pendaftarId]', 'archive', 'route.js');
const paymentReviewApi = read('app', 'api', 'admin', 'pendaftar', 'payment-review', 'route.js');
const portal = read('app', 'page.js');
const applicantApi = read('app', 'api', 'pendaftar', 'route.js');
const uploadApi = read('app', 'api', 'upload-dokumen', 'route.js');
const adminPassportUploadApi = read('app', 'api', 'admin', 'pendaftar', '[pendaftarId]', 'dokumen', 'route.js');
const testSource = read('scripts', 'test-superadmin-manual-delete-archive-ui-contract.mjs');
assert.match(listApi, /\.is\('archived_at', null\)/);
assert.match(listApi, /has_financial_record/);
const helper = await import(pathToFileURL(path.join(root, 'lib', 'pendaftar-completeness.js')).href);

const sidebarStart = adminPage.indexOf('const sidebarNavGroups = [');
const sidebarEnd = adminPage.indexOf('const dataPendaftarCount', sidebarStart);
assert.ok(sidebarStart >= 0 && sidebarEnd > sidebarStart);
const sidebar = adminPage.slice(sidebarStart, sidebarEnd);
const dataTabIndex = sidebar.indexOf("id: 'pendaftar'");
const leadsTabIndex = sidebar.indexOf("id: 'leads-incomplete'");
assert.ok(dataTabIndex >= 0 && leadsTabIndex > dataTabIndex, 'Leads tab must sit directly below Data Pendaftar');
assert.ok(sidebar.includes("title: 'Operasional'"));
assert.ok(sidebar.includes("label: 'Leads login & belum lengkap'"));
assert.match(sidebar, /adminUser\?\.role === 'Super Admin' \? \[\{ id: 'lead-retention'/);
assert.match(adminPage, /activeTab === 'lead-retention' && adminUser\.role === 'Super Admin' && <AdminLeadRetentionPanel \/>/);
assert.ok(sidebar.includes("icon: 'userSearch'"));
assert.match(adminPage, /userSearch:\s*<><circle/);
assert.match(adminPage, /stroke="currentColor"/);
assert.match(sidebar, /count: pendaftarList\.filter\(\(item\) => !isCompleteCalonMahasiswa\(item, item\.has_financial_record\)\)\.length/);
assert.match(sidebar, /count: pendaftarList\.filter\(\(item\) => isCompleteCalonMahasiswa\(item, item\.has_financial_record\)\)\.length/);

const partitionBlock = adminPage.slice(
  adminPage.indexOf('const dataPendaftarCount'),
  adminPage.indexOf('const handleNavigateTab')
);
assert.match(partitionBlock, /isCompleteCalonMahasiswa\(item, item\.has_financial_record\)/);
assert.match(partitionBlock, /pendaftarList\.length - dataPendaftarCount/);
assert.match(partitionBlock, /label: 'Total akun aktif', value: pendaftarList\.length/);
assert.match(adminPage, /Pengecualian · Ada Transaksi/);
assert.match(adminPage, /!item\.biodata_complete && item\.has_financial_record/);

assert.ok(adminPage.includes('role="tablist" aria-label="Navigasi detail pendaftar"'));
for (const label of ['Data Diri', 'Kampus & Jurusan', 'Pembayaran', 'Berkas', 'Paket & Progres']) {
  assert.ok(adminPage.includes("label: '" + label + "'"), 'Missing applicant detail tab: ' + label);
}
assert.ok(adminPage.includes("setActiveApplicantDetailTab('data-diri')"), 'Applicant selection must reset the active detail tab.');
assert.ok(adminPage.includes("selectedUser.passport_status === 'BELUM_ADA'"), 'Admin passport upload card must require exact BELUM_ADA status.');
assert.ok(adminPage.includes("adminHasPermission('dokumen.academic.review')"));
assert.match(adminPassportUploadApi, /ALLOWED_ADMIN_UPLOAD_ROLES\.has\(auth\.admin\?\.role\)/);
assert.match(adminPassportUploadApi, /hasAdminPermission\(auth\.admin, 'dokumen\.academic\.review'\)/);
assert.ok(!adminPage.includes('Alasan verifikasi atau penolakan (wajib'), 'Payment verification card must not have the hanging reason textarea.');
assert.ok(adminPage.includes('Pembayaran disetujui Admin'), 'Approval must send the required default audit reason.');
assert.ok(adminPage.includes('showPaymentRejectModal'), 'Payment rejection reason must be collected in a dialog.');
assert.ok(adminPage.includes('Alasan revisi (minimal 3 karakter)'));
assert.ok(paymentReviewApi.includes('referral_code_snapshot'), 'Referral snapshot must be exposed only through the existing permission-gated payment review endpoint.');
assert.ok(paymentReviewApi.includes('reason.trim().length < 3'), 'Payment review API must retain its minimum audit reason validation.');
assert.ok(adminPage.includes('akun dalam kategori ini ·'));
assert.ok(!adminPage.includes('akun dalam kategori ini ' + String.fromCharCode(92) + 'u00b7'));

const detailStart = adminPage.indexOf('<span className="text-[10px] font-extrabold uppercase tracking-wide text-slate-500">Email akun</span>');
const detailEnd = adminPage.indexOf('{/* DATA LENGKAP PENDAFTAR - READ ONLY */}', detailStart);
assert.ok(detailStart >= 0 && detailEnd > detailStart);
const detailActions = adminPage.slice(detailStart, detailEnd);
assert.match(detailActions, /adminUser\?\.role === 'Super Admin'/);
assert.match(detailActions, /openEmailChangeModal/);
assert.match(detailActions, /'Ubah Email' : 'Tautkan Email'/);
assert.match(detailActions, /openManualArchiveModal/);
assert.match(detailActions, /openManualDeleteModal/);
assert.match(detailActions, /onClick=\{openManualArchiveModal\}/);
assert.match(detailActions, /onClick=\{openManualDeleteModal\}/);

assert.match(adminPage, /fetch\('\/api\/admin\/pendaftar\/' \+ encodeURIComponent\(selectedUser\.id\) \+ '\/manual-delete', \{ cache: 'no-store' \}\)/);
assert.match(adminPage, /PRE-CHECK · LAYAK/);
assert.match(adminPage, /PRE-CHECK · BLOCKED/);
assert.match(adminPage, /Tabel ringkas data yang ikut dihapus/);
assert.match(adminPage, /<table className="w-full text-left text-\[11px\]">/);
assert.match(adminPage, /setIncludeWaSchedules\(false\)/);
assert.match(adminPage, /checked=\{includeWaSchedules\}/);
assert.match(adminPage, /include_wa_schedules: includeWaSchedules/);
assert.match(adminPage, /HAPUS PERMANEN/);
assert.match(adminPage, /Pindah ke Arsipkan/);
assert.match(adminPage, /\/admin\/arsip/);
assert.match(adminPage, /Alasan \(10–500 karakter\)/);
assert.match(adminPage, /Alasan pengarsipan \(10–500 karakter\)/);
assert.match(adminPage, /setSelectedUser\(null\);\s*setShowPendaftarDetail\(false\);/);
assert.match(adminPage, /const handleNavigateTab = \(tab\) => \{[\s\S]*?setSelectedUser\(null\);[\s\S]*?setShowPendaftarDetail\(false\);/);

assert.match(deleteApi, /export async function GET/);
assert.match(deleteApi, /kdj_admin_preview_manual_delete_pendaftar/);
assert.match(deleteApi, /export async function POST/);
assert.match(deleteApi, /kdj_admin_manual_delete_pendaftar/);
assert.ok(deleteApi.indexOf("await supabase.rpc('kdj_admin_manual_delete_pendaftar'") < deleteApi.indexOf('supabase.storage.from(bucket).remove'));
assert.equal(deleteApi.includes('storage_targets:'), false);
assert.match(archiveApi, /kdj_admin_manual_archive_pendaftar/);
assert.doesNotMatch(deleteApi + archiveApi, /export\s+const\s+runtime/);

const complete = {
  nama_lengkap: 'Calon', email: 'calon@example.com', tempat_lahir: 'Salatiga',
  tanggal_lahir: '2003-01-01', jenis_kelamin: 'Laki-laki',
  nama_orang_tua_wali: 'Wali', no_wa_orang_tua_wali: '+6281234567890',
  alamat_lengkap: 'Jalan Contoh 1', asal_sekolah: 'MA Contoh', tahun_lulus: '2021',
  pilihan_kampus: 'University of Jordan', pilihan_jurusan: 'Fiqh',
  passport_status: 'BELUM_ADA', is_minor: false, parent_consent_granted: false
};
const incomplete = { ...complete, asal_sekolah: '' };
assert.equal(helper.isCalonMahasiswaBiodataComplete(complete), true);
assert.equal(helper.isCompleteCalonMahasiswa(complete, false), true);
assert.equal(helper.isCompleteCalonMahasiswa(incomplete, false), false);
assert.equal(helper.isCompleteCalonMahasiswa(incomplete, true), true);

// Thirteen-stage admin filter, badges and list-layout regression checks.
assert.equal(helper.CANONICAL_PENDAFTAR_STATUSES.length, 13);
assert.deepEqual(helper.CANONICAL_PENDAFTAR_STATUSES.map((item) => item.stage), Array.from({ length: 13 }, (_, index) => index + 1));
assert.deepEqual(helper.CANONICAL_PENDAFTAR_STATUSES.map((item) => item.tone), ['slate', 'slate', 'indigo', 'emerald', 'indigo', 'emerald', 'rose', 'indigo', 'amber', 'emerald', 'emerald', 'amber', 'emerald']);
const stageThree = helper.getCanonicalPendaftarDisplayStatus({}, { registrationPayment: { status: "PROOF_SUBMITTED" } });
assert.deepEqual({ stage: stageThree.stage, code: stageThree.code, shortLabel: stageThree.shortLabel, tone: stageThree.tone }, { stage: 3, code: "REGISTRATION_PROOF_SUBMITTED", shortLabel: "Bukti Bayar", tone: "indigo" });
const filterStart = adminPage.indexOf("<select value={pendaftarStatusFilter}");
const filterEnd = adminPage.indexOf("</select>", filterStart);
const adminStatusFilter = filterStart >= 0 && filterEnd >= 0 ? adminPage.slice(filterStart, filterEnd + "</select>".length) : "";
assert.ok(adminStatusFilter, 'Applicant and incomplete-lead lists must share the canonical status filter.');
assert.equal((adminStatusFilter.match(/<optgroup/g) || []).length, 3);
assert.equal(adminStatusFilter.split('value={status.code}').length - 1, 3);
assert.ok(adminStatusFilter.includes('Pendaftaran & Bayar') && adminStatusFilter.includes('Verifikasi Berkas') && adminStatusFilter.includes('Paket & Keberangkatan'));
assert.doesNotMatch(adminStatusFilter, /draft_berkas|Leads Baru|Submitted|Approved|Rejected/);
assert.ok(adminPage.includes('item.canonical_status?.code === pendaftarStatusFilter'));
assert.ok(adminPage.includes('canonicalStatus.stage}/13 {canonicalStatus.shortLabel'));
assert.ok(adminPage.includes('title={canonicalStatus.label}'));
assert.ok(adminPage.includes('selectedUser.canonical_status?.label'));
assert.ok(adminPage.includes("const canReadFullBiodata = adminHasPermission('pendaftar.verification.read') || adminHasPermission('pendaftar.biodata.read');"));
assert.ok(adminPage.includes("disabled={!canReadFullBiodata}"));
assert.ok(adminPage.includes('canReadFullBiodata && ('));
assert.match(adminPage, /adminUser\?\.role === 'Super Admin' && \(\s*<div className=\"flex flex-wrap items-center gap-2\"/);
assert.match(adminPage, /id=\"applicant-detail-panel-kampus-jurusan\"[\s\S]*?adminHasPermission\('pendaftar\.verification\.read'\)/);
assert.match(adminPage, /id=\"applicant-detail-panel-berkas\"[\s\S]*?adminHasPermission\('dokumen\.academic\.review'\)/);
assert.equal((adminPage.match(/aria-label="Tutup notifikasi"/g) || []).length, 2);
assert.match(adminPage, /sticky top-0 z-10 shrink-0 border-b border-slate-200 bg-white/);
assert.match(adminPage, /pb-6 scroll-pb-6/);
assert.match(adminPage, /px-3 pt-4 pb-10/);
assert.match(adminPage, /whitespace-normal break-words text-sm font-extrabold/);
assert.ok(adminPage.includes("h-[calc(100dvh-280px)]") && adminPage.includes("lg:h-[calc(100dvh-290px)]"));
assert.ok(adminPage.includes('Kampus:') && adminPage.includes('item.pilihan_kampus'));
console.log('[PASS] Canonical 13-stage filter/badges and list clipping, header, feedback and sidebar UX regression checks.');


assert.match(portal, /<label htmlFor="registration-email"/);
assert.match(portal, /id="registration-email"/);
assert.match(adminPage, /<label htmlFor="admin-login-identifier"/);
assert.match(adminPage, /id="admin-login-identifier"/);
assert.match(adminPage, /<label htmlFor="admin-login-password"/);
assert.match(adminPage, /id="admin-login-password"/);
assert.match(portal, /Scan Ijazah SMA \/ MA \/ Pesantren Sederajat/);
assert.match(portal, /id: 'ijazah',[^\n]*req: 'Wajib'/);
assert.doesNotMatch(portal + applicantApi + uploadApi, /ijazah_original_confirmed|originalIjazahConfirmed|ORIGINAL_IJAZAH_REQUIRED|SKL tidak diterima|IJAZAH ASLI/i);
assert.doesNotMatch(portal, /Anda wajib menyatakan bahwa dokumen yang diunggah adalah Ijazah asli/i);
assert.match(uploadApi, /validateApplicantDocumentMetadata\(file\)/);
assert.match(uploadApi, /hasApplicantDocumentMagicBytes\(fileBuffer, file\.type\)/);
assert.match(uploadApi, /Anda hanya dapat mengunggah dokumen milik sendiri/);
assert.match(testSource, /LF-normalized/);
assert.doesNotMatch(testSource, /git show origin\/main/i);

console.log('[PASS] Sidebar split, shared detail actions, status badges, and active-account partition.');
console.log('[PASS] Manual-delete/archive modal contracts, pre-check, summary table, WA default, and safe Storage cleanup order.');
console.log('[PASS] Helper fixtures classify complete, incomplete, and financial-exception applicants without overlap.');
console.log('[PASS] Ijazah required label only; no SKL/original-Ijazah popup or backend attestation; MIME/size/ownership hooks retained.');
console.log('[PASS] Test sources LF-normalized; no baseline git-show dependency.');
