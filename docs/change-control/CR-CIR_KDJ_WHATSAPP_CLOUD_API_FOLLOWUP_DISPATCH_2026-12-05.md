# CR/CIR â€” WhatsApp Auto Follow-up melalui Official Cloud API

**ID:** KDJ-CR-2026-12-05-FU-CLOUD-01
**Tanggal:** 5 Desember 2026
**Sistem:** KDJ Portal + WhatsApp Bot + Supabase Production
**Status:** Implementasi teknis berjalan; release production tetap terkunci
**Pemohon:** System Owner KDJ melalui instruksi percakapan 5 Desember 2026
**Perubahan bisnis:** Aktivasi Follow Up otomatis H+1/H+3/H+7 dengan jalur WhatsApp Business Platform resmi

## 1. Ringkasan Change Request

KDJ meminta aktivasi WhatsApp Auto Follow-up untuk lead yang memenuhi ketentuan consent, idle, klasifikasi final, serta tidak sedang ditangani Admin Human atau menjalani proses pendaftaran/booking.

Implementasi lama hanya mengevaluasi eligibility dan membuat job berstatus HELD_COMPLIANCE. Belum ada dispatcher pengiriman yang terhubung ke job tersebut.

**Keputusan desain:** Pengiriman H+1/H+3/H+7 dilakukan melalui **WhatsApp Business Platform Cloud API**, memakai message template yang telah disetujui Meta. Pengiriman otomatis tidak menggunakan whatsapp-web.js, WhatsApp Web, atau browser session Bot.

Alasannya: Follow-up H+1/H+3/H+7 berpotensi berada di luar 24-hour customer service window. Business-initiated message di luar jendela tersebut harus menggunakan approved template. Pengiriman massal/otomatis melalui jalur WhatsApp Web bukan jalur yang akan dipakai untuk perubahan ini.

## 2. Kondisi Sebelum Perubahan

- kdj_followup_delivery_gate.delivery_enabled = false.
- compliance_status = BLOCKED.
- Belum ada worker outbound Follow Up.
- Evaluator dapat membuat sequence H+1/H+3/H+7, tetapi job ditahan sebagai HELD_COMPLIANCE.
- Consent Portal lama menggunakan KDJ-WA-FU-1.0 dan tidak menyebut batas frekuensi serta jadwal pesan secara eksplisit.
- Data profil, consent, dan job kosong setelah pembersihan data tes production pada 4 Desember 2026.
- Bot aktif saat ini berjalan melalui whatsapp-web.js; session LocalAuth dan cache Chromium adalah bagian dari layanan yang sudah berjalan dan tidak boleh disentuh oleh perubahan ini.

## 3. Tujuan dan Ruang Lingkup

### In scope

1. Dispatcher Cloud API resmi untuk template H+1/H+3/H+7.
2. Worker polling, atomic job claim, lease, attempt counter, provider message ID, dan hasil SENT, FAILED, atau UNKNOWN.
3. Meta Webhook GET verification dan POST signature verification menggunakan App Secret.
4. Penghentian sequence saat pelanggan membalas, serta pencabutan consent saat pelanggan mengirim STOP/opt-out.
5. Pemeriksaan ulang eligibility sebelum request dikirim.
6. Consent Portal versi 2.0 yang eksplisit dan tidak dicentang otomatis.
7. Super Admin release gate, audit event, status worker, daftar balasan pelanggan, dan riwayat perubahan gate pada Admin Portal.
8. Pengujian unit/kontrak dan dokumentasi operasional.

### Out of scope

- Mengganti atau menghapus Bot WhatsApp Web yang sudah berjalan.
- Menghapus/mengganti LocalAuth session, profile Chromium, cache Puppeteer, ataupun konfigurasi layanan Bot existing.
- Mengaktifkan auto-follow-up via whatsapp-web.js.
- Mengirim pesan promosi/marketing di luar konteks follow-up pertanyaan yang disetujui pelanggan.
- Mengubah jadwal konsultasi manual Admin atau menghidupkan kembali Scheduling V2.
- Mengaktifkan delivery production tanpa kredensial Meta, template approval, webhook verification, serta uji channel.

## 4. Aturan Bisnis Baru / Diperjelas

### 4.1 Consent

Consent versi baru:

> Saya setuju menerima maksimal 3 pesan tindak lanjut WhatsApp dari Kuliah di Jordan (KDJ) terkait pertanyaan saya sebelumnya, pada sekitar H+1, H+3, dan H+7 setelah percakapan. Saya dapat menghentikannya kapan saja dengan membalas STOP.

