# KDJ PRD v1.0 — Feature Traceability & Release Gap Register

- Baseline: `KDJ_PRD_v1.0_Final_2026-12-18.docx` (18 Dec 2026)
- Register version: 0.3 (engineering evidence snapshot)
- Status: **Draft — not formal acceptance, not production release approval**
- Portal integration base: `3d0a242a76d326759f1550184473fe4211697c4f`; lead-retention changes are developed separately on `feat/lead-retention-deletion-20261219` (not merged or deployed).
- Bot candidate in Draft PR #15: `47e7dfe348d0f5fa16d105f527870c892883abe1` (GitHub CI #19 SUCCESS; not deployed to VPS)

## 1. Traceability boundary

PRD v1.0 declares these atomic requirement ranges: `BOT-001..057`, `PORT-001..106`, and `ADM-001..222`, mapped to functional groups `BOT-F01..38`, `PORT-F01..39`, and `ADM-F01..40`. This file records **functional-group-level** traceability only. The PRD names the ranges but does not enumerate the authoritative text for each atomic ID in the accessible source. Atomic IDs are deliberately not synthesized or guessed. A complete RTM requires the canonical atomic register / source decision log from the Owner and must preserve its original IDs.

Status definitions:

- **PASS (local)** — source and a relevant automated test pass in an isolated local environment; not proof of Production operation.
- **PARTIAL** — source or contract exists, but E2E, integration, role, evidence, or Production proof remains missing.
- **GAP** — required implementation/evidence not found in reviewed main/source/database.
- **BLOCKED** — implementation must stay disabled pending external approval, credential, legal data, provider, or owner decision.
- **NOT REVIEWED** — no sufficient evidence in this audit; do not infer pass/fail.

## 2. Critical functional traceability

