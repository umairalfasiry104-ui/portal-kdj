# UAT & Live Test Checklist Portal KDJ ? A sampai O

Checklist manual berulang untuk staging/UAT dan release live. Gunakan akun serta data sintetis. Jangan menjalankan aksi destructive, upload, render, dispatch email, atau mutasi data di Production.

## Aturan keselamatan

- Smoke test tidak memakai session/cookie; POST privat dikirim tanpa payload.
- Jangan masukkan nama, nomor WA, email, UUID pribadi, token, secret, signed URL, atau isi dokumen Production ke evidence.
- Email asli hanya setelah persetujuan dan hanya ke mailbox uji.
- Pembayaran, refund, upload, retensi, penghapusan, dan restore diuji di staging/sandbox.
- Tandai tiap kasus dengan [ ] dan isi keputusan GO / NO-GO / N/A beserta evidence tersanitasi.

## Snapshot kesiapan data (read-only)

| Area | Status | Observasi agregat | Kriteria |
|---|---|---|---|
| Migration ledger | PASS | 63 versi; max 20261229150000 | Ledger sesuai baseline rilis; QA tidak mengubah migrasi. |
| RLS tabel public | PASS | 82/82 | Semua tabel public aktif RLS. |
| Private table service_role ACL | PASS | 0 tabel dengan CRUD | Tidak ada hak CRUD langsung service_role pada private tables. |
| Private table RLS | WARN | 4 tabel tanpa RLS | Private tables aktif RLS atau memiliki kontrol kompensasi yang terdokumentasi. |
| SECURITY DEFINER search_path | WARN | 195/200 empty search_path | Semua fungsi SECURITY DEFINER memiliki search_path kosong. |
| Storage orphan dokumen finansial | PASS | 0 orphan; 21 matched | 0 orphan; storage path dokumen finansial cocok dengan object. |
| Storage missing object reference | PASS | 0 referensi tanpa object | 0 financial document storage paths yang tidak memiliki object. |
| Cron lead retention | FAIL | active=true; latest=failed | Cron aktif dan run terakhir succeeded. |
| Cron payment expiry | PASS | active=true; latest=succeeded | Cron aktif dan run terakhir succeeded. |
| Kode referral aktif | PASS | 1 aktif | Minimal satu kode promo aktif. |
| Departure batch | FAIL | 0 batch | Minimal satu batch aktif untuk fixture UAT. |
| Akun role Keuangan | FAIL | 0 akun aktif | Minimal satu Admin Keuangan aktif. |
| Target email SMTP | PASS | true | Ada target dokumen ter-render dengan email terhubung; kirim hanya ke mailbox uji. |
| Dokumen finansial rendered | WARN | 21 rendered; 5 unrendered | Dokumen yang diuji ter-render dengan PDF valid. |
| Konsultasi | WARN | 0 record | Minimal satu fixture slot konsultasi. |
| Refund fixture | WARN | 0 request | Uji refund hanya menggunakan fixture staging. |
| Monthly knowledge Published | PASS | 1 published | Minimal satu konten Published untuk uji tampilan. |

Snapshot waktu: 2026-12-30T04:20:00Z. Indikator ini bukan pengganti UAT.

## Checklist A?O

### A. Akun uji dan prasyarat

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Akun pemohon | Siapkan nomor WA dan email khusus QA dengan data sintetis. | Login berhasil; seluruh notifikasi hanya menuju kontak uji. | GO / NO-GO / N/A | ? |
| [ ] | Lima role Admin | Siapkan Super Admin, Admin Keuangan, Admin Konsultan, Admin Verifikator, Admin Viewer di staging. | Role dan kredensial terpisah; kredensial tidak masuk evidence. | GO / NO-GO / N/A | ? |
| [ ] | Prerequisite promo/batch | Sediakan satu kode promo aktif dan satu departure_batch aktif. | Promo dan batch terlihat untuk fixture eligible. | GO / NO-GO / N/A | ? |
| [ ] | Email uji | Hubungkan satu mailbox uji dan periksa status SMTP. | Target uji tersedia; belum ada email keluar. | GO / NO-GO / N/A | ? |