- Versi: KDJ-WA-FU-2.0.
- Checkbox Portal tetap optional, tidak dicentang secara default, dan tidak memengaruhi proses pendaftaran.
- Untuk lead WhatsApp, Bot mengirim satu prompt persetujuan setelah balasan pertama pada percakapan AI normal dengan nomor yang sudah diverifikasi. Pelanggan harus membalas persis `SETUJU FU`; mengabaikan prompt tidak memberikan consent dan prompt tidak dikirim berulang kali.
- Jawaban `SETUJU FU` dicatat sebagai consent sumber WHATSAPP dengan ID pesan dan timestamp; balasan `STOP`/opt-out langsung menarik persetujuan.
- Consent lama versi 1.0 tidak dianggap cukup untuk sequence versi baru. Pengguna harus menyetujui ulang.
- Bukti consent menyimpan channel, user ID, timestamp, teks, dan versi.
- Opt-out harus langsung menghentikan seluruh job terjadwal.

### 4.2 Eligibility

Semua kondisi berikut wajib benar:

- Consent aktif versi KDJ-WA-FU-2.0, timestamp/evidence tersedia, belum opt-out, dan tidak dihentikan Admin.
- Pesan inbound terakhir sudah idle minimal 30 menit.
- Conversation state terakhir IDLE dan snapshot state ai_mode.
- Klasifikasi final oleh Admin berwenang: kategori DINGIN, status operasional NORMAL.
- Tidak ada human handover, proses pendaftaran aktif, dokumen pendaftaran, atau booking konsultasi aktif.
- Pemeriksaan diulang tepat sebelum pengiriman, bukan hanya saat job dibuat.

### 4.3 Jadwal dan batas pilot

- Tahap: H+1, H+3, H+7 dari timestamp inbound yang menjadi dasar sequence.
- Jam: Seninâ€“Jumat, 09.00â€“17.00 WIB (Asia/Jakarta).
- Batas pilot: maksimal 10 percobaan pengiriman per hari secara global. Job yang sudah di-claim dan lease-nya masih aktif turut mereservasi kuota agar beberapa worker tidak bisa melampaui batas tersebut secara paralel.
- Penghitungan kuota diserialisasi dengan advisory transaction lock per tanggal Jakarta; send-start yang sudah terjadi tetap dihitung walaupun hasil akhir UNKNOWN/FAILED.
- Maksimal 3 job per batch; satu worker memproses batch secara serial.
- Tahap berikutnya tidak boleh dikirim sebelum tahap sebelumnya berstatus SENT.
- Pesan yang jatuh tempo di luar jam kerja menunggu jendela kirim berikutnya.

### 4.4 Penghentian dan penanganan hasil kirim

- Balasan apa pun pada nomor Cloud API Follow Up menghentikan sequence dan membuat percakapan perlu ditangani Admin Human.
- STOP, BERHENTI, dan pola opt-out yang dikenali mencatat pencabutan consent.
- HTTP 4xx selain 408 yang jelas ditolak provider dicatat FAILED.
- Timeout/network error, HTTP 408/5xx, atau respons provider tanpa message ID dicatat UNKNOWN.
- UNKNOWN tidak boleh dikirim ulang otomatis. Wajib rekonsiliasi manual.
- Lease kedaluwarsa sebelum network request dimulai dapat di-queue ulang secara terbatas (maksimal tiga attempt).
- Lease kedaluwarsa setelah request dimulai menjadi UNKNOWN, bukan retry.
- Gate diblokir akan membatalkan job tertunda dan menghentikan sequence aktif.

## 5. Perubahan Teknis

### 5.1 Portal dan Consent

- app/api/followups/consent/route.js: consent text/version menjadi 2.0. GET menganggap consent aktif hanya bila versinya 2.0.
- app/page.js: menampilkan teks consent baru; checkbox tetap tidak dicentang otomatis.
- app/api/admin/followups/route.js: GET status gate, heartbeat worker, daftar balasan Cloud API, daftar job/profil, dan audit gate. POST menangani approve/block gate serta Admin Stop.
- AdminFollowupsPanel.jsx: menampilkan status worker/gate, form approval metadata (bukan secret), balasan pelanggan, dan riwayat gate.

### 5.2 Bot

File baru:
- lib/followup-cloud-api.js: worker Cloud API, config validation, phone normalization, evaluator, claim, provider request, serta pencatatan hasil.
- lib/meta-followup-webhook.js: GET challenge, HMAC verification, inbound message parsing, deduplikasi melalui RPC, STOP, dan notifikasi Admin.
- lib/http/internal-api.js: integrasi route webhook, raw body capture, polling worker, dan graceful stop.
- index.js: worker Cloud API diinisialisasi terpisah dari WhatsApp Web client.
- .env.example: placeholder konfigurasi Cloud API tanpa secret.
- prompts/05_guardrails_escalation.md: melarang penggunaan WhatsApp Web untuk auto FU dan menetapkan Cloud API sebagai satu-satunya jalur.

