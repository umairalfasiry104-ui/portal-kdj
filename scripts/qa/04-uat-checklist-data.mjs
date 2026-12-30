import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();

function parseOptions(argv) {
    const options = {};
    for (let i = 0; i < argv.length; i += 1) {
        if (argv[i].startsWith('--db-snapshot=')) options.snapshotPath = argv[i].slice(14);
        else if (argv[i] === '--db-snapshot' && argv[i + 1]) options.snapshotPath = argv[++i];
        else if (argv[i].startsWith('--out=')) options.outputPath = argv[i].slice(6);
        else if (argv[i] === '--out' && argv[i + 1]) options.outputPath = argv[++i];
    }
    return options;
}

function safeSnapshot(raw) {
    const pick = (key, fields) => {
        const value = raw && raw[key] && typeof raw[key] === 'object' ? raw[key] : {};
        const result = {};
        for (const field of fields) result[field] = value[field] ?? null;
        return result;
    };
    return {
        generated_at: typeof raw?.generated_at === 'string' ? raw.generated_at : null,
        migration_ledger: pick('migration_ledger', ['count', 'max_version']),
        public_table_rls: pick('public_table_rls', ['total', 'enabled']),
        private_table_acl: pick('private_table_acl', ['private_table_count', 'service_role_any_crud', 'rls_disabled']),
        security_definer: pick('security_definer', ['total', 'with_search_path_setting', 'empty_search_path']),
        storage: pick('storage', ['financial_bucket_objects', 'financial_documents_matched', 'financial_documents_missing_object', 'financial_bucket_orphans']),
        cron: (Array.isArray(raw?.cron) ? raw.cron : []).filter((item) =>
            ['kdj-lead-retention-scan-daily', 'kdj-registration-payment-expiry'].includes(item?.job_name)
        ).map((item) => ({
            job_name: String(item.job_name),
            active: item.active === true,
            latest_status: typeof item.latest_status === 'string' ? item.latest_status : null,
            latest_start_time: typeof item.latest_start_time === 'string' ? item.latest_start_time : null,
            latest_end_time: typeof item.latest_end_time === 'string' ? item.latest_end_time : null
        })),
        pendaftar: pick('pendaftar', ['total', 'archived', 'by_status']),
        admins: pick('admins', ['active_total', 'keuangan_active', 'active_by_role']),
        referral_codes: pick('referral_codes', ['total', 'active']),
        departure_batches: raw?.departure_batches ?? null,
        refund_requests: raw?.refund_requests ?? null,
        jadwal_konsultasi: raw?.jadwal_konsultasi ?? null,
        financial_documents: pick('financial_documents', ['total', 'rendered', 'unrendered', 'issued_paid', 'superseded', 'by_status']),
        smtp_target_ready: typeof raw?.smtp_target_ready === 'boolean' ? raw.smtp_target_ready : null,
        monthly_knowledge_published: raw?.monthly_knowledge_published ?? null
    };
}

const makeRow = (label, status, observed, expected) => ({ label, status, observed, expected });

