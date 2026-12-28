# KDJ Production Release Gate

## Scope
Setiap production release harus menggunakan satu commit SHA yang sudah merge ke main. CI wajib lulus untuk SHA yang sama dan approval harus mengacu pada SHA itu, bukan HEAD yang berubah setelah approval.

Workflow release-gate.yml di kedua repository memvalidasi SHA, memastikan commit merupakan ancestor main, menginstal dependency dari lockfile, menjalankan audit dan regression tests, lint/build untuk Portal atau syntax validation untuk Bot, lalu meminta GitHub Environment production. Workflow ini sengaja tidak melakukan deployment.

## Kontrol eksternal wajib
Audit 12 Desember 2026: CI sudah tersedia, tetapi integrasi GitHub yang terhubung tidak mengizinkan pemeriksaan atau perubahan branch protection. Portal juga terhubung ke Vercel dan merge ke main sebelumnya memicu deployment Production otomatis. Release gate belum efektif sampai owner mengunci jalur eksternal berikut:

1. Lindungi branch main: wajib Pull Request, minimal satu approval, wajib seluruh CI checks, branch harus up-to-date, blok force-push dan deletion, serta batasi bypass.
2. Buat GitHub Environment production; wajib reviewer owner/Super Admin, cegah self-review, batasi admin bypass jika tersedia.
3. Pastikan Git-connected deployment dari main di Vercel tidak otomatis mencapai Production. Preview boleh otomatis; promotion Production harus manual untuk SHA yang persis sama dengan SHA yang mendapat approval.
4. Jangan mengaktifkan auto-deploy VPS Bot dari push. Deployment VPS tetap manual dan tercatat.
5. Uji kontrol dengan perubahan non-produksi dan simpan bukti bahwa Production tertahan sebelum approval.

**Sebelum konfigurasi eksternal di atas diuji, workflow ini hanya menjadi quality/approval record; workflow ini tidak mencegah auto-deployment Vercel.**

## Urutan release
1. Buka PR dengan ringkasan perubahan, CR/CIR bila business rule atau scope berubah, risiko, DB/API/RBAC impact, regression evidence, deployment plan dan rollback reference.
2. Reviewer memeriksa diff, lockfiles, migration source, authorization, observability, data privacy dan tests.
3. Semua CI harus hijau. Jangan skip audit, lint, build atau tests.
4. Jalankan Release Gate dari main dengan exact merged SHA.
5. Approver memverifikasi artifact, migration order, UAT, backup dan rollback plan.
6. Terapkan migration yang telah ditinjau sebelum code yang bergantung padanya, dengan backup/restore point dan checksum.
7. Uji Preview/candidate dan smoke tests.
8. Promosikan SHA yang sama. Jangan mengganti dengan commit yang lebih baru.
9. Jalankan post-deploy verification dan catat deployment ID, SHA, actor, environment, WIB/UTC time, health result dan rollback reference.

## Portal — Vercel
Smoke test wajib: OTP login, owner scoping, Admin RBAC, upload/download dokumen, invoice/kwitansi, PDF signature/hash, payment progress/outbox, Admin System dan health endpoint. Jangan aktifkan worker financial-document atau FU sebelum provider assets, UAT dan approval tersedia.

Jika health atau authorization regression, rollback ke deployment Vercel terakhir yang diketahui sehat. Jangan menghapus atau membuat ulang record keuangan untuk memperbaiki UI.

## Bot — VPS
1. Verifikasi WhatsApp CONNECTED, heartbeat fresh, HTTP health, systemd status/restart count, resource headroom dan tidak ada stale outbox lease.
2. Buat backup root-only bertimestamp untuk /opt/kdj-wa-bot, systemd unit dan protected env file. Pertahankan LocalAuth dengan owner/permission semula dan checksum terpisah. Jangan tampilkan secret dalam log/chat/Git.
3. Stage exact approved commit dan production dependencies. Jangan ubah .env, LocalAuth, session/cache state atau service identity.
4. Jalankan npm ci --omit=dev, production audit dan syntax/regression validation.
5. Restart terkontrol hanya setelah approval dan backup diverifikasi.
6. Verifikasi systemd active, HTTP health, WhatsApp CONNECTED, heartbeat fresh, tidak ada restart loop dan tidak ada unhandled error baru. Gunakan nomor test ber-consent untuk pengujian pesan.
7. Jika gagal, pulihkan backup yang tepat. Jangan hapus LocalAuth atau scan QR baru tanpa diagnosis/otorisasi.

## Rollback dan release record
Rollback dipicu oleh health failure, WhatsApp bukan CONNECTED, migration mismatch, security/RBAC regression, PDF checksum invalid atau delivery state inconsistent. Catat alasan, waktu, approver, before/after SHA/deployment ID, backup checksum, incident ID dan smoke test. Jangan melakukan drop/delete data production sebagai rollback improvisasi.

## Status kontrol — 12 Desember 2026
- CI checks: tersedia.
- Manual exact-SHA release workflow: source sudah ditambahkan pada kedua repository.
- GitHub branch protection: belum dapat diverifikasi/diaktifkan melalui integrasi ini.
- GitHub Environment production reviewer: belum dapat diverifikasi/diaktifkan melalui integrasi ini.
- Vercel auto-production deployment: masih perlu dikunci oleh owner.
- VPS Bot deployment: tetap manual; perubahan ini tidak merestart service production.