### 5.3 Database / Migration

Migration baru:
supabase/migrations/20261204180446_kdj_followup_cloud_api_dispatch_v1_20261205.sql

Perubahan additive:
- Claim token, lease, send-started timestamp, provider message ID, dan template metadata pada kdj_followup_jobs.
- Metadata approval sender dan template pada kdj_followup_delivery_gate.
- kdj_followup_cloud_reply_events untuk event balasan provider.
- kdj_followup_delivery_gate_events untuk audit approve/block.
- RPC claim, mark-send-started, finish, record-cloud-reply, one-time consent prompt claim/finish, dan Admin release-gate.
- Fungsi existing evaluator dan trigger lifecycle disesuaikan agar status default `Leads Baru`/`Lead Baru` tidak salah dianggap sebagai proses pendaftaran. Field biodata/dokumen, status proses setelah lead, human handover, dan booking tetap menghentikan FU.
- RLS aktif; tabel log hanya untuk service_role.
- RPC internal hanya dapat dijalankan service_role, kecuali release-gate yang dipanggil melalui API Admin dengan validasi Super Admin aktif di database.
- Claim/send memerlukan heartbeat worker followup_cloud_api segar (maks. 90 detik).
- Database mengikat sender phone-number ID ke nilai yang disetujui Super Admin.
- Migration secara eksplisit menjaga gate BLOCKED dan delivery_enabled=false.

### 5.4 Konfigurasi VPS

Variabel environment yang dibutuhkan (nilai rahasia tidak pernah disimpan di Git):

- KDJ_FOLLOWUP_CLOUD_API_ENABLED
- META_WA_ACCESS_TOKEN
- META_WA_APP_SECRET
- META_WA_WEBHOOK_VERIFY_TOKEN
- META_WA_PHONE_NUMBER_ID
- META_WA_GRAPH_API_VERSION (default source code: v27.0)
- META_WA_TEMPLATE_LANGUAGE
- META_WA_TEMPLATE_H1
- META_WA_TEMPLATE_H3
- META_WA_TEMPLATE_H7

Worker tetap nonaktif apabila feature flag false atau konfigurasi wajib tidak lengkap. Graph API default v27.0 mengikuti versi terbaru Meta saat 5 Desember 2026. Panduan onboarding, callback, dan tiga isi template disediakan di docs/operations/WHATSAPP_CLOUD_API_FOLLOWUP_SETUP.md.

## 6. Dampak / Change Impact Review

| Area | Dampak | Kontrol |
|---|---|---|
| Arsitektur | Menambah outbound channel Cloud API terpisah | WhatsApp Web tidak diubah sebagai jalur auto FU |
| Database | Kolom, tabel audit/reply, dan RPC additive | RLS/service_role; migration diuji rollback; gate tetap tertutup |
| Portal API | Admin GET/POST dan consent text/version berubah | Auth Portal; mutasi hanya Super Admin |
| Keamanan | Memproses access token, App Secret dan signed webhook | Secret hanya di VPS env; HMAC SHA-256; tidak dicatat ke log |
| Privasi | Menyimpan preview balasan pelanggan | Admin Super Admin only; preview dibatasi 500 karakter |
| Reliability | Ada kemungkinan provider menerima pesan namun status database belum tersimpan | Status UNKNOWN; tidak ada retry otomatis setelah send started |
| Operasional | Perlu WABA sender, templates dan callback URL | Dedicated Cloud API sender terpisah dari nomor Bot Web.js |
| Rollback | Worker dan gate dapat dimatikan | Feature flag false dan Super Admin block gate; schema additive |

### Risiko residual

1. Provider bisa menerima pesan tetapi koneksi terputus sebelum provider message ID diterima. Sistem menandainya UNKNOWN; admin wajib rekonsiliasi dan tidak boleh mengulang otomatis.
2. Webhook terlambat/gagal akan membuat status percakapan lambat berubah. Event provider disimpan secara idempotent; alert admin dan pengecekan callback tetap diperlukan.
3. Approval template Meta dapat dicabut atau berubah. Admin perlu memantau status template dan memblokir gate bila template tidak lagi disetujui.

## 7. Acceptance Criteria