export function assessSnapshot(snapshot) {
    const rows = [];
    const ledger = snapshot?.migration_ledger;
    rows.push(makeRow('Migration ledger', Number(ledger?.count) > 0 ? 'PASS' : 'WARN',
        ledger?.count == null ? 'Tidak tersedia' : String(ledger.count) + ' versi; max ' + String(ledger.max_version),
        'Ledger sesuai baseline rilis; QA tidak mengubah migrasi.'));
    const rls = snapshot?.public_table_rls;
    rows.push(makeRow('RLS tabel public', rls?.total != null && rls.total === rls.enabled ? 'PASS' : (rls?.total == null ? 'SKIPPED' : 'FAIL'),
        rls?.total == null ? 'Tidak tersedia' : String(rls.enabled) + '/' + String(rls.total),
        'Semua tabel public aktif RLS.'));
    const acl = snapshot?.private_table_acl;
    rows.push(makeRow('Private table service_role ACL', acl?.service_role_any_crud === 0 ? 'PASS' : (acl?.service_role_any_crud == null ? 'SKIPPED' : 'FAIL'),
        acl?.service_role_any_crud == null ? 'Tidak tersedia' : String(acl.service_role_any_crud) + ' tabel dengan CRUD',
        'Tidak ada hak CRUD langsung service_role pada private tables.'));
    rows.push(makeRow('Private table RLS', acl?.rls_disabled == null ? 'SKIPPED' : (acl.rls_disabled === 0 ? 'PASS' : 'WARN'),
        acl?.rls_disabled == null ? 'Tidak tersedia' : String(acl.rls_disabled) + ' tabel tanpa RLS',
        'Private tables aktif RLS atau memiliki kontrol kompensasi yang terdokumentasi.'));
    const sd = snapshot?.security_definer;
    rows.push(makeRow('SECURITY DEFINER search_path', sd?.total == null ? 'SKIPPED' : (sd.empty_search_path === sd.total ? 'PASS' : 'WARN'),
        sd?.total == null ? 'Tidak tersedia' : String(sd.empty_search_path) + '/' + String(sd.total) + ' empty search_path',
        'Semua fungsi SECURITY DEFINER memiliki search_path kosong.'));
    const storage = snapshot?.storage;
    rows.push(makeRow('Storage orphan dokumen finansial', storage?.financial_bucket_orphans == null ? 'SKIPPED' : (storage.financial_bucket_orphans === 0 ? 'PASS' : 'FAIL'),
        storage?.financial_bucket_orphans == null ? 'Tidak tersedia' : String(storage.financial_bucket_orphans) + ' orphan; ' + String(storage.financial_documents_matched) + ' matched',
        '0 orphan; storage path dokumen finansial cocok dengan object.'));
    rows.push(makeRow('Storage missing object reference', storage?.financial_documents_missing_object == null ? 'SKIPPED' : (storage.financial_documents_missing_object === 0 ? 'PASS' : 'FAIL'),
        storage?.financial_documents_missing_object == null ? 'Tidak tersedia' : String(storage.financial_documents_missing_object) + ' referensi tanpa object',
        '0 financial document storage paths yang tidak memiliki object.'));
    const cron = new Map((snapshot?.cron || []).map((item) => [item.job_name, item]));
    const retention = cron.get('kdj-lead-retention-scan-daily');
    rows.push(makeRow('Cron lead retention', !retention?.latest_status ? 'SKIPPED' : (retention.latest_status === 'succeeded' ? 'PASS' : 'FAIL'),
        retention ? 'active=' + retention.active + '; latest=' + retention.latest_status : 'Tidak tersedia',
        'Cron aktif dan run terakhir succeeded.'));
    const expiry = cron.get('kdj-registration-payment-expiry');
    rows.push(makeRow('Cron payment expiry', !expiry?.latest_status ? 'SKIPPED' : (expiry.latest_status === 'succeeded' ? 'PASS' : 'FAIL'),
        expiry ? 'active=' + expiry.active + '; latest=' + expiry.latest_status : 'Tidak tersedia',
        'Cron aktif dan run terakhir succeeded.'));
    const referral = snapshot?.referral_codes?.active;
    rows.push(makeRow('Kode referral aktif', referral == null ? 'SKIPPED' : (referral > 0 ? 'PASS' : 'FAIL'),
        referral == null ? 'Tidak tersedia' : String(referral) + ' aktif', 'Minimal satu kode promo aktif.'));
    const batches = snapshot?.departure_batches;
    rows.push(makeRow('Departure batch', batches == null ? 'SKIPPED' : (batches > 0 ? 'PASS' : 'FAIL'),
        batches == null ? 'Tidak tersedia' : String(batches) + ' batch', 'Minimal satu batch aktif untuk fixture UAT.'));
    const finance = snapshot?.admins?.keuangan_active;
    rows.push(makeRow('Akun role Keuangan', finance == null ? 'SKIPPED' : (finance > 0 ? 'PASS' : 'FAIL'),
        finance == null ? 'Tidak tersedia' : String(finance) + ' akun aktif', 'Minimal satu Admin Keuangan aktif.'));
    rows.push(makeRow('Target email SMTP', snapshot?.smtp_target_ready == null ? 'SKIPPED' : (snapshot.smtp_target_ready ? 'PASS' : 'FAIL'),
        snapshot?.smtp_target_ready == null ? 'Tidak tersedia' : String(snapshot.smtp_target_ready),
        'Ada target dokumen ter-render dengan email terhubung; kirim hanya ke mailbox uji.'));
    const docs = snapshot?.financial_documents;
    rows.push(makeRow('Dokumen finansial rendered', docs?.unrendered == null ? 'SKIPPED' : (docs.unrendered === 0 ? 'PASS' : 'WARN'),
        docs ? String(docs.rendered) + ' rendered; ' + String(docs.unrendered) + ' ISSUED/PAID unrendered; ' + String(docs.issued_paid ?? 'n/a') + ' ISSUED/PAID; ' + String(docs.superseded ?? 'n/a') + ' SUPERSEDED' : 'Tidak tersedia',
        'Dokumen yang diuji ter-render dengan PDF valid.'));
    const consult = snapshot?.jadwal_konsultasi;
    rows.push(makeRow('Konsultasi', consult == null ? 'SKIPPED' : (consult > 0 ? 'PASS' : 'WARN'),
        consult == null ? 'Tidak tersedia' : String(consult) + ' record', 'Minimal satu fixture slot konsultasi.'));
    const refunds = snapshot?.refund_requests;
    rows.push(makeRow('Refund fixture', refunds == null ? 'SKIPPED' : (refunds > 0 ? 'PASS' : 'WARN'),
        refunds == null ? 'Tidak tersedia' : String(refunds) + ' request', 'Uji refund hanya menggunakan fixture staging.'));
    const knowledge = snapshot?.monthly_knowledge_published;
    rows.push(makeRow('Monthly knowledge Published', knowledge == null ? 'SKIPPED' : (knowledge > 0 ? 'PASS' : 'WARN'),
        knowledge == null ? 'Tidak tersedia' : String(knowledge) + ' published', 'Minimal satu konten Published untuk uji tampilan.'));
    return {
        status: rows.some((item) => item.status === 'FAIL') ? 'FAIL' : (rows.some((item) => item.status === 'WARN') ? 'WARN' : 'PASS'),
        rows,
        blockers: rows.filter((item) => item.status === 'FAIL'),
        warnings: rows.filter((item) => item.status === 'WARN')
    };
}