### B. WA OTP, Email OTP, dan pengaitan email

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | WA OTP | Uji OTP benar, salah, kedaluwarsa, retry, dan rate limit pada nomor uji. | Kode valid diterima; invalid ditolak dan rate limit berjalan. | GO / NO-GO / N/A | ? |
| [ ] | Email OTP | Uji OTP email benar, salah, dan kedaluwarsa pada mailbox uji. | Hanya kode aktif yang tepat diterima. | GO / NO-GO / N/A | ? |
| [ ] | Pengaitan email | Hubungkan email uji pada akun yang login via WA. | Email terikat pada akun yang benar tanpa akun duplikat. | GO / NO-GO / N/A | ? |

### C. Form biodata dan split tab Admin

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Form biodata | Isi data sintetis, pilihan kampus/jurusan valid, dan kontak wali bila diwajibkan. | Validasi tepat dan status registrasi sesuai tahap. | GO / NO-GO / N/A | ? |
| [ ] | Tab Data Pendaftar | Buka tab Data Pendaftar dengan role yang berhak. | Pendaftar lengkap tampil sesuai filter dan authorization. | GO / NO-GO / N/A | ? |
| [ ] | Tab Leads login & belum lengkap | Buka tab Leads login & belum lengkap dan cocokkan fixture draft. | Lead incomplete terpisah tanpa duplikasi/kebocoran. | GO / NO-GO / N/A | ? |

### D. Upload lima dokumen dan Ijazah tanpa SKL

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Pasfoto | Upload pasfoto sintetis dengan MIME/ukuran valid. | Tipe pasfoto tervalidasi dan object privat terhubung. | GO / NO-GO / N/A | ? |
| [ ] | Paspor | Upload file paspor khusus uji. | Tipe, ukuran, preview, dan akses sesuai authorization. | GO / NO-GO / N/A | ? |
| [ ] | Ijazah | Upload Ijazah asli untuk fixture; jangan gunakan SKL sebagai pengganti. | Ijazah wajib dan tidak ada pernyataan lama yang menolak SKL. | GO / NO-GO / N/A | ? |
| [ ] | Transkrip | Upload transkrip sintetis. | Tipe dan validasi file benar. | GO / NO-GO / N/A | ? |
| [ ] | Akta kelahiran | Upload akta kelahiran sintetis yang disetujui. | Tipe dan akses dokumen sesuai role. | GO / NO-GO / N/A | ? |
| [ ] | Validasi upload | Uji MIME/ekstensi salah, file rusak, dan ukuran melebihi batas. | File ditolak tanpa object yatim. | GO / NO-GO / N/A | ? |

### E. Referral Step 3 dan diskon PDF pendaftaran/Platinum

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Referral Step 3 | Masukkan kode referral aktif, lalu kode invalid/kedaluwarsa. | Kode aktif diterima; kode invalid ditolak. | GO / NO-GO / N/A | ? |
| [ ] | Diskon pendaftaran | Gunakan fixture referral dan buka invoice/PDF pendaftaran. | Nominal dan baris diskon PDF sesuai snapshot. | GO / NO-GO / N/A | ? |
| [ ] | Diskon Platinum | Pilih Platinum eligible dan periksa tambahan diskon referral. | Diskon satu kali; UI/order/PDF konsisten. | GO / NO-GO / N/A | ? |
| [ ] | Kuota promo | Uji batas kuota dan retry pada fixture staging. | Kuota tidak terlampaui; penggunaan idempotent. | GO / NO-GO / N/A | ? |

### F. Pembayaran Rp2 juta, deadline 24 jam, bukti, review, reopen, expiry

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Nominal invoice | Buat fixture pendaftaran baru di staging. | Nominal awal Rp2.000.000 sesuai kontrak. | GO / NO-GO / N/A | ? |
| [ ] | Deadline | Periksa jatuh tempo dari waktu pembuatan invoice. | Tepat 24 jam dan zona Asia/Jakarta benar. | GO / NO-GO / N/A | ? |
| [ ] | Bukti bayar | Upload bukti_bayar sintetis untuk invoice uji. | Bukti privat, pending review, dan terhubung ke payment. | GO / NO-GO / N/A | ? |
| [ ] | Review | Admin Verifikator approve/reject fixture bukti. | Status dan audit event sesuai keputusan. | GO / NO-GO / N/A | ? |
| [ ] | Reopen | Untuk bukti ditolak, uji reopen/resubmit. | Bukti baru menjadi current; histori lama tetap terlacak. | GO / NO-GO / N/A | ? |
| [ ] | Expiry | Uji expiry dengan waktu simulasi di staging. | Expired tepat waktu; Production tidak berubah. | GO / NO-GO / N/A | ? |

