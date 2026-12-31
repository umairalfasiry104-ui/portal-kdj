# CR/CIR ? Addendum Alur Pendaftaran Mahasiswa 6 Halaman KDJ v1.0

- **Tanggal revisi:** 2026-12-31 (31 Desember 2026)
- **Status:** DRAFT PR ? menunggu review; tidak mengizinkan merge atau deploy Production
- **Scope:** aplikasi Portal Mahasiswa, validasi server-side, tes kontrak, dan dokumentasi alur pendaftaran
- **Authority:** spesifikasi final alur 6 halaman yang ditetapkan Owner pada 31 Desember 2026
- **Parent record:** CR/CIR Registration Payment Gate & Student Progress Lifecycle v1.0 (12 November 2026)

## 1. Hubungan dengan dokumen sebelumnya

Addendum ini adalah referensi alur pendaftaran terkini untuk implementasi Portal. Addendum ini menggantikan ketentuan alur pendaftaran dan tarif yang lebih lama sejauh bertentangan dengan enam halaman di bawah ini. Catatan implementasi, migrasi, dan evidence historis pada dokumen parent tetap disimpan sebagai sejarah; tidak dihapus atau ditulis ulang.

File sumber penuh KDJ_PRD_v1.0_Final_2026-12-18.docx yang dirujuk oleh dokumen Wave 01 tidak ditemukan sebagai file tracked di repository pada audit 31 Desember 2026. Karena itu, dokumen ini menjadi addendum flow yang dapat direview dalam repository, bukan klaim bahwa DOCX master eksternal telah diedit.

## 2. Autentikasi utama

- Email OTP adalah alur masuk utama Portal Mahasiswa.
- Endpoint Email OTP yang saat ini tersedia di repository adalah /api/auth/request-email-otp dan /api/auth/verify-email-otp.
- UI tetap menyediakan WhatsApp OTP sebagai opsi alternatif. Backend WA OTP tetap aktif dan dipertahankan; endpoint /api/auth/request-otp dan /api/auth/verify-otp masih merupakan rute WhatsApp pada implementasi saat ini.
- Nama endpoint historis tersebut tidak boleh disamakan dengan endpoint Email OTP tanpa perubahan kontrak API yang terpisah.

## 3. Kontrak enam halaman

### Halaman 1 ? Isi Data Diri

Memuat identitas calon mahasiswa, informasi paspor sesuai status kepemilikan, data orang tua/wali, dan nomor WhatsApp. Tombol Simpan & Lanjut hanya menyimpan draft dan berpindah ke Halaman 2. Aksi ini tidak memanggil RPC pembuatan invoice, tidak membuat tagihan, dan tidak memulai tenggat pembayaran 24 jam.

### Halaman 2 ? Pemilihan Kampus & Jurusan

Memuat asal sekolah, tahun lulus, kampus dan jurusan. Pilihan jurusan Umum tetap memerlukan konsultasi Admin; Markaz Lughah tetap tidak menggunakan jurusan. Kode referral tersedia pada halaman ini sebelum konfirmasi. Kode kosong tetap diperbolehkan.

Saat calon mahasiswa menekan Konfirmasi Selesai & Buat Tagihan, server memvalidasi ulang referral aktif, tanggal berlaku, dan kuota. Nilai potongan tidak pernah dipercaya dari client. Hanya pada transisi ini RPC membuat invoice pendaftaran dan menyimpan snapshot tarif dasar, potongan, tipe/kode referral, serta nominal akhir. Transaksi database menentukan initial_submission_at dan deadline_at = initial_submission_at + 24 jam. Pemanggilan berulang mengembalikan invoice existing dan snapshot tanpa mengonsumsi kuota lagi.

### Halaman 3 ? Pembayaran Pendaftaran

Menampilkan status invoice dan pembayaran: PENDING_PAYMENT, PROOF_SUBMITTED, PAID, REVISION_REQUIRED, EXPIRED, atau REOPENED. Menampilkan tarif dasar Rp2.000.000, potongan referral bila digunakan, dan total akhir berdasarkan snapshot database. Rekening tujuan: Bank Syariah Indonesia (BSI), 7169735128, atas nama Yayasan Generasi Cerdas Akhlakul Karimah. Countdown 24 jam menggunakan deadline_at server. Bukti transfer diunggah pada halaman ini dan diperiksa Admin; bukti unggah tidak otomatis berarti lunas.

### Halaman 4 ? Isi Berkas

Halaman ini selalu muncul pada stepper. Sebelum pembayaran pendaftaran PAID, seluruh kontrol unggah dan submit akademik terkunci dengan alasan yang jelas. API upload tetap menolak berkas akademik sebelum PAID sebelum objek Storage dibuat. Setelah PAID, unggah dan penggantian berkas untuk revisi akademik tetap berjalan sesuai status verifikasi; status Submitted/Approved tetap mengikuti lock review yang sudah ada.

### Halaman 5 ? Pemilihan Paket Keberangkatan & Pembayaran Paket

