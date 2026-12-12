# CR/CIR — Admin Verifikator: Pembayaran Pendaftaran

**Change ID:** KDJ-ADMIN-VERIFIER-FINANCE-2026-12-12-01
**Tanggal:** 12 Desember 2026
**Status:** APPROVED FOR LOCAL IMPLEMENTATION; STAGING/PRODUCTION NOT DEPLOYED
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

Rollback deployment: kembalikan versi Portal ke deployment/commit sebelumnya. Rollback database: pulihkan dua fungsi RPC ke definisi sebelum perubahan role dan drop permission baru hanya setelah dipastikan tidak ada versi aplikasi yang masih membutuhkannya. Backup database dan definisi fungsi sebelum penerapan staging wajib dicatat pada runbook. Tidak dilakukan rollback atau perubahan database produksi pada implementasi lokal ini.

## 7. Bukti dan status rilis

Implementasi lokal pada branch feature/admin-verifier-finance-status-outbox-2026-12-12. Pengujian kontrak lokal disiapkan. Lingkungan Supabase staging lama sudah tidak aktif; migration belum diterapkan. **Production tidak disentuh** dan membutuhkan persetujuan deploy terpisah setelah staging UAT lulus.