| PRD ID | Requirement area | Evidence observed | Status | Outstanding acceptance |
|---|---|---|---|---|
| PORT-F01..02 | Applicant OTP, session ownership | Portal auth/session contract tests and API protections exist; recent local test suite passed | PARTIAL | E2E against real applicant accounts, rate-limit durability and abuse tests |
| PORT-F09..10 | Secure upload/private storage | ownership checks, MIME/size validations, private bucket and signed URL patterns in Portal source | PARTIAL | end-to-end upload/download, expiry, cross-user negative tests on isolated staging |
| PORT-F11 | Passport follow-up | Bot prompt/KB candidate updated to Admin upload → Portal → Verifikator review | PARTIAL | Portal Admin upload route/role and end-to-end verification must be proven; updated prompts are pending Owner approval |
| PORT-F13 | Registration invoice Rp2.000.000 before discount | PRD amount aligned in Bot candidate; Portal finance document renderer exists in Draft PR | PARTIAL | approved price/bank/issuer master; verify current invoice amounts, discounts and customer workflow |
| PORT-F16..19 | Referral/promo choice, package and WISE/Markaz master | existing package master is incomplete; referral/promo not proven as immutable transaction master | GAP | Super Admin configurable referral, non-stackable promo, WISE/Markaz fee master, campus/major mapping and effective dates |
| PORT-F20 | Package invoice eligibility | eligibility gate/contracts exist in source | PARTIAL | E2E proof that verified required docs AND net registration fee settled are both required |
| PORT-F21 | Immutable package/referral/promo snapshot | financial document snapshots exist; full package/price/referral/promo transaction snapshot not proven | PARTIAL | prove old transactions stay unchanged after master edits |
| PORT-F22 | Manual payment | upload and review path exists | PARTIAL | verify role-separated Finance review and durable event under concurrency/retry |
| PORT-F23..26 | Flexible instalments, H-45, balance | H-45 database trigger/policy, exception RPC and PGlite scenarios pass; migration and Finance permission ceiling applied to Supabase Production | PARTIAL | authenticated E2E for confirmed departure date, Finance/Super Admin exception approval and payment ledger remains outstanding |
| PORT-F27..28 | Invoice succession and one PDF receipt per verified payment | PDF renderer and Outbox code deployed in Portal Production; migration/PGlite contracts pass | PARTIAL | 20 existing Production records still need reconciliation; 0 PDFs rendered at final check; 16 Outbox rows pending, 4 invalid rows blocked, 0 sent; visual PDF and no-duplicate UAT outstanding |
| PORT-F29 | Registration fee refund prohibited | no complete refund workflow/evidence found | GAP | explicit server-side denial and negative test for registration-fee refund |
| PORT-F30..32 | Package/partial refund and tracking | no refund request/cost-proof/consultation/approval/transfer workflow found | GAP | create a Finance case workflow; actual verified costs only, no arbitrary penalty, consultation note, approval and transfer evidence |
| PORT-F33 | Applicant invoice/receipt ownership | owner-scoped financial document access patterns and route contracts in Draft PR | PARTIAL | applicant E2E and cross-owner access denial |
| PORT-F34 | Durable status/notifications | event/outbox patterns exist for some status transitions | PARTIAL | verify each required lifecycle event, idempotency, retry and UI delivery-state evidence |
| PORT-F35 | Separate processing, FU, promo consent | FU consent source exists; processing and promo consent evidence/schema not proven complete | PARTIAL | three independent purpose records, no prechecked consent, source/version/time/withdrawal, approved text |
| PORT-F36 | Privacy Notice | no complete approved Privacy Notice/contact/retention/rights page found | GAP | Owner + Legal/Privacy sign-off; verified KDJ contact and purposes/data categories/retention/rights |
| PORT-F37 | Access/correction/deletion/legal hold | Controlled 12-month lead preview, Super Admin approval/execution, legal hold, opt-out suppression, audit redaction and Storage cleanup queue implemented; isolated PostgreSQL/PGlite integration test passes. Encrypted application-data backup exporter and daily 7-day/weekly 30-day GitHub artifact workflow added; local Production export (51 tables, 587 rows, 24 objects) compressed/encrypted/decrypted and SHA-256 verified. GitHub Actions service-role secret and first off-site scheduled artifact still require owner provisioning/verification. No Production migration/deployment yet. Individual rights-request intake, external search/cache purge and full physical backup/PITR remain outside this implementation. | PARTIAL (branch/local) | Provision GitHub Actions secret; complete first encrypted off-site artifact and separate-project restore drill; migrate/deploy Portal; retain rights-request and external-index work as residual gaps |
| PORT-F39 | WhatsApp financial PDF Outbox | Portal renderer/Outbox and Bot worker source + authorization tests exist in Draft PRs; channel gate is BLOCKED | BLOCKED | official channel approved, verified WA number, templates/window/consent, staging UAT; until then Portal is primary and WA sending OFF |
| ADM-F02 | Admin lifecycle | Super Admin lifecycle and per-account permission overrides are in current Production code/migration from prior authorized implementation | PARTIAL | independent E2E for create/reset/disable/revoke, last-Super-Admin, audit and recovery; no active Finance admin account yet |
| ADM-F03 | Five role RBAC/default-deny | role registry and server-side permission boundary tests exist | PARTIAL | create/verify Admin Keuangan account, test actual accounts and every sensitive API negative case |
| ADM-F15..18 | Verifikator boundary, Finance workspace/payment and invoice reopen | role contracts and existing payment endpoints/UI exist | PARTIAL | E2E with real Finance and Verifikator, confirm Verifikator cannot access payment/doc-finance routes |
| ADM-F19..21 | Refund approval and evidence | no complete refund workflow | GAP | Finance approval, partial-refund consultation, actual cost + proofs + transfer evidence, audit trail |
| ADM-F22..25 | Package, WISE/Markaz, referral, promo masters | database package master has only a subset of required fields; promo knowledge is not a transactional promo master | GAP | full owner-approved masters and immutable snapshots |
| ADM-F26 | Monthly knowledge | Portal-managed monthly knowledge exists and Bot context tests pass | PARTIAL | approval/period/expiry, owner and content accuracy review across all KB |
| ADM-F27 | Departure waves | date-status model and Bot context tests exist | PARTIAL | Admin master workflow, confirmed-date governance and staging E2E |
| ADM-F28 | H-45 exception | SQL/RPC/UI deployed in Portal; H-45 exception and Finance role-ceiling migrations applied to Supabase Production; PGlite tests pass | PARTIAL | no active Finance Admin account yet; Finance/Super Admin authenticated UAT and exception audit review outstanding |
| ADM-F29..30 | FU queue and manual send | eligibility/consent worker and queue code exist, outbound delivery gate is OFF | BLOCKED | confirm Admin queue preview + explicit assigned-consultant Send click + server revalidation; holiday/channel UAT |
| ADM-F31 | Holiday calendar | no complete holiday/office calendar master found | GAP | Super Admin holiday data and deferral tests |
| ADM-F32 | Manual reports | manual report generators are present in code/tests | PARTIAL | verify all report fields, access and manual-only delivery in UAT |
| ADM-F33 | Audit log | several audit ledgers exist; coverage/required payload not proven across every sensitive action | PARTIAL | cross-module audit coverage for actor/role/entity/old-new/reason/source/result/correlation ID |
| ADM-F34 | Incident management | recurrence migration applied; P1 incident 7b6b8c30-eba1-4eac-9d19-f97fd2987b3c created for WhatsApp DOWN; reporter code remains in Bot Draft PR | PARTIAL | deploy reporter to VPS when access restored; add independent watchdog/alert routing, incident ACK/owner/recovery notes and restore test |
| ADM-F35..36 | Safe mode and controlled resume | system control flags and worker gates exist | PARTIAL | ensure pending/UNKNOWN jobs, channel readiness, consent and approval are checked before resume; verify independent routing |
| ADM-F37 | Viewer mode | Viewer role and access restrictions exist in Portal | PARTIAL | verify preview-only across download/print/upload/edit/delete/export routes |
| ADM-F40 | Master-data snapshots | financial document snapshots exist; complete package and all master references not proven | PARTIAL | demonstrate versioned master snapshots across all new transactions |
| BOT-F14..16 | Information vs action, no WA booking, escalation | existing intent/handover tests pass; WhatsApp scheduling V2 removed from Bot flow | PASS (local) | staging UAT for edge cases and human takeover |
| BOT-F17..21 | HUMAN lock, restart persistence, context, manual resume, 2h reminder | persistent human state/monitor/lifecycle tests exist; 2-hour Admin reminder not proven | PARTIAL | VPS restart/reconnect test in staging; Admin-assignee reminder; no auto-resume |
| BOT-F24 | Documents and passport human-managed exception | Bot prompt/KB changed to Portal upload by Admin and Verifikator review | PARTIAL | owner approval of prompt versions and end-to-end Admin upload route |
| BOT-F26 | Foreign-number handling | Indonesia/Jordan/Yemen handling exists in prior source | PARTIAL | regression cases for normalization and manual review of other countries |
| BOT-F27..28 | Separate FU and promo consent | FU consent stored; independent promo consent source not proven complete | PARTIAL | separate durable purpose records + revoke/STOP tests for each category |
| BOT-F29..34 | Lead eligibility, timing, Admin manual send, working day and stops | consent/eligibility/job worker source and tests exist; production delivery disabled | BLOCKED | explicit Admin click path and official channel/holiday calendar approval/UAT |
| BOT-F35 | Provider/channel gate | safe fail-closed provider selection added; primary transport still `whatsapp-web.js` | BLOCKED | official approved WhatsApp channel and compliant configuration required |
| BOT-F36..38 | Safe fallback, observability, no direct DML | provider fallback and incident reporter tests pass; service/API/RPC design avoids direct Bot DML for protected flows | PARTIAL | staging failure injection, production alert/incident evidence and code review for every transaction path |

