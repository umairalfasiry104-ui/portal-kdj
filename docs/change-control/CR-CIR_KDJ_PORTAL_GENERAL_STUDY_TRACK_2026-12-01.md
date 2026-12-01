# CR/CIR — Add General Study Track to Registration Portal

- **Change ID:** CR-KDJ-PORTAL-GENERAL-STUDY-TRACK-2026-12-01
- **Date:** 1 December 2026
- **Status:** Source committed and pushed as Portal commit `3eb86ce`; live Portal UAT pending.
- **Scope:** Registration form dropdown, server-side major allowlist, regression contract test
- **Business approval:** User instruction in conversation on 1 December 2026

## 1. Business requirement

The Portal registration form must allow a prospective student to select either an existing Syariah major or the broad **Umum** track. This is a track-level selection only; it must not imply that any specific General-track major or campus has already been confirmed.

## 2. Implementation

- Added the option `Umum` to the registration form's existing `Pilihan Jurusan` select.
- Added helper text explaining that Admin Konsultan will contact the applicant to confirm the specific major and suitable university.
- Added `Umum` to the server-side `ALLOWED_JURUSAN` allowlist, so the existing registration API can accept and persist this value in `pendaftar.pilihan_jurusan`.
- Preserved all prior major choices, the existing legacy `Syariah / Ushuluddin` normalization, and rejection of values outside the allowlist.
- Added `scripts/test-major-choice-contract.mjs` and wired it into `npm test`.

## 3. Change-impact review

| Area | Impact | Result |
|---|---|---|
| Applicant registration UI | Adds one selectable General-track option and explanatory text | Updated |
| Server validation | Allows canonical value `Umum`; all other allowlist behavior preserved | Updated |
| Registration API / persistence | Uses the existing `pilihan_jurusan` text field and payload contract | No contract change |
| Database schema | Existing column is `text` with no major-specific CHECK constraint | No migration required |
| Existing applicant records | No records rewritten; old values remain readable | Preserved |
| Admin Portal | Existing applicant detail view displays the saved `pilihan_jurusan` value | No change required |
| Bot / CRM / payment / documents | Outside scope | No change |

## 4. Acceptance criteria

- The customer registration form displays a selectable option labelled "Rumpun Umum (dikonfirmasi Admin Konsultan)".
- Selecting it stores `pilihan_jurusan = 'Umum'` through the existing API.
- Existing Syariah options continue to work.
- The Portal explains that Admin Konsultan will confirm the specific major and campus.
- The Portal does not claim that any specific General-track major is available.
- Invalid values outside the server allowlist continue to be rejected.

## 5. Verification and release

- `npm run test:major-choice`: PASS.
- Syntax check for the new regression test: PASS.
- `git diff --check`: PASS.
- Full `npm test`: PASS.
- Targeted ESLint (`app/page.js`, `lib/security.js`, and the new contract test): PASS.
- `npm run build` (Next.js 16.4.6): PASS; optimized production build completed, TypeScript passed, and all 28 static pages generated.
- Live Portal UAT: pending.
- Git commit/push: source committed and pushed to GitHub `main` as commit `3eb86ce` on 1 December 2026.
- Deployment: not performed.
- Production data/schema mutation: not performed.
