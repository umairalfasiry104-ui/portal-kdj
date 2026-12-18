# CR/CIR KDJ — Financial Documents, Incident Recurrence, Release Gate and Migration Reconciliation

**Document:** CR-CIR KDJ v0.6 — draft for owner review
**Date:** 12 December 2026
**Target:** KDJ Portal + WhatsApp Bot + Supabase production project `faoxkegwhpcuubtiserj`
**Status:** Draft; not an approval to deploy.

## 1. Change request

### CR-01 — Invoice and receipt application flow
- Restore PDFKit renderer and KDJ branding from archived source, while preserving current `main` features and test scripts.
- Add customer-owned document listing/download, Admin/Super Admin document overview, internal render API, storage verification and PDF SHA-256 validation.
- Integrate the existing financial-document Outbox worker in Bot, guarded by explicit enablement and WhatsApp readiness. Add database claim filtering, a status-change trigger, a final claim-token authorization check immediately before WhatsApp send, and an internal render-route status guard so SUPERSEDED/VOID documents cannot be delivered.
- Do not change the financial ledger model, payment verification rules, source event generation, or immutable document snapshots.
- No direct DML or manual state edits to the three existing Pending Outbox rows.

### CR-02 — Production release controls
- Add manual exact-SHA release validation workflows for Portal and Bot.
- Require test/audit/lint/build before the production Environment approval job.
- Document branch protection, required reviewers, Vercel promotion control, VPS backup/restart/rollback and post-deployment evidence.
- This repository change does not itself configure GitHub branch protection, Environment reviewers, or Vercel Git Production promotion.

### CR-03 — Incident recurrence
- Connect WhatsApp connection monitor status events to a safe-metadata incident recorder.
- Extend `kdj_open_system_incident` so recurrence increments `occurrence_count`, updates `last_seen_at`, and appends `INCIDENT_REOCCURRED`.
- Retain existing service-role-only RPC permission and empty search_path.
- Add operator runbook and recorder/migration tests.
- OS-level hard process exit still requires host/systemd monitoring; the in-process recorder cannot report after the process has stopped.

### CR-04 — Migration source inventory
- Align two migration file prefixes with versions recorded by Supabase.
- Restore financial-document migration source from archived branch and verify against current Production object inventory plus PGlite contract tests.
- Identify, document and block resets that depend on two historical migrations whose original SQL is not present in available Git refs or local SQL files.

## 2. Change impact review

| Area | Impact | Mitigation |
|---|---|---|
| Portal UI | New customer/Admin invoice and receipt views | Customer owner scoping; Admin RBAC; no-cache responses |
| Portal API | Document list/download/render paths | Owner UUID verified from server session; Super Admin restrictions; internal API key comparison timing-safe |
| PDF/storage | Generate/read immutable PDF | Private storage bucket; deterministic document path; PDF signature checks; SHA-256 validation; no upsert of immutable document |
| Supabase financial ledger | Additive Outbox guard migration; no payment-ledger changes and no document-content/snapshot changes | One-time migration cleanup marks only PENDING rows for non-deliverable documents as FAILED and appends an event. Status-change trigger blocks future pending rows; claim and send authorization remain fail-closed. Not applied to Production. |
| Bot Outbox | Worker integration and deliverability guard | Default disabled; start only under explicit flag; require WhatsApp ready; claim only ISSUED/PAID; fail PENDING rows on SUPERSEDED/VOID; Portal render + final database claim-token authorization; ambiguous send becomes UNKNOWN; no automatic retry of UNKNOWN |
| Incident ledger | New recurrence semantics | Advisory lock; atomic update+event insert; service_role-only function |
| GitHub/Vercel | Manual release gate source | External branch/environment/Vercel settings remain owner tasks until verified |
| Existing production data | No changes | No payment/document/outbox/session rows were edited |
| WhatsApp customer delivery | No messages sent | Owner authorization is confirmed; signature secret is Sensitive in Production and branch-scoped Preview; worker remains disabled pending authenticated UAT and explicit release approval |

## 3. Detailed safety requirements

1. All document reads are owner-scoped or Super Admin-authorized.
2. Rendering requires the authoritative issuer signature configuration `KDJ_ISSUER_SIGNATURE_BASE64`. If absent, API returns 503 and a safe operator message; no unsigned official PDF is generated.
3. The owner-provided signature asset is stored as a Sensitive Vercel secret `KDJ_ISSUER_SIGNATURE_BASE64` in Production and branch-scoped Preview only. Exact lossless alpha-preserving PNG SHA-256: `eb3b78ea4b4efd8c439ddd93c386e902e9da9eb27539b979c53f9617f4dfb835`. Never paste the value into chat or commit it to Git.
4. Worker configuration stays disabled until the signature, endpoint credentials, test recipient consent, UAT and release approval exist.
5. Never deliver to a real customer during testing. Use an explicit consenting test number only after separate approval.
6. Existing Outbox rows are not manually edited. The read-only Production audit found 11 PENDING rows, all with attempts=0, no lease, no sent_at and no rendered PDF. Two link to SUPERSEDED invoices. Migration 20261212233000_kdj_financial_document_outbox_superseded_guard.sql will terminally fail those invalid pending rows (with an audit event and zero send attempts) when separately approved and applied; it does not send or render them.
7. Incident evidence must exclude customer message content, phone numbers, credentials, cookies and raw stack traces.
8. Migration source changes are verified via isolated PGlite tests; applied Production versions must not be re-run manually. The new issuer-signature migration updates only the hash used by future document snapshots. The three existing Production snapshots retain historical hash `82b765625730ec6ab70e9bc0f093ad1c40c3d0d4f643074e22596c9e07ba4c51`. The original private PNG was recovered locally and its SHA-256 matches exactly; it is stored as a separate Vercel Sensitive secret `KDJ_ISSUER_SIGNATURE_LEGACY_BASE64` in Production and branch-scoped Preview. Renderer selects the asset matching each immutable snapshot hash; no snapshot content is rewritten.