### G. Transisi Approved tanpa crash

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Render Approved | Login sebagai fixture Approved dan buka portal mahasiswa. | DeparturePaymentSection tampil tanpa ReferenceError. | GO / NO-GO / N/A | ? |
| [ ] | Refund kosong | Mock endpoint refund mengembalikan array kosong. | UI stabil; tidak ada refunds is not defined. | GO / NO-GO / N/A | ? |
| [ ] | Refund berisi | Gunakan fixture/mock satu item refund. | Riwayat tampil dan aksi tetap mengikuti izin. | GO / NO-GO / N/A | ? |
| [ ] | Console browser | Pantau Console dan Network saat transisi Approved. | Tidak ada pageerror, chunk error, atau HTTP 5xx. | GO / NO-GO / N/A | ? |

### H. Paket keberangkatan, cicilan, departure batch, H-45

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Paket/eligibility | Periksa paket aktif untuk kampus/jurusan fixture. | Paket tidak eligible tidak dapat dipilih; harga konsisten. | GO / NO-GO / N/A | ? |
| [ ] | Departure batch | Hubungkan order fixture ke batch aktif. | Batch dan periode tampil sesuai aturan. | GO / NO-GO / N/A | ? |
| [ ] | Cicilan | Submit cicilan/bukti uji lalu review dengan role berhak. | Paid, remaining, event cicilan konsisten. | GO / NO-GO / N/A | ? |
| [ ] | H-45 | Uji pelunasan H-45 dan exception terotorisasi. | Pembatasan dan exception berlaku; tidak ada bypass. | GO / NO-GO / N/A | ? |

### I. PDF multi-signature dan Storage 0 orphan

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Render PDF | Prerender dokumen finansial fixture yang valid. | Nomor, amount, dan snapshot dokumen benar. | GO / NO-GO / N/A | ? |
| [ ] | Multi-signature | Periksa seluruh signature wajib untuk jenis dokumen. | Signature valid dan tanpa placeholder. | GO / NO-GO / N/A | ? |
| [ ] | Storage mapping | Cocokkan storage_bucket/storage_path dengan object. | Tidak ada storage_path hilang atau orphan bucket dokumen finansial. | GO / NO-GO / N/A | ? |
| [ ] | Hash integrity | Bandingkan checksum metadata dengan file unduhan uji. | Hash cocok dan PDF tidak rusak. | GO / NO-GO / N/A | ? |

### J. SMTP dry-run dan satu email asli

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | SMTP readiness | Periksa status konfigurasi tanpa menampilkan secret. | Status siap terlihat tanpa membocorkan kredensial. | GO / NO-GO / N/A | ? |
| [ ] | Dry-run | Preview recipient/template/attachment tanpa dispatch. | Tidak ada email keluar. | GO / NO-GO / N/A | ? |
| [ ] | Satu email uji | Setelah persetujuan eksplisit, kirim satu dokumen ke mailbox uji. | Satu email diterima; outbox/event tidak duplikat. | GO / NO-GO / N/A | ? |

### K. Refund dan NON_REFUNDABLE biaya pendaftaran

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Biaya registrasi | Periksa kontrak dan respons API biaya pendaftaran. | Biaya pendaftaran tetap NON_REFUNDABLE. | GO / NO-GO / N/A | ? |
| [ ] | Refund paket | Gunakan fixture staging untuk kategori pengecualian valid. | Gross/deduction/net, keputusan, bukti, audit konsisten. | GO / NO-GO / N/A | ? |
| [ ] | Refund RBAC | Uji request/decision/evidence/transfer pada role diizinkan dan ditolak. | Role tidak berhak ditolak; tidak ada bypass. | GO / NO-GO / N/A | ? |

### L. Promo bulanan dan Monthly Knowledge

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Materi Published | Tampilkan konten bulanan Published di Portal/Admin. | Periode, tier, versi, dan konten benar. | GO / NO-GO / N/A | ? |
| [ ] | Promo bulanan | Uji promosi fixture eligible pada periode aktif. | Diskon hanya untuk target valid; audit tercatat. | GO / NO-GO / N/A | ? |

