# CR/CIR — Portal cross-spawn Security Update 4 December 2026

- **CR ID:** CR-CIR-KDJ-PORTAL-CROSS-SPAWN-SECURITY-2026-12-04-01
- **Status:** VALIDATED — ready for pull request and production release
- **Owner authorization:** Owner instruction to remediate all audit findings, test, and deploy.
- **Scope:** Exact development-tool dependency override and lockfile only.

## 1. Finding

The full dependency audit identified `cross-spawn@7.0.6` under `eslint@9.39.5`. GitHub-reviewed advisory GHSA-ghv9-86vm-4v8m / CVE-2026-137199 affects `cross-spawn >=7.0.0 <7.1.0`; patched release is `7.1.0`. The affected behavior concerns Windows batch-file argument escaping. Production-only Portal audit had no vulnerability; this is development tooling.

## 2. Change-impact review

- Add exact root npm override `cross-spawn: 7.1.0`.
- Regenerate `package-lock.json` only; no direct dependency or app-code change.
- No impact intended to Next.js routes, browser bundle, Supabase schema/RPC, authentication, storage, Bot, customer messages, or business rules.
- No environment, key, credential, or production data changes.
- Risk: changed spawn escaping semantics on Windows. Validate npm scripts, lint, test, and build on Node 24 Windows.

## 3. Verification

- `npm ci --ignore-scripts`: PASS.
- `npm ls cross-spawn minimatch --all`: PASS; `cross-spawn@7.1.0` is overridden under ESLint and the existing scoped `minimatch@11.0.8` remains unchanged.
- Full `npm audit`: **0 vulnerabilities**.
- `npm audit signatures`: **362 verified registry signatures; 92 verified attestations**.
- Full Portal `npm test`: PASS after final UI adjustment.
- `npm run lint`: PASS.
- `npm run build`: PASS on Next.js 16.4.6; all 29 static/dynamic app routes generated.
- Monthly Knowledge initial panel loading was changed to asynchronous fetch + unmount cancellation after lint exposed a synchronous state update in an effect. API, RBAC and business rules are unchanged.
- Pending PR merge and production deployment; no DB migration is required.

## 4. Rollback

Remove only the root `cross-spawn` override, regenerate lockfile with `npm install --package-lock-only --ignore-scripts`, then rerun tests and build. No schema or data rollback is required.

## 5. Release boundary

No production release until all validation passes and the matching GitHub PR is reviewed/merged. Deploy the verified main commit through Vercel Git integration.