## 3. Acceptance and release scenarios

| PRD scenario | Candidate evidence | Status |
|---|---|---|
| AC-15 Invoice/receipt | isolated renderer + migration/outbox contract tests; Portal CI PASS | PARTIAL — no Production render/delivery evidence |
| AC-16 Refund | no complete flow found | GAP |
| AC-17 FU consent/sequence | separate FU consent and stop tests; prompt delay worker; channel off | PARTIAL/BLOCKED |
| AC-18 FU manual send/timing/holiday | queue/worker tests exist, but explicit Admin send + holiday + official channel not accepted | BLOCKED |
| AC-19 RBAC negative tests | role boundary contract tests pass locally | PARTIAL — actual account UAT outstanding |
| AC-20 Master-data snapshots | financial document snapshot tests only | PARTIAL |
| AC-21 Retention/legal hold/deletion | 12-month preview/approval/execute flow, Super Admin-only legal hold, opt-out suppression, audit redaction, finance/HUMAN/schedule/outbox blockers and Storage cleanup implemented; PGlite scenarios pass. Backup lifecycle policy/code added with 7-day daily and 30-day weekly encrypted artifacts; a local Production export crypto round-trip passed. GitHub secret/first off-site run/restore drill still outstanding. No Production migration or actual deletion. | PARTIAL | Configure GitHub Actions secret and verify off-site artifact; run separate-project restore drill; Production migration/deploy; first preview is review-only and no data purge is included in release |
| AC-22 Incident/recovery | P1 WhatsApp incident recorded in Supabase; recurrence migration applied; Bot still degraded and reporter not deployed | PARTIAL |
| AC-23 Backup/restore | Application-data backup policy and workflow added. Local Production export verified: 51 public tables/587 rows/24 Storage objects/38 migration records. X25519/HKDF-SHA256/AES-256-GCM round-trip and tamper-rejection tests pass. GitHub Actions secret, first off-site artifact and separate-target restore drill remain pending. Nominal RPO 24h; 4h RTO is not yet verified. | PARTIAL | Add the GitHub Actions service-role secret, run and verify an off-site artifact, then conduct a timed restore drill. Auth-user backup is fail-closed if Auth users appear; physical backup/PITR is not included |
| AC-24 Report accuracy | manual report tests exist | PARTIAL |

