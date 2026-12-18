# CR/CIR — PRD KDJ v1.0 Implementation Wave 01
**Tanggal:** 18 Desember 2026
**Status:** DRAFT — menunggu persetujuan owner dan UAT
**Sumber requirement:** `KDJ_PRD_v1.0_Final_2026-12-18.docx`
**Branch:** `feat/prd-v1.0-compliance`
**Baseline Portal:** `90509f9b271906e3060afc11173b111817d1d764`
**Baseline Bot:** `8b2be722657ab2c6bc8745244a14efb4c4f0befc`

## 1. Tujuan perubahan
Menyelaraskan batas otorisasi Finance/Verifikator dan menyiapkan Bot agar tidak menggunakan provider AI yang belum disetujui oleh Owner. Perubahan ini adalah gelombang implementasi awal, bukan klaim bahwa seluruh PRD telah selesai.

## 2. Dasar keputusan PRD
- Admin Verifikator menangani dokumen; tidak diberi akses data/bukti pembayaran atau tindakan finance.
- Admin Keuangan memegang domain finansial; Super Admin tetap memiliki kewenangan lintas domain.
- AI provider harus melalui evaluasi dan keputusan Owner. Provider tidak boleh dipilih berdasarkan asumsi implementer.
- Sampai provider disetujui, jalur AI dinonaktifkan secara fail-closed; pesan yang memerlukan AI dialihkan ke Admin.
- Mu'tah tidak masuk pilihan kampus aktif.
- FU tetap optional, eksplisit, terpisah dari consent promosi, dan hanya dikirim manual setelah seluruh gate channel/compliance terpenuhi.
- Penetapan dokumen final tidak sama dengan persetujuan deploy Production; release gate dan UAT tetap wajib.

## 3. Perubahan dalam scope Wave 01
### Portal
1. Tambah role `Admin Keuangan` di role catalog dan permission map.
2. Batasi Admin Verifikator pada domain dokumen; seluruh permission finance dan payment proof dihapus.
3. Berikan permission bukti/verifikasi pembayaran, invoice/saldo/reopen kepada Admin Keuangan; tidak memberi permission academic-document atau status-notification retry.
4. Batasi endpoint pembayaran, cicilan, dan monitor H-45 ke Finance/Super Admin; status-notification history/retry hanya Super Admin (default-deny untuk role lain).
5. Batasi payload Finance seperlunya; tidak menambahkan data dokumen pribadi ke DTO.
6. Hapus Mu'tah dari pilihan kampus UI dan allowlist server.
7. Tambah migration lokal untuk role constraint dan empat RPC SECURITY DEFINER yang memvalidasi actor role.

### Bot
1. Hapus ketergantungan langsung pada SDK Google Generative AI dan environment key Gemini dari startup.
2. Tambah adapter contract provider-neutral dengan default `KDJ_AI_PROVIDER=disabled`.
3. Provider selain `disabled` hanya boleh aktif jika adapter terdaftar dan memenuhi kontrak `classifyIntent`, `generateReply`, dan `recommendLeadQualification`.
4. Ketika AI tidak aktif, routing deterministik yang sudah didukung tetap berjalan; kebutuhan klasifikasi/generasi bebas dialihkan ke Admin melalui jalur HUMAN.
5. Status WhatsApp DOWN/AUTH_REQUIRED/DEGRADED dicatat ke `kdj_system_incidents` melalui `kdj_open_system_incident`, dengan fingerprint deduplikasi dan evidence tanpa isi pesan/nomor pelanggan.
6. Tetap mempertahankan HUMAN lock, persetujuan FU eksplisit, opt-out STOP, Cloud API FU gate, dan manual scheduling Portal.

