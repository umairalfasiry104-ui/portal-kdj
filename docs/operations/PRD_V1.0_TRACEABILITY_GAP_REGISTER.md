# KDJ PRD v1.0 — Feature Traceability & Release Gap Register

- Baseline: `KDJ_PRD_v1.0_Final_2026-12-18.docx` (18 Dec 2026)
- Register version: 0.1 (engineering evidence snapshot)
- Status: **Draft — not formal acceptance, not production release approval**
- Portal candidate: `c4b95c67717f31da654e93fd376294fe081bc1f0`
- Bot candidate at snapshot: `47e7dfe348d0f5fa16d105f527870c892883abe1` (prompt/fee alignment and semver fix pushed; CI rerun pending)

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
| PORT-F23..26 | Flexible instalments, H-45, balance | H-45 database trigger/policy, exception RPC and PGlite scenarios pass in candidate | PARTIAL | migration not applied to Production; confirm final departure dates and payment ledger E2E in staging |
| PORT-F27..28 | Invoice succession and one PDF receipt per verified payment | PDF renderer, snapshot/hash and financial Outbox source implemented in Draft PR; migration/PGlite contracts pass | PARTIAL | visual PDF review, no-duplicate concurrency/retry UAT, Production storage/render proof; existing Production docs remain unrendered |
| PORT-F29 | Registration fee refund prohibited | no complete refund workflow/evidence found | GAP | explicit server-side denial and negative test for registration-fee refund |
| PORT-F30..32 | Package/partial refund and tracking | no refund request/cost-proof/consultation/approval/transfer workflow found | GAP | create a Finance case workflow; actual verified costs only, no arbitrary penalty, consultation note, approval and transfer evidence |
| PORT-F33 | Applicant invoice/receipt ownership | owner-scoped financial document access patterns and route contracts in Draft PR | PARTIAL | applicant E2E and cross-owner access denial |
| PORT-F34 | Durable status/notifications | event/outbox patterns exist for some status transitions | PARTIAL | verify each required lifecycle event, idempotency, retry and UI delivery-state evidence |
| PORT-F35 | Separate processing, FU, promo consent | FU consent source exists; processing and promo consent evidence/schema not proven complete | PARTIAL | three independent purpose records, no prechecked consent, source/version/time/withdrawal, approved text |
| PORT-F36 | Privacy Notice | no complete approved Privacy Notice/contact/retention/rights page found | GAP | Owner + Legal/Privacy sign-off; verified KDJ contact and purposes/data categories/retention/rights |
| PORT-F37 | Access/correction/deletion/legal hold | no controlled request, legal-hold, deletion/anonymization and backup purge workflow found | GAP | implement only after Legal validates schedules and exemptions; retain auditable evidence |
| PORT-F39 | WhatsApp financial PDF Outbox | Portal renderer/Outbox and Bot worker source + authorization tests exist in Draft PRs; channel gate is BLOCKED | BLOCKED | official channel approved, verified WA number, templates/window/consent, staging UAT; until then Portal is primary and WA sending OFF |
| ADM-F02 | Admin lifecycle | Super Admin lifecycle and per-account permission overrides are in current Production code/migration from prior authorized implementation | PARTIAL | independent E2E for create/reset/disable/revoke, last-Super-Admin, audit and recovery; no active Finance admin account yet |
| ADM-F03 | Five role RBAC/default-deny | role registry and server-side permission boundary tests exist | PARTIAL | create/verify Admin Keuangan account, test actual accounts and every sensitive API negative case |
| ADM-F15..18 | Verifikator boundary, Finance workspace/payment and invoice reopen | role contracts and existing payment endpoints/UI exist | PARTIAL | E2E with real Finance and Verifikator, confirm Verifikator cannot access payment/doc-finance routes |
| ADM-F19..21 | Refund approval and evidence | no complete refund workflow | GAP | Finance approval, partial-refund consultation, actual cost + proofs + transfer evidence, audit trail |
| ADM-F22..25 | Package, WISE/Markaz, referral, promo masters | database package master has only a subset of required fields; promo knowledge is not a transactional promo master | GAP | full owner-approved masters and immutable snapshots |
| ADM-F26 | Monthly knowledge | Portal-managed monthly knowledge exists and Bot context tests pass | PARTIAL | approval/period/expiry, owner and content accuracy review across all KB |
| ADM-F27 | Departure waves | date-status model and Bot context tests exist | PARTIAL | Admin master workflow, confirmed-date governance and staging E2E |
| ADM-F28 | H-45 exception | candidate SQL/RPC/UI + isolated database tests pass | PARTIAL | migration pending Production, Finance user/account UAT and exception audit evidence |
| ADM-F29..30 | FU queue and manual send | eligibility/consent worker and queue code exist, outbound delivery gate is OFF | BLOCKED | confirm Admin queue preview + explicit assigned-consultant Send click + server revalidation; holiday/channel UAT |
| ADM-F31 | Holiday calendar | no complete holiday/office calendar master found | GAP | Super Admin holiday data and deferral tests |
| ADM-F32 | Manual reports | manual report generators are present in code/tests | PARTIAL | verify all report fields, access and manual-only delivery in UAT |
| ADM-F33 | Audit log | several audit ledgers exist; coverage/required payload not proven across every sensitive action | PARTIAL | cross-module audit coverage for actor/role/entity/old-new/reason/source/result/correlation ID |
| ADM-F34 | Incident management | Bot incident reporter added in candidate; current Production incident table had no incident despite WhatsApp DOWN | PARTIAL | deploy + migration + independent watchdog/alert routing, incident ACK/owner/recovery notes, restore test |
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
| AC-21 Retention/legal hold/deletion | no lifecycle workflow evidence; legal schedule not signed | GAP |
| AC-22 Incident/recovery | incident reporting source/test added; Production Bot currently degraded | PARTIAL |
| AC-23 Backup/restore | prior isolated restore drill passed, but PRD backup cadence, RPO/RTO and lifecycle remain open | PARTIAL |
| AC-24 Report accuracy | manual report tests exist | PARTIAL |

## 4. Production blockers that must remain closed

1. Bot health endpoint returned HTTP 503; latest heartbeat showed `bot_process=OK`, `whatsapp=DOWN`. VPS SSH authentication failed (`Permission denied (publickey)`), so systemd/nginx logs and deployed commit cannot be verified. Do not force restart or bypass SSH host verification.
2. Official WhatsApp primary transport is not in place. `whatsapp-web.js` remains the main transport, not proof of an approved official business channel.
3. AI provider is not selected/approved. Adapter defaults to `disabled`; AI-dependent turns must hand over safely until approved.
4. Production financial documents had 20 records with zero rendered storage paths/timestamps; document Outbox had 20 pending rows and no sent evidence at audit time.
5. Follow-up delivery gate is BLOCKED/OFF; do not activate proactive messages or financial PDF sends.
6. There is no active Admin Keuangan account. Create and credential handover require the agreed secure account-lifecycle process.
7. The H-45 migration is a forward migration in the Draft PR only; not applied to Production.
8. Refund, Privacy Notice, processing/promo consent, deletion/legal hold, retention schedule and calendar remain incomplete.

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

**Not accepted for Production.** Portal and Bot source candidates are in existing Draft PRs #14 and #15, remain unmerged and undeployed. Local/isolated test success is not Production acceptance. No migrations, customer sends, FU activation, Bot restart or Vercel promotion were performed in this remediation snapshot. Keep all outbound gates OFF until the listed dependencies, UAT and explicit release approval are complete.
