# CR/CIR — Admin Verifikator: Pembayaran Pendaftaran

**Change ID:** KDJ-ADMIN-VERIFIER-FINANCE-2026-12-12-01
**Tanggal:** 12 Desember 2026
**Status:** DEPLOYED TO PRODUCTION — 12 DESEMBER 2026
**Persetujuan owner:** Umair — “Setuju” pada 12 Desember 2026

## 1. Tujuan dan batas perubahan

Memperluas kewenangan Admin Verifikator pada workflow **Biaya Pendaftaran** agar dapat:

- melihat detail pembayaran pendaftaran dan bukti transfer;
- menyetujui atau menolak bukti transfer melalui workflow ledger yang sudah ada;
- membuka kembali tagihan pendaftaran dengan deadline baru dan alasan wajib.

Kewenangan verifikasi Cicilan Paket Keberangkatan tetap sama seperti implementasi saat ini untuk Super Admin dan Admin Verifikator. Perubahan ini tidak mengubah aturan nominal, invoice, status ledger, deadline, atau mekanisme cicilan.

## 2. Matriks kewenangan yang disetujui

| Tindakan | Super Admin | Admin Verifikator |
|---|---:|---:|
| Melihat bukti Biaya Pendaftaran | Ya | Ya |
| Menyetujui/menolak bukti Biaya Pendaftaran | Ya | Ya |
| Membuka kembali tagihan Biaya Pendaftaran | Ya | Ya |
| Melihat bukti cicilan paket keberangkatan | Ya | Ya |
| Menyetujui/menolak bukti cicilan | Ya | Ya |

Admin Konsultan dan Admin Viewer tidak memperoleh izin finansial baru. Izin perubahan status pembayaran generik/override tetap hanya Super Admin. Tidak ada perubahan ke role atau akun Admin yang tersimpan di database.

## 3. Change Impact Review

- **Portal RBAC:** tambah permission terpisah untuk membaca/review/reopen ledger pembayaran pendaftaran.
- **API:** GET/POST payment-review dan POST reopen menggunakan pemeriksaan permission, bukan pemeriksaan role hard-coded.
- **Database:** dua RPC yang telah ada mengubah predicate aktor aktif menjadi Super Admin atau Admin Verifikator. Body bisnis RPC selain predicate role dipertahankan melalui migrasi berbasis definisi fungsi yang gagal tertutup jika predicate lama tidak ditemukan.
- **Storage:** permission dokumen payment-proof read diberikan ke Admin Verifikator agar URL bukti yang ditandatangani dapat dibaca pada jalur legacy yang masih berlaku.
- **UI:** panel ledger tampil untuk kedua role; kontrol override status pembayaran generik tetap Super Admin-only.
- **Cicilan keberangkatan:** tidak ada perubahan permission atau API.
- **Data dan migrasi:** tidak ada perubahan data Admin. Migrasi DDL lokal dibuat; belum diterapkan ke database mana pun.

## 4. Keamanan dan validasi

Semua aksi approve/reject tetap melewati RPC ledger, menggunakan identitas Admin dari sesi server, alasan wajib, pemeriksaan proof aktif/current, dan penguncian transaksi yang sudah ada. Reopen tetap memvalidasi state invoice dan deadline baru di masa depan serta mencatat alasan/aktor melalui RPC. Admin Verifikator tidak memperoleh permission finance.write atau izin override status pembayaran generik.

## 5. Rencana pengujian dan penerimaan

1. Admin Verifikator aktif dapat membaca bukti transfer Biaya Pendaftaran.
2. Verifikator dapat approve dan reject proof melalui RPC; actor ID tercatat sebagai Admin Verifikator.
3. Verifikator dapat reopen invoice expired/revision-required dengan alasan dan deadline valid; invoice aktif tidak dapat dibuka kembali.
4. Super Admin tetap dapat melakukan semua aksi.
5. Admin Konsultan, Admin Viewer, akun tidak aktif, dan sesi tidak sah tetap ditolak.
6. Generic payment status update tetap ditolak untuk Verifikator.
7. Review cicilan paket keberangkatan tidak mengalami regresi.
8. Uji browser/API/RPC staging menggunakan akun Admin khusus dan data uji yang dapat dibersihkan.

## 6. Rollback

Rollback deployment: kembalikan versi Portal ke deployment/commit sebelumnya. Rollback database: pulihkan dua fungsi RPC ke definisi sebelum perubahan role dan drop permission baru hanya setelah dipastikan tidak ada versi aplikasi yang masih membutuhkannya. Snapshot definisi fungsi sebelum perubahan dan SQL rollback tersimpan pada `docs/operations/PRODUCTION_PRECHANGE_RPC_SNAPSHOT_2026-12-12.sql` dan `docs/operations/PRODUCTION_ROLLBACK_KDJ_ADMIN_VERIFIER_AND_STATUS_OUTBOX_2026-12-12.sql`. Rollback database harus dilakukan setelah versi aplikasi dikembalikan dan dengan pemeriksaan Outbox.

## 7. Bukti dan status rilis
- Portal PR #12 merged ke `main`; production commit `13515c2bec891fb66ddd443dbbf380789de495d4`.
- Vercel Production deployment `dpl_Dd847mMw8Z48JEN8iGL9FPtUAGnM` berstatus READY dan alias `pendaftaran.kuliahdijordan.com` terpasang.
- Supabase Production project `faoxkegwhpcuubtiserj`: migration `kdj_registration_status_notification_outbox_20261212` berhasil diterapkan; tabel Outbox RLS aktif, akses anon/authenticated ditolak, dan dua RPC pembayaran menerima predicate role yang disetujui.
- Validasi lokal: `npm test`, `npm run lint`, dan `npm run build` lulus. Smoke test Production: portal dan health HTTP 200; API finansial tanpa sesi admin mengembalikan 401.
- Belum dilakukan browser UAT menggunakan sesi Admin Verifikator nyata. Staging Supabase lama tidak aktif; validasi role aktual melalui akun Admin khusus masih menjadi penerimaan operasional berikutnya.