const sections = [
    ['A', 'Akun uji dan prasyarat', [
        ['Akun pemohon', 'Siapkan nomor WA dan email khusus QA dengan data sintetis.', 'Login berhasil; seluruh notifikasi hanya menuju kontak uji.'],
        ['Lima role Admin', 'Siapkan Super Admin, Admin Keuangan, Admin Konsultan, Admin Verifikator, Admin Viewer di staging.', 'Role dan kredensial terpisah; kredensial tidak masuk evidence.'],
        ['Prerequisite promo/batch', 'Sediakan satu kode promo aktif dan satu departure_batch aktif.', 'Promo dan batch terlihat untuk fixture eligible.'],
        ['Email uji', 'Hubungkan satu mailbox uji dan periksa status SMTP.', 'Target uji tersedia; belum ada email keluar.']
    ]],
    ['B', 'WA OTP, Email OTP, dan pengaitan email', [
        ['WA OTP', 'Uji OTP benar, salah, kedaluwarsa, retry, dan rate limit pada nomor uji.', 'Kode valid diterima; invalid ditolak dan rate limit berjalan.'],
        ['Email OTP', 'Uji OTP email benar, salah, dan kedaluwarsa pada mailbox uji.', 'Hanya kode aktif yang tepat diterima.'],
        ['Pengaitan email', 'Hubungkan email uji pada akun yang login via WA.', 'Email terikat pada akun yang benar tanpa akun duplikat.']
    ]],
    ['C', 'Form biodata dan split tab Admin', [
        ['Form biodata', 'Isi data sintetis, pilihan kampus/jurusan valid, dan kontak wali bila diwajibkan.', 'Validasi tepat dan status registrasi sesuai tahap.'],
        ['Tab Data Pendaftar', 'Buka tab Data Pendaftar dengan role yang berhak.', 'Pendaftar lengkap tampil sesuai filter dan authorization.'],
        ['Tab Leads login & belum lengkap', 'Buka tab Leads login & belum lengkap dan cocokkan fixture draft.', 'Lead incomplete terpisah tanpa duplikasi/kebocoran.']
    ]],
    ['D', 'Upload lima dokumen dan Ijazah tanpa SKL', [
        ['Pasfoto', 'Upload pasfoto sintetis dengan MIME/ukuran valid.', 'Tipe pasfoto tervalidasi dan object privat terhubung.'],
        ['Paspor', 'Upload file paspor khusus uji.', 'Tipe, ukuran, preview, dan akses sesuai authorization.'],
        ['Ijazah', 'Upload Ijazah asli untuk fixture; jangan gunakan SKL sebagai pengganti.', 'Ijazah wajib dan tidak ada pernyataan lama yang menolak SKL.'],
        ['Transkrip', 'Upload transkrip sintetis.', 'Tipe dan validasi file benar.'],
        ['Akta kelahiran', 'Upload akta kelahiran sintetis yang disetujui.', 'Tipe dan akses dokumen sesuai role.'],
        ['Validasi upload', 'Uji MIME/ekstensi salah, file rusak, dan ukuran melebihi batas.', 'File ditolak tanpa object yatim.']
    ]],
    ['E', 'Referral Step 3 dan diskon PDF pendaftaran/Platinum', [
        ['Referral Step 3', 'Masukkan kode referral aktif, lalu kode invalid/kedaluwarsa.', 'Kode aktif diterima; kode invalid ditolak.'],
        ['Diskon pendaftaran', 'Gunakan fixture referral dan buka invoice/PDF pendaftaran.', 'Nominal dan baris diskon PDF sesuai snapshot.'],
        ['Diskon Platinum', 'Pilih Platinum eligible dan periksa tambahan diskon referral.', 'Diskon satu kali; UI/order/PDF konsisten.'],
        ['Kuota promo', 'Uji batas kuota dan retry pada fixture staging.', 'Kuota tidak terlampaui; penggunaan idempotent.']
    ]],
    ['F', 'Pembayaran Rp2 juta, deadline 24 jam, bukti, review, reopen, expiry', [
        ['Nominal invoice', 'Buat fixture pendaftaran baru di staging.', 'Nominal awal Rp2.000.000 sesuai kontrak.'],
        ['Deadline', 'Periksa jatuh tempo dari waktu pembuatan invoice.', 'Tepat 24 jam dan zona Asia/Jakarta benar.'],
        ['Bukti bayar', 'Upload bukti_bayar sintetis untuk invoice uji.', 'Bukti privat, pending review, dan terhubung ke payment.'],
        ['Review', 'Admin Verifikator approve/reject fixture bukti.', 'Status dan audit event sesuai keputusan.'],
        ['Reopen', 'Untuk bukti ditolak, uji reopen/resubmit.', 'Bukti baru menjadi current; histori lama tetap terlacak.'],
        ['Expiry', 'Uji expiry dengan waktu simulasi di staging.', 'Expired tepat waktu; Production tidak berubah.']
    ]],
    ['G', 'Transisi Approved tanpa crash', [
        ['Render Approved', 'Login sebagai fixture Approved dan buka portal mahasiswa.', 'DeparturePaymentSection tampil tanpa ReferenceError.'],
        ['Refund kosong', 'Mock endpoint refund mengembalikan array kosong.', 'UI stabil; tidak ada refunds is not defined.'],
        ['Refund berisi', 'Gunakan fixture/mock satu item refund.', 'Riwayat tampil dan aksi tetap mengikuti izin.'],
        ['Console browser', 'Pantau Console dan Network saat transisi Approved.', 'Tidak ada pageerror, chunk error, atau HTTP 5xx.']
    ]],
    ['H', 'Paket keberangkatan, cicilan, departure batch, H-45', [
        ['Paket/eligibility', 'Periksa paket aktif untuk kampus/jurusan fixture.', 'Paket tidak eligible tidak dapat dipilih; harga konsisten.'],
        ['Departure batch', 'Hubungkan order fixture ke batch aktif.', 'Batch dan periode tampil sesuai aturan.'],
        ['Cicilan', 'Submit cicilan/bukti uji lalu review dengan role berhak.', 'Paid, remaining, event cicilan konsisten.'],
        ['H-45', 'Uji pelunasan H-45 dan exception terotorisasi.', 'Pembatasan dan exception berlaku; tidak ada bypass.']
    ]],
    ['I', 'PDF multi-signature dan Storage 0 orphan', [
        ['Render PDF', 'Prerender dokumen finansial fixture yang valid.', 'Nomor, amount, dan snapshot dokumen benar.'],
        ['Multi-signature', 'Periksa seluruh signature wajib untuk jenis dokumen.', 'Signature valid dan tanpa placeholder.'],
        ['Storage mapping', 'Cocokkan storage_bucket/storage_path dengan object.', 'Tidak ada storage_path hilang atau orphan bucket dokumen finansial.'],
        ['Hash integrity', 'Bandingkan checksum metadata dengan file unduhan uji.', 'Hash cocok dan PDF tidak rusak.']
    ]],
    ['J', 'SMTP dry-run dan satu email asli', [
        ['SMTP readiness', 'Periksa status konfigurasi tanpa menampilkan secret.', 'Status siap terlihat tanpa membocorkan kredensial.'],
        ['Dry-run', 'Preview recipient/template/attachment tanpa dispatch.', 'Tidak ada email keluar.'],
        ['Satu email uji', 'Setelah persetujuan eksplisit, kirim satu dokumen ke mailbox uji.', 'Satu email diterima; outbox/event tidak duplikat.']
    ]],
    ['K', 'Refund dan NON_REFUNDABLE biaya pendaftaran', [
        ['Biaya registrasi', 'Periksa kontrak dan respons API biaya pendaftaran.', 'Biaya pendaftaran tetap NON_REFUNDABLE.'],
        ['Refund paket', 'Gunakan fixture staging untuk kategori pengecualian valid.', 'Gross/deduction/net, keputusan, bukti, audit konsisten.'],
        ['Refund RBAC', 'Uji request/decision/evidence/transfer pada role diizinkan dan ditolak.', 'Role tidak berhak ditolak; tidak ada bypass.']
    ]],
    ['L', 'Promo bulanan dan Monthly Knowledge', [
        ['Materi Published', 'Tampilkan konten bulanan Published di Portal/Admin.', 'Periode, tier, versi, dan konten benar.'],
        ['Promo bulanan', 'Uji promosi fixture eligible pada periode aktif.', 'Diskon hanya untuk target valid; audit tercatat.']
    ]],
    ['M', 'Konsultasi dan notifikasi', [
        ['Booking konsultasi', 'Pilih slot konsultasi fixture yang tersedia.', 'Tidak double-booking; waktu Jakarta benar.'],
        ['Notifikasi konsultasi', 'Periksa status outbox di staging tanpa kontak nyata.', 'Status delivery/retry dapat diaudit tanpa duplikat.']
    ]],
    ['N', 'Retensi, Arsipkan, Restore, Hapus Lead Kosong, Hapus Permanen', [
        ['Retention preview', 'Preview fixture lama di staging; jangan eksekusi di Production.', 'Eligible/blocked/legal hold/suppression akurat.'],
        ['Arsipkan', 'Arsipkan satu fixture dengan alasan valid via Super Admin.', 'Record diarsipkan dengan audit event.'],
        ['Restore', 'Pulihkan fixture yang diarsipkan.', 'Record dan akses pulih; jejak arsip tetap ada.'],
        ['Hapus Lead Kosong', 'Uji lead sintetis yang memenuhi kriteria.', 'Hanya lead eligible dihapus dan audit tercatat.'],
        ['Hapus Permanen', 'Uji fixture staging tanpa legal hold dan dengan konfirmasi.', 'Role, audit, relasi, cleanup Storage tervalidasi.']
    ]],
    ['O', 'RBAC lima role, backup off-site, restore drill, privasi/consent', [
        ['Super Admin', 'Uji aksi sensitif dan manajemen sistem pada staging.', 'Aksi sensitif memerlukan sesi, role, dan konfirmasi.'],
        ['Admin Keuangan', 'Uji finance, invoice, pembayaran, paket, refund.', 'Hanya permission Finance; tidak dapat mengakses aksi role lain.'],
        ['Admin Konsultan', 'Uji lead, konsultasi, dan follow-up.', 'Tidak memiliki akses finance/destructive admin.'],
        ['Admin Verifikator', 'Uji verifikasi biodata, dokumen, pembayaran.', 'Tidak dapat ubah master sensitif atau hapus permanen.'],
        ['Admin Viewer', 'Uji seluruh area read-only.', 'Semua mutasi ditolak.'],
        ['Backup off-site', 'Periksa workflow harian/mingguan, enkripsi, upload, artifact.', 'Backup berhasil; checksum/metadata tersedia.'],
        ['Restore drill', 'Pulihkan backup di project/lingkungan terisolasi, bukan Production.', 'Database dan Storage pulih serta evidence integritas tersedia.'],
        ['Privasi dan consent', 'Tinjau privacy notice, consent pemrosesan, wali, follow-up, promo terpisah.', 'Persetujuan granular, versi/waktu, withdrawal dapat diaudit.']
    ]]
];

