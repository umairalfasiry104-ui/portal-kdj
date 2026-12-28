# Evidence Ledger — KDJ PRD v1.0 — Wave 01
**Tanggal baseline:** 18 Desember 2026
**Lingkungan:** worktree lokal Windows; Supabase Production hanya dibaca untuk inspeksi
**Cabang:** `feat/prd-v1.0-compliance` di masing-masing repo
**Portal commit:** `ea0d10a3b67c99a31e515d8e52fbfb327b140081`
**Bot commit:** `3c6f1080a2250d1a2530acf4d96a70d342bf5a86`

| Requirement / area | Evidence / method | Result | Commit / environment | Status |
|---|---|---|---|---|
| PRD source | Baca dokumen `KDJ_PRD_v1.0_Final_2026-12-18.docx` | Sumber requirement dipakai sebagai authority; deploy terpisah butuh approval | PRD v1.0, 18-12-2026 | PASS |
| Role separation | Portal `npm test`, test `test-prd-v1-finance-role-boundary.mjs`, `test-admin-rbac.mjs` | Verifikator document-only; Finance diberi permission finance terdefinisi | Baseline Portal `90509f9...`, worktree | PASS |
| Finance route access | Contract tests + source review GET cicilan, review cicilan, H-45 | Finance/Super Admin only; finance DTO tidak memasukkan file dokumen pribadi | Worktree Portal | PASS (contract) |
| Status notification access | RBAC map, API guards, panel contract and role-boundary migration | Read/history and retry are Super Admin-only; other roles default-deny | Worktree Portal | PASS (contract) |
| Campus allowlist | Search source + contract test | Mu'tah tidak ada di UI/allowlist aktif | Worktree Portal | PASS |
| DB RPC role checks | Read-only metadata query Production | 4 RPC target SECURITY DEFINER, predicate lama exact match | Supabase Production (read-only) | PASS (pre-migration evidence) |
| DB migration | Static contract test | Migration dibuat, fail-fast, belum diaplikasi | Worktree Portal | REVIEW / NOT APPLIED |
| Portal test suite | `npm test` | Exit code 0 | Worktree Portal | PASS |
| Portal lint | `npm run lint` | Exit code 0 | Worktree Portal | PASS |
| Portal build | `npm ci` (local isolated worktree), then `npm run build` | Exit code 0; Next.js compile, TypeScript, static generation 30/30 | Worktree Portal | PASS |
| Portal dependency audit | `npm audit fix --package-lock-only`, then `npm audit --omit=dev` | Transitive `sharp/node_modules/semver` 7.8.5 → 7.8.6; 0 vulnerabilities | Worktree Portal | PASS |
| Bot dependency audit | `npm audit --omit=dev` | 0 vulnerabilities | Worktree Bot | PASS |
| AI provider isolation | Bot provider contract test + source grep | Default disabled; unregistered provider rejected; Gemini SDK/key no runtime refs | Worktree Bot | PASS (contract/static) |
| Bot test suite | `npm test` including AI provider and WhatsApp incident reporter | Exit code 0 (43.84s) | Worktree Bot | PASS |
| Bot syntax | `npm run check`; `node --check lib/ai-provider.js`; `node --check lib/whatsapp/message-handler.js` | Exit code 0 | Worktree Bot | PASS |
| FU consent and controls | Bot system-ops / Cloud API tests | SETUJU FU explicit, STOP opt-out, H+1/H+3/H+7, Cloud API gate | Worktree Bot | PASS (contract) |
| HUMAN lock | Bot `test-whatsapp-human-handover.mjs` | No AI call, no automatic resume while HUMAN | Worktree Bot | PASS |
| WhatsApp incident event | Bot `test-whatsapp-incident-reporter.mjs` + read-only RPC ACL check | DOWN/AUTH_REQUIRED P1, DEGRADED P2, fingerprint dedupe; service_role only | Worktree Bot + Supabase Production metadata | PASS (contract/ACL) |
| Production/DB deployment | No migration apply, no push/release/deploy | Migration not applied; no deploy/restart/data changes | Supabase/Vercel/VPS | NOT DONE (by release gate) |
| UAT AC-01..AC-24 | No formal full UAT performed this wave | Pending | Staging/Production | PENDING |
| VPS runtime identity | No direct VPS access evidence this wave | Cannot verify running commit or current WhatsApp connection | VPS | PENDING |

## Rules
- Do not mark a requirement PASS merely because its code or a mocked contract exists.
- Attach exact command, output, commit hash, environment and run date for future retests.
- Retest only when relevant code, environment, dependency, incident or evidence freshness changes.
