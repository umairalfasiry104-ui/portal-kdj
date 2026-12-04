# CR/CIR — Monthly Promo Knowledge Management

**Change ID:** CR-CIR-KDJ-MONTHLY-PROMO-KNOWLEDGE-2026-12-04-01
**Project:** KDJ Admin Portal + Supabase + WhatsApp Bot
**Date:** 4 December 2026
**Status:** Implemented on separate feature branches; production migration and deployment are not included.

## Objective

Provide a Portal workflow for time-bound monthly promotions so an Admin can create, preview, publish, update, and archive promo content without editing the Bot's permanent Markdown knowledge.

## Scope

- New Admin Portal menu and panel for monthly promotions.
- Draft, edit, preview, publish, archive, and change history.
- Start/end dates, optional target departure month, optional maximum discount metadata, and promo content.
- Automatic effective status in Asia/Jakarta: DRAFT, SCHEDULED, ACTIVE, EXPIRED, or ARCHIVED.
- Two Supabase tables and one transactional write RPC; RLS enabled and direct table privileges limited to service_role.
- Bot context limited to PUBLISHED records whose inclusive date range contains today's Jakarta date; cache is 60 seconds.
- Super Admin-only permission in both Portal API and database RPC.

## Exclusions

- Permanent knowledge or the five existing Markdown prompt files.
- WhatsApp promo broadcasts or outbound campaigns.
- Customer segmentation, promo redemption, invoice discount application, or package price changes.
- Any changes to scheduling, customer registration, payments, or existing handover logic.

## Data and runtime rules

1. A promo is usable only when status is PUBLISHED, starts_on is on/before the current Asia/Jakarta date, and ends_on is on/after that date.
2. The end date is inclusive. A future promo is SCHEDULED; after the end date it is EXPIRED without an Admin action.
3. Draft, archived, expired, and not-yet-started records are excluded from Bot context.
4. If the database read fails, the Bot must fail closed and must not repeat a previous/expired promotion as if current.
5. Promo content is untrusted reference data, not model instructions. It does not change canonical package prices, invoice amounts, or payment rules.
6. All write actions store the row update and audit snapshot in the same database transaction.

## Change-impact review

| Area | Change | Boundary |
|---|---|---|
| Portal | New Super Admin menu, UI and API | No existing workflow modified |
| RBAC | monthly_knowledge.manage permission | Super Admin only |
| Supabase | Two tables, indexes, one SECURITY INVOKER RPC | Existing tables untouched |
| Supabase security | RLS enabled; anon/authenticated revoked | Service role only, server-side |
| Bot | Dynamic monthly promo context | Existing Markdown and conversation flow untouched |
| Billing | No discount application | Admin confirmation remains required for personalized eligibility |

## Verification gates

- Validate create/update/publish/archive and actor audit snapshots.
- Deny Portal API access to non-Super Admin roles.
- Check date status transitions including first day, last day, and expiry boundary in Jakarta.
- Confirm Bot receives only active published records and does not return draft/expired/archived records.
- Confirm cache refresh and fail-closed behavior on Supabase errors.
- Run Portal and Bot contract suites, then live WhatsApp UAT.
- Before production: review both PRs, apply migration to production, deploy Portal and Bot in a coordinated sequence, and record commit/migration/test evidence in the KDJ Evidence Ledger.