export function buildUatMarkdown(snapshot = null) {
    const lines = [
        '# UAT & Live Test Checklist Portal KDJ ? A sampai O',
        '',
        'Checklist manual berulang untuk staging/UAT dan release live. Gunakan akun serta data sintetis. Jangan menjalankan aksi destructive, upload, render, dispatch email, atau mutasi data di Production.',
        '',
        '## Aturan keselamatan',
        '',
        '- Smoke test tidak memakai session/cookie; POST privat dikirim tanpa payload.',
        '- Jangan masukkan nama, nomor WA, email, UUID pribadi, token, secret, signed URL, atau isi dokumen Production ke evidence.',
        '- Email asli hanya setelah persetujuan dan hanya ke mailbox uji.',
        '- Pembayaran, refund, upload, retensi, penghapusan, dan restore diuji di staging/sandbox.',
        '- Tandai tiap kasus dengan [ ] dan isi keputusan GO / NO-GO / N/A beserta evidence tersanitasi.',
        '',
        '## Snapshot kesiapan data (read-only)',
        ''
    ];
    const readiness = snapshot ? assessSnapshot(snapshot).rows : [];
    if (readiness.length) {
        lines.push('| Area | Status | Observasi agregat | Kriteria |');
        lines.push('|---|---|---|---|');
        for (const row of readiness) lines.push('| ' + row.label + ' | ' + row.status + ' | ' + String(row.observed).replace(/\|/g, '/') + ' | ' + row.expected + ' |');
        lines.push('');
        lines.push('Snapshot waktu: ' + (snapshot.generated_at || 'tidak tersedia') + '. Indikator ini bukan pengganti UAT.');
    } else {
        lines.push('Snapshot belum disediakan. Gunakan opsi --db-snapshot <path-json> untuk mengisi indikator agregat.');
    }
    lines.push('');
    lines.push('## Checklist A?O');
    lines.push('');
    for (const section of sections) {
        lines.push('### ' + section[0] + '. ' + section[1]);
        lines.push('');
        lines.push('| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |');
        lines.push('|---|---|---|---|---|---|');
        for (const test of section[2]) lines.push('| [ ] | ' + test[0] + ' | ' + test[1] + ' | ' + test[2] + ' | GO / NO-GO / N/A | ? |');
        lines.push('');
    }
    lines.push('## Sign-off');
    lines.push('');
    lines.push('| Peran | Initial internal | Keputusan | Tanggal | Notes sanitized |');
    lines.push('|---|---|---|---|---|');
    for (const role of ['QA Lead', 'Product Owner', 'Engineering Lead', 'Security/Privacy Reviewer', 'Release Manager']) {
        lines.push('| ' + role + ' | ? | GO / NO-GO | ? | ? |');
    }
    lines.push('');
    lines.push('## Definisi keputusan');
    lines.push('');
    lines.push('- **GO**: semua test kritikal lulus, blocker P0/P1 ditutup, evidence tersedia.');
    lines.push('- **NO-GO**: crash, auth bypass, 5xx, mismatch keuangan, data loss, backup/restore gagal, atau blocker privacy/security.');
    lines.push('- **N/A**: tidak berlaku, disertai alasan dan persetujuan QA Lead.');
    lines.push('');
    return lines.join('\n').replace(/\n+$/, '\n');
}