## 4. Production blockers that must remain closed

1. Bot VPS unavailable. Latest heartbeat shows bot_process=OK, whatsapp=DOWN, state QR_READY; the external health probe previously returned HTTP 503 and the latest direct probe timed out. DNS resolves bot.kuliahdijordan.com to 191.222.34.69. SSH port 22 timed out using the existing ED25519 key with strict host-key verification. No VPS logs, service state, deployed SHA, upload or restart could be verified. Do not bypass host verification or guess credentials.
2. Official WhatsApp channel is not configured. Primary Bot transport remains whatsapp-web.js, not the approved official channel required by PRD v1.0.
3. AI provider is not selected/approved. Adapter defaults to disabled; AI-dependent turns must fail closed to HUMAN until Owner selects and approves a provider.
4. Production financial documents are not reconciled. Final query: 20 document rows, 0 rendered storage paths/timestamps; Outbox: 16 PENDING, 4 FAILED as non-deliverable after guard migration, 0 SENT. No document was sent.
5. Follow-up/financial WhatsApp delivery remains OFF/BLOCKED. Do not activate proactive messages or document sends until official channel, consent/template/window rules and UAT are approved.
6. No active Admin Keuangan account. The attempted lifecycle RPC call was blocked by the safety control before creation; no direct table insert was attempted. Use the authenticated Super Admin Accounts UI once an authorized Super Admin session is available. Do not hand over an unused/generated password as an active credential.
7. Refund, Privacy Notice, processing/promo consent, individual rights-request intake, external index/cache purge and holiday calendar remain release gaps. Lead-retention workflow and application-data backup policy are implemented in the branch but still await off-site workflow verification, Production migration/deployment, and a separate-project restore drill. This traceability register remains engineering evidence, not full atomic RTM or PRD acceptance.
8. Atomic RTM and formal acceptance remain incomplete. This register maps functional groups only; canonical Owner atomic register and explicit formal PRD/release signoff are still required.
## 5. External decisions / dependencies

| Dependency | Owner | Required evidence before release |
|---|---|---|
| PRD formal sign-off | Owner / Business Approver | signed approval record; conflict resolution with Master System Spec via CR/CIR |
| AI provider and data handling | Owner + Technical + Legal/Privacy | provider decision, contract/terms/DPA, data-retention/cross-border review, adapter/fallback/rollback tests |
| WhatsApp official channel | Owner + Operations + Technical | verified business account/number, webhook, template approvals, policy review, opt-in/opt-out/message-window tests |
| Invoice issuer and bank data | Owner + Finance | legal issuer, address, tax/identity data where applicable, official account verified, invoice and receipt sample approval |
| Price, package, referral, promo, WISE/Markaz | Owner + Finance + Operations | signed price sheet and effective dates/master-data approval |
| Refund matrix | Owner + Finance + Legal | eligible circumstances, actual cost categories/proofs, consultation SOP, approval roles, transfer method and SLA |
| Processing/FU/promo copy + Privacy Notice | Owner + Legal/Privacy | purpose-specific copy, contact, rights, retention, withdrawal, processor and transfer clauses |
| Retention and legal hold | Owner + Legal/Privacy | category-by-category legal schedule, hold owner, deletion approval, storage and backup purge procedure |
| Office/holiday calendar | Super Admin + Operations | national/KDJ holidays, business days and exception coverage |
| Backup / RPO / RTO / monitoring SLA | Technical Owner | approved objectives, cadence/encryption/off-site/key custody, independent restore evidence and alert ACK SLA |
| Full atomic register | Owner / Product | canonical mapping for BOT-001..057, PORT-001..106, ADM-001..222 to functional IDs and tests |

## 6. Current disposition