## 4. Dampak dan risiko
| Area | Dampak | Mitigasi |
|---|---|---|
| RBAC Portal | Akun Verifikator kehilangan akses finance yang sebelumnya pernah diizinkan oleh CR 12 Desember | UAT akun per role dan cek server-side/RPC |
| Finance | Role baru tersedia tetapi belum ada akun Finance aktif di DB | Jangan membuat akun/credential tanpa identitas dan persetujuan Owner |
| WhatsApp AI | Balasan generatif otomatis tidak tersedia saat provider disabled | Handover Admin; komunikasikan dampak operasional sebelum rilis |
| Bot routing | Intent yang sebelumnya mengandalkan semantic AI akan masuk HUMAN kecuali terdeteksi deterministik | UAT intent, HUMAN, konsistensi session |
| DB RPC | Tiga finance RPC dialihkan ke Finance/Super Admin; retry status notification dibatasi ke Super Admin | Migration fail-fast, backup, staging integration/negative tests |
| Data/outbox | Perubahan tidak menulis ulang dokumen finansial/outbox/customer data | Tidak ada resend atau bulk update |
| Incident | Watchdog Bot kini membuka/memperbarui incident ketika WhatsApp tidak sehat | Fingerprint tetap, status recovery ditangani Admin; watchdog eksternal masih wajib |

## 5. Database migration
File: `supabase/migrations/20261217222750_kdj_prd_v1_0_finance_role_boundary.sql`

Migration:
- menambahkan `Admin Keuangan` ke `admins_role_check`;
- mengganti predicate actor pada tiga RPC finance (`kdj_admin_review_registration_payment`, `kdj_admin_reopen_registration_payment`, `kdj_admin_review_departure_installment`) dari Super Admin/Verifikator menjadi Super Admin/Keuangan;
- membatasi `kdj_retry_registration_status_notification` menjadi Super Admin saja;
- mengambil definition fungsi saat runtime, mengganti predicate lama yang harus match persis, dan abort jika tidak match;
- tidak membuat akun Admin baru dan tidak mengubah data pembayaran, invoice, receipt, atau Outbox.

**Status:** file tersedia di branch; BELUM diaplikasikan ke Staging atau Production. Signature dan predicate target sudah dicocokkan dengan metadata Production secara read-only.

## 6. Verifikasi yang sudah dilakukan
- Portal `npm test`: PASS, exit code 0.
- Portal `npm run lint`: PASS, exit code 0.
- Portal `npm run build`: PASS, exit code 0 setelah `npm ci` di worktree lokal (tanpa junction).
- Bot `npm test`: PASS, exit code 0.
- Bot `npm run check` dan `node --check` untuk adapter dan message handler: PASS.
- Pemeriksaan source runtime: tidak ada lagi referensi Gemini SDK/key/model pada entrypoint, handler, package manifest/lockfile, atau contoh environment.
- Pemeriksaan metadata Production (read-only): empat RPC target berstatus SECURITY DEFINER dan memiliki predicate lama persis seperti yang diharapkan migration.
- Pemeriksaan metadata Production (read-only): `kdj_open_system_incident` dapat dipanggil service_role; anon/authenticated tidak mendapat EXECUTE.
- Bot incident reporter contract test: deduplikasi fingerprint, tingkat P1/P2, health reset, DB failure surfaced, tanpa customer payload.
- Pemeriksaan role Production (read-only): saat baseline, terdapat satu akun aktif masing-masing Super Admin, Admin Verifikator, Admin Konsultan, Admin Viewer; belum ada Admin Keuangan.
- Portal lockfile: patch transitive `semver` 7.8.5 → 7.8.6 melalui `npm audit fix --package-lock-only`; `npm audit --omit=dev`: 0 vulnerabilities.
- Bot `npm audit --omit=dev`: 0 vulnerabilities.
- Belum ada deploy, migration apply, restart VPS, atau perubahan data live.

