# Database Migration Source Reconciliation

Project produksi: `faoxkegwhpcuubtiserj`. Audit: 12 Desember 2026.

## Migration versions

| Version produksi | Nama di Supabase history | Source Git | Status |
|---|---|---|---|
| 20261116035042 | restore_bot_conversation_snapshot_fields | Tidak ditemukan di seluruh branch/ref yang tersedia atau pencarian file SQL lokal | **BLOCKED** — source asli belum ditemukan; objek target historis belum cukup dibuktikan |
| 20261125035817 | support_jordan_yemen_whatsapp_numbers | Tidak ditemukan sebagai file migration; efek live diobservasi | **RECONSTRUCTION REQUIRED** — fungsi phone dan constraint harus direkonstruksi dari snapshot production, bukan menebak |
| 20261125064651 | kdj_financial_documents_v1 | Source berhasil dipulihkan dari branch arsip `feature/kdj-pdfkit-invoice-receipt-20261119`, file aslinya bernama 20261125040000 | **RECOVERED / CONTRACT-TESTED** — file disimpan dengan version yang tercatat di Supabase. Asal dan timestamp drift dijelaskan di bawah |
| 20261204141447 | kdj_monthly_knowledge_v1 | Nama file di main sebelumnya 20261204150000 | **ALIGNED** — nama file sekarang sama dengan version di Supabase history |
| 20261212032103 | kdj_registration_status_notification_outbox_20261212 | Nama file di main sebelumnya 20261212025717 | **ALIGNED** — nama file sekarang sama dengan version di Supabase history |

## Financial-document migration — source recovery evidence

File `supabase/migrations/20261125064651_kdj_financial_documents_v1.sql` dipulihkan dari branch arsip yang memuat file bernama `20261125040000_kdj_financial_documents_v1.sql`. Nama file diganti agar cocok dengan version yang benar-benar tercatat pada Supabase migration history; SQL-nya tidak dijalankan ulang.

Kecocokan terhadap schema Production diverifikasi untuk:
- Empat tabel: counters, documents, append-only events, WhatsApp outbox.
- RLS ON keempat tabel; tidak ada policy; SELECT anon/authenticated ditolak; service_role memiliki akses sesuai fungsi worker.
- Storage bucket `kdj-financial-documents`: private, hanya PDF, batas 10 MiB.
- Event triggers pada registration-payment dan departure-payment; immutability dan append-only triggers.
- Financial RPC yang diperiksa: SECURITY DEFINER dengan empty search_path; EXECUTE ditolak untuk anon/authenticated dan diberikan ke service_role.
- PGlite migration contract menguji invoice registrasi, invoice package, kuitansi pembayaran terverifikasi, invoice saldo tersisa, penggantian invoice, idempotensi event, serta aturan akses.

Catatan provenance: source arsip masih memiliki timestamp filename yang berbeda. Migration history hanya menyimpan version/name, bukan byte checksum SQL historis. Karena itu artefak ini adalah source yang dipulihkan dan divalidasi terhadap perilaku/schema yang ada, bukan klaim checksum byte-for-byte identik dengan file yang pertama kali dieksekusi pada Production.

CR/CIR v0.5 dari branch arsip ikut disimpan sebagai dokumen konteks. Dokumen itu mencatat migration diterapkan ke Production pada 25 November 2026 serta status worker tetap disabled.

## Jordan/Yemen migration — effects observed, source missing

Production saat ini menggunakan:
- `private.kdj_normalize_supported_phone(text)`
- `private.kdj_supported_phone_aliases(text)`
- Beberapa fungsi lifecycle/follow-up yang memvalidasi nomor lokal +62, +962, +967.
- CHECK constraints pada follow-up profiles/jobs/events, consent/control events, lead qualification events, guardian WhatsApp, identity mapping, dan tabel terkait.
- `private.booking_customer_approvals` constraint yang mengizinkan nomor Jordan/Yemen.

Fungsi dan constraint live sudah diinspeksi melalui `pg_get_functiondef` dan `pg_get_constraintdef`. Daftar tersebut harus menjadi dasar rekonstruksi terpisah yang versioned. Jangan menyalin hanya dua normalizer function dan menganggap seluruh migrasi lengkap; perubahan juga menyentuh fungsi lain dan constraints.

## Conversation snapshot migration — source missing

Migration sebelumnya `20261109133525_kdj_lead_qualification_fu_final_20261109.sql` sudah membuat tabel dasar `kdj_followup_conversation_state` dan RPC penyimpanan snapshot. Production sekarang memiliki kolom `session_snapshot`, `last_inbound_at`, `last_inbound_message_id`, dan `last_activity_at`. Namun itu belum membuktikan objek apa saja yang ditambah/diubah oleh migration `restore_bot_conversation_snapshot_fields`. Source tersebut tidak ditemukan pada branch lokal, remote refs, file SQL lokal, maupun object/blob Git yang diperiksa.

## Rules for restoring missing migration sources

1. Jangan mengedit tabel histori `supabase_migrations.schema_migrations`, menghapus version record, atau menjalankan migration applied lagi.
2. Pulihkan source asli dari artifact/backup/repo pemilik bila masih ada.
3. Bila source asli tidak tersedia, buat file rekonstruksi dengan nama dan status yang eksplisit, sertakan definisi live, object inventory, checksum/evidence dan review; jangan menyamarkannya sebagai source historis asli.
4. Reconstructed SQL harus diuji pada database disposable terhadap schema, grants, RLS, functions, triggers, storage buckets, constraints, indexes dan contract behavior.
5. Migration yang sudah tercatat applied di Production tidak boleh dijalankan manual lagi.
6. Jangan menjalankan `db reset`/restore drill yang bergantung pada migration chain sampai seluruh source versions tersedia atau baseline restore yang disetujui sudah menggantikannya.

## New migration in this change

`20261212143200_system_incident_recurrence.sql` menambah increment occurrence_count dan event `INCIDENT_REOCCURRED` ke RPC incident yang sudah ada. Migration ini **belum applied** ke Production; jalankan hanya melalui release gate setelah review PR, backup dan validasi test.
