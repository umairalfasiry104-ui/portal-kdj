# KDJ Lead Data Retention Runbook

**Baseline:** KDJ PRD v1.0 §11.3, §12.3–12.4
**Owner:** Super Admin / KDJ system owner
**Implementation state:** Branch implementation; not yet migrated or deployed to Production.

## 1. Retention policy

- A lead that has not become a registrant is eligible for retention review after 12 months since the latest known interaction/activity.
- The retention workflow is not a blanket deletion of all customer records.
- Registration, payment, refund, financial-document, student-progress, active-HUMAN, future-schedule, and unresolved-notification records are excluded.
- Legal hold excludes the subject from deletion until released by an authorized Super Admin.
- Minimal opt-out suppression must survive deletion so a previously withdrawn customer is not silently opted back in if their number reappears.

## 2. Workflow and authority

1. The daily \`pg_cron\` task runs \`kdj_system_prepare_lead_retention_batch()\`. It creates or reuses a preview batch only. **It never deletes data.**
2. A Super Admin opens **Admin Portal → Monitoring & Tim → Retensi Data Lead** and reviews the current preview, candidate count, masked identity, activity date, and blocked reasons.
3. A Super Admin approves the batch with a reason. Approval is separate from execution.
4. Before execution, the system revalidates status, identity, activity, HUMAN state, schedule, notification outbox, financial references, and legal hold. Candidate state changes are blocked or marked stale.
5. A Super Admin enters the exact confirmation phrase \`HAPUS DATA\` and an execution reason.
6. Database changes are recorded in \`kdj_lead_retention_deletion_log\` and \`kdj_lead_retention_events\`.
7. Document objects are removed through the Supabase Storage API. Failed/pending objects remain in the queue and can be retried; the operation must not be called fully complete while storage cleanup remains pending.

Only an active Super Admin can preview-refresh, approve, execute, set/release legal hold, or retry storage cleanup. Server-side authorization and RPC checks are both enforced. Normal Admin roles and Viewer cannot execute these privileged actions.

## 3. Explicit exclusion rules

A candidate is blocked where the system finds any of the following:

- Active \`HUMAN\` conversation or human handover.
- Future consultation schedule.
- Pending, processing, failed, or unknown booking notification.
- Registration/payment proof/payment event, departure order/installment, financial document, refund-related or H-45 exception evidence, registration status notification, or student-progress evidence.
- An active legal hold.
- An activity timestamp within the 12-month retention window at execution time.
- A profile-only candidate whose phone number has since been linked to a newly created registration.

The workflow limits \`PENDAFTAR\` candidates to the \`Leads Baru\` lifecycle state. A changed lifecycle state blocks the candidate.

## 4. Preserved and anonymized evidence

- Finance, registration, refund, and student-progress records are not deleted by this workflow.
- Consultation schedule records and booking notification outbox rows are retained but anonymized: contact phone/name, free-text topic/notes, and free-text error details are removed or replaced. Status, timing, method, event type, provider message ID, send time, and idempotency key remain for operational evidence.
- Lead qualification/admin decision events are retained as audit evidence for the Admin audit baseline. Phone, free-text rationale, and free-text evidence are redacted; actor, action, category, operational status, and timestamp remain.
- Consent and Admin control events are retained with personal identifiers and free text redacted.
- A lead that has opted out retains only minimum suppression data: phone number, opt-out timestamp, and suppression source. It is not an active FU consent. A database trigger forces any recreated profile for that number to \`consent_granted=false\` and \`sequence_status='STOPPED'\`.
- Non-opted-out lead profiles, transient FU jobs, conversation snapshots, inbound message previews, contact identity links, and OTP records are removed when eligible.

## 5. Storage and backups

- Document object paths are copied to a private cleanup queue before the applicant and document database rows are removed.
- Storage cleanup uses the server-side Supabase Storage API. Results are marked \`DONE\` or \`FAILED\`; failures remain retryable and generate a linked event.
- KDJ's application-data backup policy is documented in `docs/operations/KDJ_BACKUP_POLICY_AND_RESTORE_2026-12-19.md`. The implementation exports public application tables and Supabase Storage to an X25519/AES-GCM encrypted artifact with daily 7-day and weekly 30-day retention. This is not physical PostgreSQL backup/PITR; the workflow must have its GitHub Actions service-role secret configured and a successful off-site run recorded before the backup gate is marked operational.
- Search indexes, external caches, or any future processors must be added to the same deletion evidence workflow if they are introduced. No external index/cache service was found in the Production schema inspection for this implementation.

## 6. Operational monitoring

Review after migration and before enabling the feature in Production:

- \`cron.job\` contains one active job named \`kdj-lead-retention-scan-daily\`. The expression is \`30 19 * * *\` under the verified \`GMT\` cron timezone (02:30 Asia/Jakarta).
- The scheduled function creates a \`PREVIEW\` or \`NO_CANDIDATES\` batch and never directly invokes the execute RPC.
- Check \`preview_summary\` and \`kdj_lead_retention_batch_items\` for eligible and blocked counts.
- Check \`kdj_lead_retention_events\` for batch creation, approval, execution, legal hold, and storage outcomes.
- Check \`kdj_lead_retention_deletion_log\` for actor, reason, entity hash, table/anonymization list, and deletion timestamp.
- Check \`kdj_lead_retention_storage_queue\` for \`PENDING\` and \`FAILED\`; do not treat the batch as fully clean while either remains.
- Investigate unexpected eligible records before approval. Prefer legal hold over executing while a dispute, request, or uncertainty is unresolved.

## 7. Deployment and release gate

This branch change is not a Production approval. Before release:

- Run Portal tests, lint, build, and the isolated PostgreSQL/PGlite retention migration tests.
- Review the migration against the current Production schema and verify all object/storage dependencies.
- Apply the migration only through an explicitly approved Production release.
- Verify the cron job is preview-only and that the initial preview has no unexpected candidate set.
- Do not approve or execute a deletion batch until KDJ has reviewed the initial candidate list and signed off the workflow.
- Verify the GitHub Actions service-role secret is present, obtain a successful encrypted daily backup artifact, and complete a recovery drill against a separate Supabase project. Track the remaining physical-backup/PITR and Auth-user backup limitations separately.
- Record commit, migration version, environment, test results, approver, and timestamps in the Evidence Ledger.

No data is deleted merely by applying the migration or by the daily preview job.
