import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8').replace(/\r\n?/g, '\n');

const security = read('lib', 'security.js');
const migration = read('supabase', 'migrations', '20261228123000_kdj_departure_package_master_data_v1.sql');
const packageRoute = read('app', 'api', 'admin', 'departure-packages', 'route.js');
const paymentRoute = read('app', 'api', 'departure-payments', 'route.js');
const studentSection = read('app', 'components', 'DeparturePaymentSection.jsx');
const adminReview = read('app', 'admin', 'components', 'AdminDepartureReviewPanel.jsx');
const masterPanel = read('app', 'admin', 'components', 'AdminDeparturePackageMasterPanel.jsx');
const adminPage = read('app', 'admin', 'page.js');

const offlineCampuses = ['University of Jordan', 'Yarmouk University', 'WISE University'];
const standardMajors = ['Fiqh wa Ushul', 'Ushuluddin', 'Ekonomi Syariah', 'Dirosat Islamiyah', 'Sastra Arab', 'Umum'];
const wiseMajors = ["Fiqh Syafi'i", 'Fiqh Hanafi', 'Fiqh Maliki'];
for (const campus of offlineCampuses) assert.ok(security.includes("'" + campus + "'"));
for (const major of standardMajors) assert.ok(security.includes("'" + major + "'"));
for (const major of wiseMajors) assert.ok(security.includes("'" + major + "'") || security.includes('"' + major + '"'));
assert.ok(security.includes("'Markaz Lughah (WISE University)'"));

for (const packageId of ['SIAP_KULIAH','SIAP_KULIAH_PLUS','PLATINUM_SYARIAH','PLATINUM_EKONOMI','PLATINUM_DIROSAT_ISLAMIYAH']) {
    assert.ok(migration.includes("'" + packageId + "'"), 'Missing offline seed: ' + packageId);
}
assert.match(migration, /'PLATINUM_DIROSAT_ISLAMIYAH'[\s\S]*?'Platinum Dirosat Islamiyah'[\s\S]*?54500000[\s\S]*?true/);
assert.match(migration, /CREATE TABLE public\.kdj_departure_package_eligibility/);
assert.match(migration, /all_majors boolean NOT NULL DEFAULT false/);
assert.match(migration, /all_majors IS TRUE/);
assert.match(migration, /major IS NOT DISTINCT FROM/);
assert.match(migration, /kdj_is_departure_package_eligible/);
assert.match(migration, /kdj_admin_upsert_departure_package/);
assert.match(migration, /PACKAGE_MASTER_SUPER_ADMIN_REQUIRED/);
assert.match(migration, /PACKAGE_HARD_DELETE_FORBIDDEN/);
assert.match(migration, /MARKAZ_LUGHAH_REQUIRES_NULL_MAJOR/);
assert.match(migration, /INVALID_WISE_ONLINE_MAJOR/);
assert.match(migration, /BLOCKED_UMUM_CONSULTATION/);
assert.match(migration, /Markaz Lughah \(WISE University\)/);
assert.match(migration, /p_major[\s\S]*?IS NULL[\s\S]*?p_campus.*?Markaz Lughah/);
assert.match(migration, /pg_catalog\.pg_get_functiondef/);
assert.match(migration, /v_after_owner IS DISTINCT FROM v_before_owner/);
assert.match(migration, /v_after_acl IS DISTINCT FROM v_before_acl/);
assert.match(migration, /v_after_config IS DISTINCT FROM v_before_config/);
assert.match(migration, /v_after_security IS DISTINCT FROM v_before_security/);

assert.match(packageRoute, /const SUPER_ADMIN = 'Super Admin'/);
assert.match(packageRoute, /const allowed = role === SUPER_ADMIN/);
assert.doesNotMatch(packageRoute, /FINANCE|departure[.]payment[.]read/);
assert.match(packageRoute, /mutate[\s\S]*?role === SUPER_ADMIN/);
assert.match(packageRoute, /export async function POST/);
assert.match(packageRoute, /export async function PATCH/);
assert.doesNotMatch(packageRoute, /export async function DELETE/);
assert.match(packageRoute, /kdj_admin_upsert_departure_package/);
assert.match(packageRoute, /is_active/);
assert.match(packageRoute, /order_count/);
assert.match(packageRoute, /count: 'exact', head: true/);
assert.match(packageRoute, /normalizedMajor && campus !== 'Markaz Lughah \(WISE University\)'/);
assert.match(packageRoute, /package_selection_blocked/);

assert.match(paymentRoute, /from\('kdj_departure_package_eligibility'\)/);
assert.match(paymentRoute, /rule\.campus === applicant\.pilihan_kampus/);
assert.match(paymentRoute, /applicantMajor\?\.toLowerCase\(\) !== 'umum'/);
assert.match(paymentRoute, /packageSelectionBlocked/);
assert.ok(paymentRoute.includes('Paket khusus untuk pilihan kampus/jurusan Anda sedang disiapkan oleh Admin.'));
assert.match(paymentRoute, /from\('kdj_departure_orders'\)[\s\S]*?\.eq\('pendaftar_id', pendaftarId\)/);

assert.match(studentSection, /Ringkasan Paket Terpilih/);
assert.match(studentSection, /Lengkapi Pilihan Paket di Halaman 2/);
assert.match(studentSection, /onChangePackage/);
assert.match(studentSection, /setSelection\(data\.selection \|\| null\)/);

assert.match(adminReview, /item\.eligibility/);
assert.match(adminReview, /estimated_net_amount_idr/);
assert.match(adminReview, /Daftar tujuan dibatasi pada paket aktif yang eligible/);
assert.match(masterPanel, /WISE Online/);
assert.match(masterPanel, /Fiqh Syafi'i/);
assert.match(masterPanel, /Fiqh Hanafi/);
assert.match(masterPanel, /Fiqh Maliki/);
assert.match(masterPanel, /Markaz Lughah \(WISE University\)/);
assert.match(masterPanel, /Tanpa jurusan \(major NULL\)/);
assert.match(masterPanel, /Harga baru hanya berlaku untuk pemilihan\/perubahan paket berikutnya/);
assert.match(masterPanel, /Tidak tersedia aksi hapus permanen/);
assert.match(adminPage, /AdminDeparturePackageMasterPanel/);
assert.match(adminPage, /activeTab === 'departure-packages' && adminUser\.role === 'Super Admin'/);

console.log('[PASS] D-03b2 contract: security.js exact campus/major labels, five offline package mapping, package master RBAC, eligibility fail-closed, student/admin UI and historical orders.');