## 4. Validation evidence

- Clean Portal install via `npm ci --ignore-scripts`.
- Portal `npm audit`: 0 vulnerabilities.
- Portal regression tests: Admin RBAC, registration/payment ledger, departure payments, Monthly Knowledge, PDF renderer (including exact historical-signature hash selection), financial migration PGlite tests, route/auth contract, incident migration contract, and follow-up consent delay migration PGlite test.
- Portal ESLint and Next.js production build.
- Clean Bot install, `npm audit`, full existing regression suite plus financial Outbox and incident recorder contracts.
- Syntax checks for Bot index, incident recorder and financial Outbox worker.
- Production schema inspection: existing financial tables/triggers/RPC/ACL/private bucket; existing incident tables/RPC; current Outbox queue status audit. New Outbox guard PGlite tests cover SUPERSEDED/VOID, immediate status-change cancellation, claim filtering, admin resend rejection and the final pre-send status check. No Production mutation.

## 5. Deployment and rollback

**No Production deployment is authorized by this draft. The signatory authorization has been confirmed; this does not replace a separate release approval.**

Before a release:
1. Owner has supplied the official issuer signature image and confirmed it is authorized for the issuer signatory name `Cyntia Nabila`. The lossless alpha-preserving PNG (SHA-256 `eb3b78ea4b4efd8c439ddd93c386e902e9da9eb27539b979c53f9617f4dfb835`) is stored as Vercel Sensitive secret `KDJ_ISSUER_SIGNATURE_BASE64` in Production and branch-scoped Preview only. No value is stored in Git.
2. Complete authenticated Portal UAT for customer owner-scoping, Admin controls, PDF storage metadata, checksum and download. Synthetic local PDF rendering has passed; full Preview API UAT is blocked because Preview has no isolated Supabase database/configuration.
3. Complete worker tests with a consenting non-customer test number and prove no duplicate/ambiguous sends.
4. Confirm GitHub branch rules and production reviewer settings; disable/guard Vercel automatic Production promotion.
5. Review/apply the incident recurrence migration through the manual exact-SHA release gate after backup.
6. VPS Bot rollout requires a new complete backup, preservation of LocalAuth and env, exact approved SHA, controlled restart, health/WhatsApp/heartbeat checks and rollback.
7. Preserve evidence: CR/CIR approval, commit SHA, workflow run, migration version, Vercel deployment ID / VPS backup checksum, smoke tests, incident reference.

Rollback:
- Portal: promote last known-good Vercel build; do not mutate ledger data or delete immutable docs.
- Bot: restore exact source/dependency backup and prior service release; retain LocalAuth and environment.
- Database: forward fix or restore from verified restore point; no improvised DROP/DELETE and no rewriting migration history.
- Financial delivery: stop worker; do not retry UNKNOWN without manual provider reconciliation.

## 6. Acceptance criteria

- [x] Owner confirms the supplied signature is authorized for the immutable issuer signatory name `Cyntia Nabila` (confirmation received 12 Dec 2026).
- [ ] Authenticated Portal UAT passed using a designated test applicant. Preview health is HTTP 503 because an isolated Supabase test target is not configured; Production credentials were not copied into Preview.
- [ ] No unauthorized document access; owner isolation verified.
- [x] Synthetic PDF UAT passed with the exact Vercel signature bytes; invoice PDF SHA-256 `cacd1597110a0528f641e9f5483f44e3895b39cd2a81956891ab53281ca225e1`; receipt PDF SHA-256 `51ce978bb2395fa60b40b2206003d045720b43dcd7a0c4ece06ec340f5986294`.
- [ ] Authenticated Preview/Portal storage metadata and owner/Admin access UAT verified; Preview Supabase health is currently 503 because no isolated test database is configured.
- [ ] Outbox worker is tested with a consented test recipient and stays disabled until explicit release.
- [ ] Incident recurrence migration applied via reviewed release and occurrence count/event verified.
- [ ] GitHub ruleset/branch protection and Environment reviewer tested.
- [ ] Vercel Production no longer deploys automatically from unreviewed `main`.
- [ ] Exact SHA, production approval, backup checksum, deployment ID, health and rollback evidence recorded.

**Approval:** Pending KDJ owner review. Synthetic PDF structural UAT passed with both exact current and recovered historical signatures. Full-page visual inspection and authenticated Preview/API/storage UAT are still incomplete because Preview has no isolated Supabase configuration. The historical asset is now available and hash-selected in the feature branch, but the renderer has not yet been deployed; the three immutable Production documents have not yet been rendered. Do not change their snapshots or substitute signatures.
## 7. Additional Outbox lifecycle safeguard (Draft)

Migration 20261212233000_kdj_financial_document_outbox_superseded_guard.sql is included in the feature branch. It (a) marks currently PENDING Outbox rows with a non-deliverable linked document as FAILED, appending DELIVERY_FAILED without incrementing attempts; (b) adds an AFTER status-change trigger for future SUPERSEDED/VOID transitions; (c) restricts claims to documents whose status is ISSUED/PAID; (d) adds service-role-only kdj_financial_document_authorize_outbox_send for a final outbox-id/claim-token/document-status check; (e) blocks internal render for non-deliverable documents; and (f) blocks Admin resend when the document status is not ISSUED/PAID.

The latest isolated PGlite test verifies existing invalid PENDING rows, status-change cancellation, no attempts increment, claim filtering, final reauthorization after a document becomes SUPERSEDED, and resend rejection. This migration has NOT been applied to Production. The 11 Production Outbox rows are unchanged.
