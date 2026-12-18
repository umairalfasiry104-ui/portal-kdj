# KDJ Application-Data Backup Policy

**Policy baseline:** 19 December 2026
**Production project:** faoxkegwhpcuubtiserj (ap-southeast-1)
**Status:** Automated encrypted export implemented; first encrypted local verification completed. GitHub Actions secret and scheduled off-site run must be verified before this policy is marked operational.

## 1. Platform constraint and scope

The KDJ Supabase organization is currently on the Free plan. Supabase does not provide automatic daily database backups or PITR on this plan. Database backups on paid plans are separate from Storage API objects; a database backup does not contain the actual object files.

KDJ therefore uses an application-level export to encrypted GitHub Actions artifacts. This is **not** a physical PostgreSQL backup, PITR, or a complete Supabase project configuration backup.

The export currently contains:
- All readable application tables in the public schema from the fixed Production project reference.
- Primary-key ordered row exports (JSON) and a manifest with table/row counts.
- All Storage buckets and downloaded object contents, including per-object SHA-256, bucket privacy, and object metadata.
- The names, byte lengths, and SHA-256 hashes of SQL migration files from the source release.

The first verified export contained 51 readable public tables, 587 rows, 24 Storage objects across 2 buckets (25,848,892 bytes), and 38 migration files. It excluded one ephemeral authentication-throttle table because the Production API intentionally denies service-role reads, and seven retention tables that had not yet been migrated at the time of the export.

Supabase Auth currently contains zero users. The backup exporter checks this and fails closed if Auth users appear; Auth-user backup/restore must be implemented before any Auth users are introduced. Supabase roles, Vault secrets, project settings, network policies, extension binaries/configuration, internal schemas, and other Supabase platform metadata are not included. The migration inventory and this runbook are required to rebuild the application schema separately.

The application-level export reads tables separately through the Supabase Data API. It is not a transactionally consistent physical database snapshot. Treat it as an application-data recovery source, not as a substitute for PITR.

## 2. Retention schedule

The GitHub Actions workflow .github/workflows/kdj-offsite-backup.yml uses the following schedule (UTC):

| Schedule | Jakarta time | Artifact retention |
|---|---:|---:|
| Daily at 19:30 UTC | 02:30 WIB the following day | 7 days |
| Weekly Sunday at 19:45 UTC | 02:45 WIB Monday | 30 days |

A manual workflow dispatch creates a daily-retention backup.

The public Git repository is not a safe place for plaintext customer data. Only the encrypted archive, its SHA-256 file, and a non-sensitive receipt are uploaded. Encryption uses ephemeral X25519, HKDF-SHA256, and AES-256-GCM. A recipient private key is held outside the repository at:

%APPDATA%\KDJ\backup\recipient-private.pem

The matching public key is committed as scripts/backup-recipient-public.pem. The private key is not stored in GitHub Secrets or in the repository. Its Windows ACL is restricted to the current Windows account. Keep a separately protected offline escrow copy of this private key; losing the only private key makes historical ciphertext unrecoverable.

The workflow enforces a 40 MiB compressed-archive ceiling per run. The last local test archive was 24,870,698 bytes compressed and 24,870,796 bytes encrypted. If the data grows beyond the cap, the workflow intentionally fails instead of exceeding the GitHub Free artifact quota. The configured schedule is estimated to remain below 500 MB total artifacts at the current data volume; monitor actual artifact storage use.

## 3. Security requirements

- SUPABASE_SERVICE_ROLE_KEY is held only as a repository Actions secret. The backup workflow does not run on pull_request events.
- Do not print the Supabase service-role key, GitHub token, recipient private key, or raw database/Storage data in logs.
- Do not upload the unencrypted export folder or .tar.gz file as an artifact.
- The workflow removes plaintext export files and the compressed tar from its runner workspace after encryption. GitHub stores only authenticated ciphertext.
- Do not change the repository visibility or publish a decrypted backup archive.
- Rotate the service-role key if it is exposed or a backup workflow run appears compromised.
- If Auth users, new public tables, buckets, or external indexes/caches are introduced, update scripts/backup/tables.json and the export policy before they enter Production.

## 4. Verification and alerting

Every successful run must produce:
- BACKUP_EXPORT_COMPLETE with table, row, bucket, object, and byte counts.
- ENCRYPTED result using the KDJBKUP1 envelope.
- A GitHub artifact with the expected retention period.
- An encrypted SHA-256 checksum and receipt.

A manual verification on 19 December 2026 compressed a Production export, encrypted it, decrypted it using the local recipient key, and compared SHA-256 hashes. The hashes matched. A one-bit ciphertext modification was also rejected by AES-GCM authentication. This verifies the cryptographic envelope and current export path; it is not a complete application restore drill.

## 5. Recovery procedure

1. Open the appropriate GitHub Actions run and download the encrypted artifact and receipt. Verify the encrypted file hash against the included .sha256 file before decryption.
2. On the authorized recovery workstation, use the local private key to decrypt the archive:

   node scripts/backup/kdj-backup-crypto.mjs decrypt <backup.kdjenc> <backup.tar.gz> %APPDATA%\KDJ\backup\recipient-private.pem

3. Inspect the encrypted archive's receipt and manifest.json after extraction. Confirm source_project_ref, exported_at, table counts, skipped-table reasons, Storage object counts, and migration hashes.
4. Provision a separate recovery Supabase project and apply the exact SQL migration set from the matching Git commit in order. Do not restore this backup over the live Production project as an incident shortcut.
5. Restore data in foreign-key dependency order, accounting for the circular schedule/outbox and payment/proof references. Restore Storage files to their original private bucket paths. Verify table counts, object counts, and object SHA-256 checksums against the manifest.
6. Run Portal/Bot smoke tests and business-critical payment, admin-login, document-download, and scheduling checks against the recovery environment before redirecting traffic.
7. Keep the original encrypted artifact until the recovery is formally accepted, then delete temporary plaintext export files from the recovery workstation.

**Recovery targets:** the daily backup offers a nominal maximum data-loss window of 24 hours (RPO) once the daily schedule is running. A 4-hour RTO is a planning target only and has not yet been demonstrated by a full restore drill. Do not claim RPO/RTO compliance until a timed recovery drill is recorded.

## 6. Backup purge and evidence

GitHub Actions artifact retention automatically expires daily artifacts after 7 days and weekly artifacts after 30 days. No manual deletion workflow is needed or enabled. The per-run 40 MiB cap prevents unbounded artifacts and gives a maximum planned footprint below the GitHub Free quota at current volumes.

Keep the run receipt, workflow run URL, encrypted checksum, export manifest, and Evidence Ledger entry. These do not contain raw customer messages or decryption keys.

## 7. Known gaps

- Auth-user backup/restore is not implemented; exporter fails closed if Auth users become nonzero.
- Export is per-table application data, not a transactionally consistent database snapshot and not physical backup/PITR.
- A full timed restore drill to a separate Supabase project is not yet complete.
- The recipient private key needs a separately secured offline escrow copy.
- Backup storage is in GitHub Actions artifacts on the same GitHub account/repository, not an independent cloud account. A second off-site destination is a future resilience improvement.