## 7. UAT wajib sebelum merge/release
1. Verifikator: tidak dapat melihat daftar pembayaran, proof, invoice, receipt, saldo, retry notification, atau action finance via UI/API/RPC langsung.
2. Finance: hanya dapat mengakses fungsi finance yang didefinisikan; tidak dapat review dokumen akademik, mengelola booking, atau melakukan Super Admin override.
3. Super Admin: akses finance dan override tetap bekerja.
4. Viewer: hanya dapat preview dokumen sesuai PRD; tidak dapat download atau membuka detail keuangan.
5. Negative test untuk semua route dan SECURITY DEFINER RPC, termasuk direct RPC attempts.
6. Bot saat `KDJ_AI_PROVIDER=disabled`: tidak melakukan provider call; known deterministic paths tetap terproses; unresolved query masuk HUMAN dan tidak mendapat balasan generatif.
7. HUMAN state tetap menghentikan AI meski adapter uji aktif.
8. FU hanya tercatat dengan consent eksplisit; promo consent tetap terpisah; STOP, withdrawal, inbound baru, HUMAN, booking, registration, Admin stop, dan safe mode menghentikan/menahan sequence.
9. Admin Portal menghasilkan Daily Report hanya setelah aksi manual; tidak ada pengiriman WA/email otomatis.
10. UAT operasional: inbound WA, recovery autentikasi, status HUMAN, Admin response, bot resume terkontrol, idempotensi, UNKNOWN reconciliation.
11. Uji incident lifecycle: status WhatsApp buruk membuka satu incident; berulang memperbarui record yang sama; recovery terlihat di heartbeat; Admin acknowledgement/resolution harus manual.

## 8. Open Dependencies / release blockers
- Owner memilih provider AI dan menyelesaikan review privacy/data processing, DPA, region, terms, model, pricing, rate limit, uptime.
- Owner/Legal/Engineering mengesahkan kanal WhatsApp resmi untuk inbox utama, template/window, opt-in, dan batas outbound.
- Menyediakan identitas Admin Keuangan dan membuat akun dengan mekanisme Admin resmi; migration tidak membuat akun.
- Menentukan dan memvalidasi kalender libur Admin serta tanggal gelombang keberangkatan confirmed.
- Memeriksa dan merekonsiliasi financial-document outbox PENDING/UNKNOWN satu per satu; jangan melakukan resend massal.
- Melengkapi refund, invoice eligibility, invoice/receipt services dan seluruh acceptance criteria PRD yang belum ada.
- Memverifikasi backup/restore RPO/RTO/retention dan independent watchdog/incident notifications. Bot-side incident recorder bukan pengganti watchdog independen di failure domain lain.
- Menyelesaikan UAT AC-01 s.d. AC-24 dan release gate PRD.
- Memastikan VPS runtime source/deployment dan status WhatsApp aktual melalui akses langsung; baseline audit terakhir menunjukkan WhatsApp `LOGOUT_REAUTH_FAILED` dan status state check stale. Jangan menghapus LocalAuth atau membuat sesi kedua untuk pemulihan.

## 9. Rollback
- Aplikasi: rollback hanya melalui revert commit pada branch rilis setelah konfirmasi dampak.
- DB: gunakan migration rollback terpisah yang mengembalikan role constraint dan predicate lama hanya jika belum ada akun Admin Keuangan/aktivitas finance baru; wajib backup, review, dan persetujuan Owner. Tidak menjalankan rollback otomatis.
- Bot: rollback code harus tetap disertai keputusan eksplisit untuk tidak mengaktifkan Gemini; jangan memulihkan vendor yang belum disetujui secara otomatis.
- Tidak ada rollback atau perubahan Production yang dilakukan dalam Wave 01.

## 10. Persetujuan
| Pihak | Keputusan | Status |
|---|---|---|
| Owner KDJ | Scope & perubahan Wave 01 | PENDING |
| Reviewer teknis | CR/CIR dan migration review | PENDING |
| UAT | AC terkait | PENDING |
| Release authority | Staging/Production deployment | NOT APPROVED |

**Kesimpulan:** Wave 01 sudah diimplementasikan pada branch kerja dan lulus tes kontrak; belum siap dinyatakan release-ready sampai build Portal bersih, CR/CIR disetujui, staging migration/UAT, open dependencies, dan release gate dipenuhi.
