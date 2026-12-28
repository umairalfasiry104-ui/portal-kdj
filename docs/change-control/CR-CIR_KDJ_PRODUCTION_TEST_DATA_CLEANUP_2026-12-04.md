# CR/CIR — Production Test Data Cleanup 4 December 2026

- **CR ID:** CR-CIR-KDJ-PRODUCTION-TEST-DATA-CLEANUP-2026-12-04-01
- **Status:** COMPLETED AND VERIFIED
- **Owner authorization:** Prior owner instruction was to remove all test/customer data while retaining admin accounts; reconfirmed by the current instruction to fix all audit findings.
- **Environment:** Supabase production `faoxkegwhpcuubtiserj`
- **Method:** One guarded SQL transaction. No schema, migration, RPC, grant, policy, or configuration change.

## 1. Pre-cleanup evidence

- 4 active Admin accounts.
- 5 applicant/lead rows, all with `Belum Bayar`; statuses were `Leads Baru` or `draft_berkas`.
- 5 OTP rows.
- 4 follow-up profiles and 4 conversation snapshots.
- 4 lead qualification rows and 9 qualification events.
- No linked registration/departure payments, invoices, financial documents, student-progress records, applicant documents, or scheduled consultations existed.

## 2. Removed data

- All 5 `pendaftar` rows.
- All 5 `otp_auth` rows.
- All `kdj_followup_profiles`, `kdj_followup_conversation_state`, `kdj_followup_jobs`, `kdj_followup_consent_events`, and `kdj_followup_control_events` rows.
- All `kdj_lead_qualifications` and `kdj_lead_qualification_events` rows.

No applicant identifiers or phone numbers are recorded in this change document.

## 3. Preserved operational data

- All 4 active Admin accounts and their role/session controls.
- 4 departure package configuration rows.
- Registration and Bot reporting configuration.
- System controls and the Follow-Up delivery gate (delivery remains disabled / BLOCKED).
- Metadata-only Bot activity telemetry and system heartbeats.
- Hashed authentication throttle state.
- Storage buckets, schema, RLS, privileges, functions and all migration history.
- Monthly Knowledge tables remain empty until Admin creates content through Portal.

## 4. Verification after commit

Post-cleanup counts:
- Admins: 4 total / 4 active.
- Pendaftar, OTP, follow-up profiles, conversation snapshots/jobs/events, qualifications/events: 0.
- Departure packages: 4.
- Bot reporting config: 1; registration reporting config: 1.
- System controls: 1; Follow-Up delivery gate: 1.
- Bot activity events: 33; system heartbeats: 15.
- Monthly Knowledge: 0.

The transaction included guards requiring the expected 5 applicant rows, 4 admins, and no financial/document/student records linked to applicants. It aborted on any mismatch. Final aggregate counts confirmed the expected state.
