# KDJ PRD v1.0 Ã¢â‚¬â€ Evidence Ledger (18 December 2026)

- PRD baseline: `KDJ_PRD_v1.0_Final_2026-12-18.docx`
- Environment baseline: Portal Production is Vercel; Bot Production is VPS; Supabase Production project `faoxkegwhpcuubtiserj`.
- Status: engineering evidence snapshot, not a production release certificate.

| Evidence ID | Requirement scope | Method / command | Environment | Result | Commit / artifact | Date | Status / limit |
|---|---|---|---|---|---|---|---|
| EVD-PORTAL-001 | Portal build/runtime | Vercel deployment inspection and HTTP smoke (`/admin`, `/api/health`, unauthenticated protected APIs) | Production | Existing deployment `READY`; public health/admin route 200; protected APIs 401 without session | main `0bd38462d2c4cfa5557d1186561c7b4ffd754300` | 2026-12-18 | PASS for deployed baseline only; no new deploy in this remediation |
| EVD-PORTAL-002 | Admin lifecycle | Supabase migration and RPC inspection | Supabase Production | lifecycle migration previously applied; per-account overrides/RPC/append-only audit controls present | migration `20261218114304_superadmin_admin_account_management` | 2026-12-18 | PARTIAL; no active Admin Keuangan account |
| EVD-PORTAL-003 | Financial documents / Outbox | Query `kdj_financial_documents` and `kdj_financial_document_outbox` | Supabase Production | 20 documents; 0 `storage_path`/`rendered_at`; 20 pending Outbox; 0 sent evidence | Production read-only query | 2026-12-18 | GAP in Production operation |
| EVD-PORTAL-004 | H-45 rule | `node scripts/test-departure-h45-followup-contract.mjs`; `node scripts/test-departure-batches-contract.mjs`; `node scripts/test-prd-v1-finance-role-boundary.mjs`; `node scripts/test-prd-v1-h45-policy-migration.mjs` | Portal candidate + PGlite | PASS; SQL trigger/exception/RLS/ACL and Finance/Super Admin/Verifikator paths exercised | Portal candidate `c4b95c67717f31da654e93fd376294fe081bc1f0`; migration not applied to Production | 2026-12-18 | PASS local / not Production |
| EVD-PORTAL-005 | Portal source quality | `npm test`; `npm run lint`; `npm run build` | isolated Portal worktree | all PASS; Next.js 16.4.6 build | Portal candidate `c4b95c6` | 2026-12-18 | PASS local |
| EVD-PORTAL-006 | Portal CI | GitHub Actions `Portal CI`, PR #14 | GitHub-hosted runner | completed, conclusion `success` | candidate `c4b95c6`; run `50340715506` | 2026-12-18 | PASS CI |
| EVD-BOT-001 | Bot health | `GET https://bot.kuliahdijordan.com/health`; Supabase latest heartbeat query | Bot Production / Supabase Production | HTTP 503; `bot_process=OK`, `whatsapp=DOWN` | live production observation | 2026-12-18 | Critical incident / cause not confirmed |
| EVD-BOT-002 | VPS service access | SSH with existing key and `StrictHostKeyChecking=yes` | Bot VPS | `Permission denied (publickey)`; no server logs or service restart | SSH access test | 2026-12-18 | BLOCKED; do not bypass host verification |
| EVD-BOT-003 | Bot tests and dependency security | `npm test`; `npm run check`; `npm run security:check`; `npm audit` full | isolated Bot integration worktree | all PASS after prompt/lock changes; full audit 0 vulnerabilities; production audit 0; 208 registry signatures and 33 attestations verified | Bot candidate `47e7dfe348d0f5fa16d105f527870c892883abe1` | 2026-12-18 | PASS local; GitHub CI rerun has not yet reported a status |
| EVD-BOT-004 | AI provider | provider adapter and fallback unit tests within `npm test` | isolated Bot worktree | default provider `disabled`; unapproved provider fails closed; AI-dependent turns hand over | Bot candidate `47e7dfe348d0f5fa16d105f527870c892883abe1` | 2026-12-18 | PASS local; provider selection still open |
| EVD-BOT-005 | Incident reporting | WhatsApp incident reporter tests | isolated Bot worktree | DOWN/DEGRADED reporting, dedupe and recovery reset pass | Bot candidate `47e7dfe348d0f5fa16d105f527870c892883abe1` | 2026-12-18 | PASS local; not deployed; Production incident table previously empty |
| EVD-BOT-006 | Prompt / passport alignment | `node scripts/verify-baseline.mjs`; `node scripts/test-prompt-identity-update.mjs` (included in `npm test`) | isolated Bot candidate | PASS; passport Admin upload to Portal then Verifikator check; fee Rp2.000.000 baseline; no hardcoded bank account; 4 changed prompts pending Owner approval | Bot commit `47e7dfe348d0f5fa16d105f527870c892883abe1`; prompt versions 3.1.7 / 3.1.5 / 3.1.4 / 3.1.8 | 2026-12-18 | PASS local + GitHub CI #19 success |
| EVD-BOT-007 | Bot CI | GitHub Actions `WhatsApp Bot CI`, PR #15 run #19 | GitHub-hosted runner | SUCCESS; dependency security audit passed; regression tests and syntax validation executed successfully | candidate `47e7dfe348d0f5fa16d105f527870c892883abe1`; run `50342774014` | 2026-12-18 | PASS CI after semver lockfile fix |
| EVD-FU-001 | Follow-up delivery | inspect `kdj_followup_delivery_gate` | Supabase Production | `delivery_enabled=false`, compliance `BLOCKED`, no approved channel/phone number ID | Production read-only query | 2026-12-18 | Correct fail-safe state; do not enable |
| EVD-DB-001 | Incident observability | query `kdj_system_incidents` while WhatsApp heartbeat DOWN | Supabase Production | no incident rows at audit time | Production read-only query | 2026-12-18 | GAP; new reporter code not deployed |

| EVD-BOT-008 | Bot full regression after PRD prompt updates | npm test; npm run check; npm run security:check; npm audit; git diff --check | isolated Bot candidate | PASS; passport Admin upload to Portal then Verifikator check; fee Rp2.000.000; changed prompts pending formal Owner approval; no hardcoded bank data; full dependency audit 0 vulnerabilities | 47e7dfe348d0f5fa16d105f527870c892883abe1 | 2026-12-18 | PASS local + GitHub PR CI #19 success |

## Evidence rules

- A local test does not establish Production behavior.
- A migration file in a Draft PR does not establish that the migration was applied.
- A successful CI job does not waive formal Owner, Legal/Privacy, provider, channel, UAT or release gates.
- Retest only affected areas when code, dependencies, environment or incident evidence changes; preserve successful, still-valid evidence.
