# CR/CIR — Durable Outbox Notifikasi Status Pendaftar

**Change ID:** KDJ-PORTAL-WA-STATUS-RELIABILITY-2026-12-12-01
**Tanggal:** 12 Desember 2026
**Status:** DEPLOYED TO PRODUCTION — 12 DESEMBER 2026
**Persetujuan owner:** Umair — “Setuju” pada 12 Desember 2026

## 1. Masalah dan tujuan

Ketika Admin mengubah status pendaftar, Portal saat ini menyimpan perubahan terlebih dahulu lalu memanggil Bot /notify-status secara langsung. Bila Bot tidak siap, koneksi gagal, autentikasi ditolak, atau pengiriman gagal, status database sudah berubah tetapi notifikasi dapat hilang dan UI hanya menampilkan peringatan umum.

Perubahan ini menjadikan pencatatan notifikasi status bagian dari transaksi database yang sama dengan perubahan status pendaftar dan dokumen akademik. Pengiriman WhatsApp dilakukan Bot melalui durable Outbox, bukan request synchronous Portal.

Scope hanya perubahan status melalui Admin Portal API /api/admin/pendaftar. Pengiriman notifikasi final-submit dari endpoint pendaftar/customer tidak diubah. Outbox booking dan follow-up tetap terpisah.

## 2. Desain

- RPC baru kdj_admin_update_pendaftar_with_docs_and_notification mengunci pendaftar, memanggil RPC update yang sudah ada, membandingkan status sebelum/sesudah, lalu membuat event Outbox dalam transaksi yang sama jika status pendaftaran/pembayaran berubah.
- Event menyimpan snapshot penerima, nama, status, label, dan catatan untuk menghindari ketergantungan pada data yang berubah setelah event dibuat.
- Event lama PENDING/FAILED yang belum diproses dapat ditandai SUPERSEDED oleh perubahan status lebih baru.
- Bot melakukan claim satu event secara serial per pendaftar, menggunakan lease dan claim token. WhatsApp tidak READY berarti event tetap antre dan worker mencoba kembali setelah Bot READY.
- Hasil sendMessage yang sukses dicatat SENT beserta provider message ID.
- Kegagalan sebelum sendMessage dimulai dapat RETRY dengan backoff terbatas. Timeout/transport error saat pengiriman atau kegagalan acknowledgement database setelah provider menerima pesan dicatat UNKNOWN agar tidak terjadi pengiriman ganda otomatis.
- UNKNOWN hanya dapat dikirim ulang setelah Admin memeriksa chat penerima dan memberikan konfirmasi eksplisit. Retry manual memerlukan alasan, dibatasi tiga kali, serta menolak event yang sudah digantikan snapshot lebih baru.

## 3. Change Impact Review

- **Database:** tabel Outbox baru, RLS aktif, akses tabel dibatasi service_role; RPC claim/finish/retry memiliki ACL eksplisit. RPC transaksi Admin diperluas dengan wrapper baru.
- **Portal API:** tidak lagi mengirim WhatsApp langsung dari route perubahan status; route menerima notification ID dan flag enqueue.
- **Portal UI:** menampilkan riwayat/status antrean dan kontrol retry untuk Super Admin/Admin Verifikator. Tidak menyamakan status PENDING dengan terkirim.
- **Bot:** worker baru, resolver chat identity yang sudah ada, polling terpisah setiap 15 detik dan pemrosesan saat event ready.
- **Keamanan:** retry memakai session Admin server-side dan database memvalidasi role aktif serta alasan. Tidak ada nomor atau payload pelanggan baru yang diambil dari browser.
- **Integrasi:** tidak mengubah schema/API final submit, flow booking, cicilan, atau follow-up.

## 4. Kebijakan status Outbox