### M. Konsultasi dan notifikasi

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Booking konsultasi | Pilih slot konsultasi fixture yang tersedia. | Tidak double-booking; waktu Jakarta benar. | GO / NO-GO / N/A | ? |
| [ ] | Notifikasi konsultasi | Periksa status outbox di staging tanpa kontak nyata. | Status delivery/retry dapat diaudit tanpa duplikat. | GO / NO-GO / N/A | ? |

### N. Retensi, Arsipkan, Restore, Hapus Lead Kosong, Hapus Permanen

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Retention preview | Preview fixture lama di staging; jangan eksekusi di Production. | Eligible/blocked/legal hold/suppression akurat. | GO / NO-GO / N/A | ? |
| [ ] | Arsipkan | Arsipkan satu fixture dengan alasan valid via Super Admin. | Record diarsipkan dengan audit event. | GO / NO-GO / N/A | ? |
| [ ] | Restore | Pulihkan fixture yang diarsipkan. | Record dan akses pulih; jejak arsip tetap ada. | GO / NO-GO / N/A | ? |
| [ ] | Hapus Lead Kosong | Uji lead sintetis yang memenuhi kriteria. | Hanya lead eligible dihapus dan audit tercatat. | GO / NO-GO / N/A | ? |
| [ ] | Hapus Permanen | Uji fixture staging tanpa legal hold dan dengan konfirmasi. | Role, audit, relasi, cleanup Storage tervalidasi. | GO / NO-GO / N/A | ? |

### O. RBAC lima role, backup off-site, restore drill, privasi/consent

| Selesai | Test case | Langkah uji | Ekspektasi | Keputusan | Evidence sanitized |
|---|---|---|---|---|---|
| [ ] | Super Admin | Uji aksi sensitif dan manajemen sistem pada staging. | Aksi sensitif memerlukan sesi, role, dan konfirmasi. | GO / NO-GO / N/A | ? |
| [ ] | Admin Keuangan | Uji finance, invoice, pembayaran, paket, refund. | Hanya permission Finance; tidak dapat mengakses aksi role lain. | GO / NO-GO / N/A | ? |
| [ ] | Admin Konsultan | Uji lead, konsultasi, dan follow-up. | Tidak memiliki akses finance/destructive admin. | GO / NO-GO / N/A | ? |
| [ ] | Admin Verifikator | Uji verifikasi biodata, dokumen, pembayaran. | Tidak dapat ubah master sensitif atau hapus permanen. | GO / NO-GO / N/A | ? |
| [ ] | Admin Viewer | Uji seluruh area read-only. | Semua mutasi ditolak. | GO / NO-GO / N/A | ? |
| [ ] | Backup off-site | Periksa workflow harian/mingguan, enkripsi, upload, artifact. | Backup berhasil; checksum/metadata tersedia. | GO / NO-GO / N/A | ? |
| [ ] | Restore drill | Pulihkan backup di project/lingkungan terisolasi, bukan Production. | Database dan Storage pulih serta evidence integritas tersedia. | GO / NO-GO / N/A | ? |
| [ ] | Privasi dan consent | Tinjau privacy notice, consent pemrosesan, wali, follow-up, promo terpisah. | Persetujuan granular, versi/waktu, withdrawal dapat diaudit. | GO / NO-GO / N/A | ? |

## Sign-off

| Peran | Initial internal | Keputusan | Tanggal | Notes sanitized |
|---|---|---|---|---|
| QA Lead | ? | GO / NO-GO | ? | ? |
| Product Owner | ? | GO / NO-GO | ? | ? |
| Engineering Lead | ? | GO / NO-GO | ? | ? |
| Security/Privacy Reviewer | ? | GO / NO-GO | ? | ? |
| Release Manager | ? | GO / NO-GO | ? | ? |

## Definisi keputusan

- **GO**: semua test kritikal lulus, blocker P0/P1 ditutup, evidence tersedia.
- **NO-GO**: crash, auth bypass, 5xx, mismatch keuangan, data loss, backup/restore gagal, atau blocker privacy/security.
- **N/A**: tidak berlaku, disertai alasan dan persetujuan QA Lead.