1. Feature flag default false dan database gate default BLOCKED.
2. Config tidak lengkap tidak memulai polling/dispatch.
3. Lead WhatsApp menerima maksimal satu prompt consent versi 2.0 pada percakapan AI normal; hanya balasan eksplisit `SETUJU FU` yang tercatat GRANTED.
4. Gate approval hanya berhasil oleh Super Admin aktif, setelah worker heartbeat sehat, dengan sender ID, tiga template, bahasa, referensi approval, dan alasan audit.
5. Status default `Leads Baru` tetap dikategorikan sebagai lead; evaluator tidak memblokirnya sebagai pendaftaran. Claim tidak mengambil job tanpa consent v2, final DINGIN/NORMAL, idle 30 menit, dan tidak ada handover/pendaftaran/booking aktif.
6. Sender ID dan nama template yang dikirim harus sama persis dengan nilai approval database.
7. Jam dan batas pilot enforced pada database.
8. Duplicate inbound webhook tidak menimbulkan duplikasi event/notifikasi.
9. Pesan masuk biasa menghentikan FU dan mengalihkan percakapan ke Admin; STOP mencatat opt-out.
10. Balasan Cloud API membuat/menandai lead sebagai HUMAN dan menyediakan nomor/tautan chat untuk Admin.
11. Error/timeout setelah send-started tidak dikirim ulang otomatis.
12. whatsapp-web.js tidak memiliki jalur outbound FU.
13. Tests, lint, build dan CI Portal/Bot lulus.
14. Tidak ada pesan pelanggan production yang dikirim pada tahap implementasi atau uji tanpa consent serta template/sender yang disetujui.

## 8. Rollout Plan

1. Review dan uji source code serta migration.
2. Terapkan migration additive sambil menjaga gate BLOCKED.
3. Merge PR Portal dan Bot setelah CI lulus.
4. Deploy Portal dan Bot dengan KDJ_FOLLOWUP_CLOUD_API_ENABLED=false sampai kredensial Cloud API siap.
5. Siapkan dedicated WhatsApp Business sender, access token, App Secret, verify token, dan tiga template H+1/H+3/H+7 di Meta Business Manager.
6. Set env VPS, hidupkan feature flag, verifikasi webhook GET challenge dan signed POST test; worker harus melaporkan heartbeat sehat.
7. Admin Super Admin memeriksa nomor sender dan template yang di-approve, kemudian membuka release gate lewat Admin Portal.
8. Jalankan pilot dengan maksimal 10 pesan per hari pada penerima test yang memberi consent v2. Cek SENT, balasan, STOP, UNKNOWN, dan audit log.
9. Perluas hanya setelah hasil pilot dan monitoring diterima.

## 9. Rollback Plan

- Super Admin menjalankan Block release gate. Sistem menghentikan sequence aktif dan membatalkan job tertunda.
- Set KDJ_FOLLOWUP_CLOUD_API_ENABLED=false pada VPS dan restart service jika worker harus dimatikan.
- Jika callback bermasalah, nonaktifkan webhook delivery/feature flag dan lakukan rekonsiliasi manual pada event.
- Jangan menghapus job/audit trail untuk menyembunyikan hasil pengiriman.
- Schema migration additive; rollback operasional tidak memerlukan penghapusan kolom/tabel.
- Jangan menyentuh WhatsApp Web LocalAuth session atau Chrome cache.

## 10. Status dan Prasyarat Belum Tersedia

Perubahan source, migration, UI, dan runbook onboarding Meta telah masuk main. **Production dispatch belum diaktifkan.**

Prasyarat eksternal untuk aktivasi final:
- Dedicated WhatsApp Business Cloud API sender number yang terpisah dari nomor Bot Web.js.
- Access token, Phone Number ID, App Secret dan Webhook Verify Token Meta.
- Template kdj_fu_h1, kdj_fu_h3 dan kdj_fu_h7 disetujui Meta (APPROVED), language id; teks final tersedia di docs/operations/WHATSAPP_CLOUD_API_FOLLOWUP_SETUP.md.
- Callback https://bot.kuliahdijordan.com/webhooks/meta/whatsapp diverifikasi dan webhook signed POST teruji.
- Bukti approval Meta/reference dan uji pilot dengan consent v2.

Tidak ada token, App Secret, nomor pelanggan, maupun bukti persetujuan Meta yang diarang atau ditanam di source code.

---
**Catatan:** Dokumen ini adalah CR/CIR teknis untuk mengatur implementasi dan go-live bertahap. Status gate tidak berubah menjadi APPROVED hanya karena dokumen ditulis atau kode telah di-merge; perubahan gate memerlukan verifikasi operasional dan tindakan eksplisit Super Admin.
