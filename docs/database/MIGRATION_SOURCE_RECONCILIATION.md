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


## Issuer signature asset version reconciliation

- Historical issuer snapshots currently in Production bind to signature hash `82b765625730ec6ab70e9bc0f093ad1c40c3d0d4f643074e22596c9e07ba4c51`.
- Owner-authorized replacement asset for signatory Cyntia Nabila is stored in Vercel Sensitive secrets (Production and branch-scoped Preview only), SHA-256 `eb3b78ea4b4efd8c439ddd93c386e902e9da9eb27539b979c53f9617f4dfb835`.
- The historical issuer asset was recovered at the owner private-assets path and independently rehashed to the exact historical SHA-256. It is stored separately as Vercel Sensitive secret `KDJ_ISSUER_SIGNATURE_LEGACY_BASE64` (Production and branch-scoped Preview only).
- New forward migration `20261212140000_kdj_financial_document_issuer_signature_v2.sql` updates only the issuer signature hash constant used by future `kdj_create_financial_document` snapshots. Existing immutable documents are not updated.
- Renderer validates both `logo_sha256` and `signature_sha256`. A mismatch returns a controlled 409; the renderer does not silently substitute another signature.
- Existing three Production documents still have the historical hash and no rendered storage path. The exact historical PNG has been recovered and renderer source selects the asset matching the immutable snapshot hash. This code is still on the Draft feature branch and is not deployed; the three documents have not yet been rendered. Existing snapshots remain untouched.

## Follow-up consent prompt v3 migration

File `supabase/migrations/20261212220000_kdj_followup_consent_prompt_idle_v3.sql` introduces a separate, database-claimed consent-prompt worker. It is **not applied** to Production.

Eligibility is intentionally narrow: an Admin-confirmed `DINGIN + NORMAL` lead, a current `ACTIVE / ai_mode` conversation snapshot, and last inbound between 23h45 and strictly less than 24h ago. `PROSPEK`, unconfirmed classifications, new inbound, HUMAN handover, registration progress, active booking, opt-out, Admin stop, safe-mode and paused FU module are excluded. The migration uses a per-phone advisory lock, durable claim token and lease, sequence/message binding, a send-start marker and a persisted SENT/FAILED/UNKNOWN outcome. A send that may already have occurred is recorded as UNKNOWN and is not automatically retried.

The replacement consent RPC preserves existing v2 Portal consent text and opt-out behavior while allowing the exact v3 WhatsApp prompt text. Historical v2 events and prompted-at fields are not rewritten. The isolated PGlite contract test covers the eligibility window, PROSPEK/HUMAN/booking exclusion, leases, stale claim rejection, at-most-once send-start, consent finish, existing Portal v2 consent compatibility and global safe mode.

## Financial Outbox non-deliverable status guard

File supabase/migrations/20261212233000_kdj_financial_document_outbox_superseded_guard.sql is a forward-only source change, NOT applied to Production. It restricts Outbox claim to documents with status ISSUED or PAID; immediately terminally fails pending rows whose document is SUPERSEDED, VOID, or otherwise not deliverable, and appends an event without incrementing attempts. A status-change trigger applies the same protection to future transitions. A service-role-only RPC rechecks the outbox claim token and current document status just before the Bot calls WhatsApp, and the internal render route rejects non-deliverable status. The Admin resend RPC also rejects those documents.

Production was inspected read-only and had 11 pending Outbox rows, all with attempts=0, no lease, no sent timestamp and no rendered PDF; two link to SUPERSEDED invoices. None were edited or sent during this work. On a separately approved migration release, the one-time cleanup in the migration will mark those two non-deliverable pending rows FAILED with an audit event (zero attempts incremented), while valid ISSUED/PAID rows remain eligible.


## Jordan/Yemen phone migration — original source restored

Production `schema_migrations` identifies the applied version as
`20261125035817_support_jordan_yemen_whatsapp_numbers`, immediately before
`20261125064651_kdj_financial_documents_v1`.

The original source artifact was found read-only at:
`C:\\Users\\umair\\KDJ-intl-phone-support\\portal-kdj\\supabase\\migrations\\20261125033451_support_jordan_yemen_whatsapp_numbers.sql`.

The two helper definitions were compared with the supplied read-only Production
function definitions. The normalization/alias algorithms, accepted and rejected
number patterns, `LANGUAGE plpgsql`, `IMMUTABLE`, empty `search_path`, and
`REVOKE ALL` grants match. The original SQL was copied byte-for-byte to:
`supabase/migrations/20261125035817_support_jordan_yemen_whatsapp_numbers.sql`.

- Original source SHA-256: `74EAF5F6FF037E4E2E46B6B6E600B0F90A4AA78049798B84AC07E08D669D49E8`.
- Reconciled file SHA-256: `74EAF5F6FF037E4E2E46B6B6E600B0F90A4AA78049798B84AC07E08D669D49E8`.
- Byte identity: **MATCH**; source file remained unchanged.
- Provenance: source filename version `20261125033451` → applied Production version
  `20261125035817`, using the existing migration timestamp-reconciliation convention.

**CRITICAL — ALREADY APPLIED IN PRODUCTION. NEVER RUN THIS MIGRATION MANUALLY AGAIN.**
The local copy exists to restore the historical migration chain for disposable
local replay/recovery only. It must not be re-applied to Production or any
database already containing this version.