| Status | Makna | Tindakan |
|---|---|---|
| PENDING | Menunggu worker/percobaan ulang terkendali | Bot memproses saat READY |
| PROCESSING | Sudah di-claim worker | Tunggu lease/ack |
| SENT | Provider mengembalikan hasil sukses dan ack tercatat | Tidak diulang |
| FAILED | Kesalahan validasi/penerima/permanen atau retry otomatis habis | Admin meninjau |
| UNKNOWN | Hasil eksternal tidak dapat dipastikan | Rekonsiliasi chat wajib sebelum retry |
| SUPERSEDED | Digantikan perubahan status lebih baru | Tidak boleh dikirim ulang |

## 5. Rencana pengujian dan penerimaan

1. Perubahan status dan event Outbox harus commit/rollback secara atomik.
2. Catatan dokumen tanpa perubahan status tidak membuat event notifikasi.
3. Status sama tanpa perubahan tidak membuat event duplikat.
4. Worker tidak mengirim ketika WhatsApp tidak READY.
5. Satu event menghasilkan satu provider send dan tercatat SENT.
6. Gagal sebelum send dijadwalkan ulang dengan backoff.
7. Kegagalan/timeout saat send atau acknowledgement menjadi UNKNOWN, bukan auto retry.
8. Lease expired menjadi UNKNOWN.
9. Retry manual mensyaratkan role aktif, alasan, konfirmasi UNKNOWN, batas percobaan, dan event belum superseded.
10. Status Portal menunjukkan antrean dengan tepat dan tidak mengklaim pesan terkirim sebelum ack.
11. Uji dua worker paralel, perubahan status berurutan, kegagalan Bot, restart staging Bot, dan test WA khusus.

## 6. Rollback

Rollback aplikasi: kembalikan Portal dan Bot ke build sebelumnya yang masih menggunakan direct /notify-status. Sebelum rollback aplikasi, hentikan penggunaan RPC wrapper baru. Rollback database dilakukan hanya setelah antrean dipastikan kosong atau diekspor untuk rekonsiliasi; backup schema dan data Outbox diperlukan. Jangan menghapus row Outbox yang belum SENT tanpa prosedur audit. Penerapan staging wajib memiliki backup, prosedur restore, dan pemeriksaan status worker. Migration dan aplikasi telah diterapkan ke Production pada 12 Desember 2026; bukti deployment dan hasil verifikasi dicatat pada Bagian 7.

## 7. Bukti dan status rilis
- PR Portal #12 merged ke `main`; commit Production `13515c2bec891fb66ddd443dbbf380789de495d4`. Vercel deployment `dpl_Dd847mMw8Z48JEN8iGL9FPtUAGnM` READY pada `pendaftaran.kuliahdijordan.com`.
- Migration `kdj_registration_status_notification_outbox_20261212` telah diterapkan ke Supabase Production `faoxkegwhpcuubtiserj`. RLS aktif, anon/authenticated tidak memiliki akses tabel, RPC internal dibatasi ke service_role; jumlah row Outbox setelah rilis = 0.
- Bot PR #13 merged ke `main` pada commit `260852371c95f5ae60e3b0faee210486b88476a8`. Source Outbox worker dipasang pada VPS dan Bot di-restart secara graceful; service aktif pada PID baru `107852`, WhatsApp `CONNECTED`, `NRestarts=0`.
- Worker polling Outbox terpasang pada interval 15 detik dan dipanggil dalam lifecycle WhatsApp READY. Tidak ada error startup Outbox pada log pascarestart.
- Validasi lokal Portal/Bot lengkap lulus; Portal lint/build lulus. Production smoke test Portal/Bot health mengembalikan OK. Pengujian terarah langsung dengan Node pada source tree VPS untuk 11 skrip worker, consent/order, watchdog, HUMAN handover, health, dan graceful shutdown seluruhnya PASS (exit code 0). Perintah `npm test` standar tetap tidak dapat dijalankan utuh di VPS karena dev-only `cross-env` tidak dipasang pada Production; tidak ada dev dependency yang dipasang hanya untuk tes.
- **Batas UAT:** Outbox saat verifikasi kosong. Belum ada akun/nomor WhatsApp pengujian terpisah, sehingga belum dilakukan pengiriman status nyata end-to-end. Jangan memakai nomor pelanggan sebagai nomor tes.