Halaman ini selalu muncul pada stepper. Sebelum syarat terpenuhi, UI menampilkan checklist kekurangan dan menyembunyikan aksi order/pembayaran. Syarat pembukaan: pembayaran pendaftaran PAID, seluruh berkas wajib berstatus approved dan pendaftaran Approved, serta konsultasi jurusan Umum telah diselesaikan sehingga jurusan tidak lagi tertahan sebagai Umum. Setelah terbuka, pemilihan paket, invoice paket, dan pembayaran/cicilan berada pada satu halaman yang sama.

API pemilihan order paket tetap menegakkan gate server-side melalui kdj_select_departure_package; input client tidak dapat melewati syarat PAID, approved documents, eligibility kampus/jurusan, atau konsultasi Umum.

### Halaman 6 ? LOA, Suketmah, Visa, Tiket & Status Keberangkatan

Halaman ini selalu muncul pada stepper. Dokumen yang dipublikasikan Admin ditampilkan dengan status dan versi. Unduhan hanya tersedia ketika order paket berstatus PAID dengan pelunasan 100%; API proxy download memeriksa status ini server-side.

Status progres utama mengikuti urutan TRANSLATION_AND_CAMPUS_REGISTRATION -> WAITING_DEPARTURE -> DEPARTED. Permintaan transisi ke DEPARTED ditolak server-side kecuali order paket berstatus PAID, paid_amount_idr sekurang-kurangnya sama dengan total_amount_idr, remaining_amount_idr nol atau kurang, dan dokumen LOA, Suketmah, Visa, serta Tiket saat ini sudah dipublikasikan. Penolakan mengembalikan HTTP 409 dengan daftar kekurangan Bahasa Indonesia. Transisi sukses tetap dicatat oleh event/audit lifecycle yang sudah ada. Tidak ada override Super Admin pada default flow ini.

## 4. Keputusan referral dan rekening

Sumber nominal referral adalah tabel referral_codes, kolom registration_discount_amount_idr dan aturan active flag, valid_from, valid_until, serta kuota. Nilai promo tidak ditanam permanen pada UI dan tidak diterima dari nominal yang dikirim browser. RPC menyimpan referral_code_snapshot, referral_code_type_snapshot, referral_registration_discount_snapshot_idr, referral_platinum_extra_discount_snapshot_idr, base_amount_idr, discount_amount_idr, dan amount_idr pada kdj_registration_payments.

Audit metadata Production read-only pada 31 Desember 2026 menemukan satu kode GENERAL_PROMO yang aktif, masih dalam periode berlaku, dan belum melewati kuota; potongan pendaftaran pada kelompok kode aktif tersebut adalah Rp500.000. Nilai kode privat tidak dicantumkan. Nominal ini adalah kondisi data saat audit, bukan nilai default yang boleh ditulis ulang oleh client.

## 5. Keputusan database dan backward compatibility

Tidak diperlukan tabel atau kolom baru untuk kontrak ini. Audit skema Production read-only menemukan kolom snapshot tarif/referral pada kdj_registration_payments; paid/total/remaining pada kdj_departure_orders; current version, document_status, published_at pada kdj_student_progress_documents; serta RPC pembuatan invoice, pemilihan paket, dan transisi progres. Perubahan DEPARTED dilakukan sebagai preflight server-side pada satu-satunya route aplikasi yang memanggil RPC transisi; tidak ada DDL/DML Production dalam pekerjaan ini.

Pemetaan existing yang dipertahankan:
- draft_berkas tanpa invoice mendarat di Halaman 2.
- PENDING_PAYMENT, PROOF_SUBMITTED, REVISION_REQUIRED, EXPIRED, dan REOPENED mendarat di Halaman 3.
- PAID yang belum Approved mendarat di Halaman 4.
- Approved mendarat di Halaman 5.
- Approved dengan progress_status DEPARTED mendarat di Halaman 6.
- Tagihan lama dengan snapshot kosong tetap menampilkan nominal historisnya; tidak ada repricing atau backfill otomatis.

## 6. Acceptance dan bukti tes

Tes regresi mencakup: simpan Halaman 1 tidak membuat invoice; konfirmasi Halaman 2 memakai referral server-side dan RPC idempoten; upload akademik ditolak sebelum PAID dan dibuka sesudah PAID; order paket ditolak sebelum pembayaran/berkas terverifikasi dan diterima sesudahnya; DEPARTED ditolak sebelum pelunasan penuh atau empat dokumen wajib dipublikasikan; dan pemetaan draft/payment/Approved/DEPARTED existing.

## 7. Release boundary

Draft PR ini ditujukan untuk review kode, tes, dan Preview saja. Tidak ada merge, perubahan Production schema/data, pengiriman OTP/SMTP nyata, atau deploy manual. Setiap migrasi di masa depan harus melalui gate dan persetujuan tersendiri; addendum ini tidak mengesahkan perubahan database Production.

## Dokumen PRD kanonis untuk ruang lingkup alur pendaftaran

Mulai revisi 2026-12-31, spesifikasi yang berwenang untuk implementasi alur pendaftaran Portal Mahasiswa enam halaman dipelihara di [`docs/operations/PRD_V1.0_REGISTRATION_FLOW_6_PAGE_2026-12-31.md`](../operations/PRD_V1.0_REGISTRATION_FLOW_6_PAGE_2026-12-31.md). Dokumen change-control ini dipertahankan sebagai rekaman keputusan dan bukti perubahan; sejarah serta referensi baseline eksternal tidak dihapus.