Partially deployed — not accepted as a complete PRD v1.0 release. Portal candidate commit 1d5ea6d863963957d1560cf59375cd436ce59e9a is deployed to Vercel Production as deployment dpl_G5mHGpFFQKewxpTUpjW7UfWNFwxh, alias pendaftaran.kuliahdijordan.com. Post-deploy smoke: homepage HTTP 200; /api/health HTTP 200; unauthenticated /api/admin/session and /api/admin/accounts both HTTP 401.

Supabase Production includes the issuer signature v2, incident recurrence, consent prompt v3, financial Outbox superseded guard, PRD v1.0 H-45 policy and Finance H-45 permission-ceiling migrations. Delivery gates remain OFF; 16 Outbox rows remain pending and 4 invalid rows are blocked. A P1 WhatsApp transport incident is recorded.

GitHub PR #14 (Portal) and PR #15 (Bot) remain Draft/unmerged. Bot commit 47e7dfe348d0f5fa16d105f527870c892883abe1 passes GitHub CI #19, but has not been deployed to VPS because SSH port 22 times out from the authorized machine. Bot service is not verified as recovered and WhatsApp remains DOWN.

The Portal Production deploy does not imply the entire PRD is accepted. Refund, privacy/retention/deletion, master data, active Finance account, official WhatsApp, approved AI provider, atomic RTM, staging E2E, backup/RPO/RTO and remaining formal release gates remain open. Keep FU and financial WhatsApp Outbox OFF until those conditions are satisfied.


## 7. Registration-flow six-page alignment (31 December 2026)

This dated evidence overlay supersedes the 18 December 2026 baseline **only for the applicant registration-flow scope** covered by the canonical [six-page registration PRD](PRD_V1.0_REGISTRATION_FLOW_6_PAGE_2026-12-31.md). It does not close unrelated atomic PRD requirements or replace historical evidence above.

| Requirement scope | Current evidence at 2026-12-31 | Status / remaining limit |
|---|---|---|
| Applicant authentication | Email OTP is the primary UI path through `/api/auth/request-email-otp` and `/api/auth/verify-email-otp`; WhatsApp OTP remains an available UI/API alternative through the historical `request-otp` / `verify-otp` routes. Existing WA backend is retained. Login labels and inputs are explicitly associated. | PASS (source + contract); real mailbox/WA OTP is intentionally not sent in this review. |
| H1/H2 registration and invoice | H1 saves draft only; H2 confirmation calls the existing invoice RPC, with server-side referral validation, immutable amount snapshot and idempotent replay. | PASS (source + contract); no live financial transaction performed. |
| Registration fee/referral | Production was queried read-only. At audit time: 1 active and currently usable code, type `GENERAL_PROMO`; its registration discount is Rp500.000. The Rp2.000.000 Platinum extra discount is stored separately and is not the general registration discount. Client-provided discount amounts are not trusted. | PASS (schema/source + metadata-only audit); values describe the audit timestamp and may change as code validity/quota changes. No private code value is recorded here. |
| H3 payment page | Displays the Rp2.000.000 base tariff, applicable referral snapshot, BSI destination, all required registration payment statuses, proof upload and server deadline. | PASS (source + contract); no payment/proof is submitted during this review. |
| H4 academic files | Page remains visible but locks controls before registration PAID; upload API rejects before Storage write. | PASS (source + contract); no real applicant file uploaded. |
| H5 departure package | Page remains visible with missing requirements; server package-selection API requires registration PAID, required documents approved and applicable Umum consultation. | PASS (source + contract); no order/payment is created. |
| H6 departure docs/status | Applicant downloads require 100% package settlement. Server preflight blocks DEPARTED unless paid/remaining amounts reconcile and LOA, Suketmah, Visa and Ticket are published; existing lifecycle RPC preserves audit. | PASS (source + contract); no real DEPARTED transition is attempted. |
| Existing applicant compatibility | Wizard mapping covers draft_berkas, registration payment states, PAID, Approved and existing DEPARTED progress without repricing existing snapshots. | PASS (contract); cohort-wide browser UAT remains a separate acceptance activity. |
| Database change decision | Required registration/payment snapshot fields, package payment ledger, published-document metadata and RPCs already exist. This scope adds only an application preflight and UI/contract/documentation changes; no migration is included. | PASS (schema inspection + code); Production DDL/DML was not performed. |

Automated validation and release evidence are recorded on the linked Draft PR. Contract/static tests do not claim real OTP, payment, storage upload or full browser E2E execution.