export async function runUatChecklistData(options = {}) {
    let snapshot = null;
    let snapshotError = null;
    if (options.snapshotPath) {
        try {
            snapshot = safeSnapshot(JSON.parse(fs.readFileSync(path.resolve(options.snapshotPath), 'utf8')));
        } catch (error) {
            snapshotError = String(error.message).slice(0, 240);
        }
    }
    const outputPath = path.resolve(options.outputPath || path.join(ROOT, 'docs', 'operations', 'UAT_CHECKLIST_A_TO_Z.md'));
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, buildUatMarkdown(snapshot), { encoding: 'utf8' });
    const assessment = snapshot ? assessSnapshot(snapshot) : { status: 'SKIPPED', rows: [], blockers: [], warnings: [] };
    return {
        id: 'uat-checklist-data',
        status: snapshotError ? 'WARN' : assessment.status,
        checklist_path: outputPath,
        snapshot_loaded: Boolean(snapshot),
        snapshot_error: snapshotError,
        readiness: assessment
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    runUatChecklistData(parseOptions(process.argv.slice(2)))
        .then((result) => {
            process.stdout.write(JSON.stringify(result, null, 2) + '\n');
            if (result.status === 'FAIL') process.exitCode = 1;
        })
        .catch((error) => {
            process.stdout.write(JSON.stringify({ id: 'uat-checklist-data', status: 'FAIL', error: String(error.message) }, null, 2) + '\n');
            process.exitCode = 1;
        });
}
