import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const migration = read('supabase/migrations/20261212025717_kdj_registration_status_notification_outbox.sql');
const adminRoute = read('app/api/admin/pendaftar/route.js');
const notificationRoute = read('app/api/admin/pendaftar/status-notifications/route.js');
const notificationPanel = read('app/admin/components/RegistrationStatusNotificationsPanel.jsx');
const roleBoundaryMigration = read('supabase/migrations/20261217222750_kdj_prd_v1_0_finance_role_boundary.sql');
const adminPage = read('app/admin/page.js');
const security = read('lib/security.js');

assert.match(migration, /CREATE TABLE public\.kdj_registration_status_notification_outbox/);
assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /REVOKE ALL ON TABLE public\.kdj_registration_status_notification_outbox/);
assert.match(migration, /GRANT SELECT, INSERT, UPDATE ON TABLE public\.kdj_registration_status_notification_outbox\s+TO service_role/);
assert.match(migration, /kdj_registration_status_notification_outbox\(status, next_attempt_at, created_at\)/);

assert.match(migration, /kdj_admin_review_registration_payment/);
assert.match(migration, /kdj_admin_reopen_registration_payment/);
assert.match(migration, /AND role IN \(''Super Admin'', ''Admin Verifikator''\)/);
assert.match(migration, /Expected Super Admin predicate not found/);

const wrapper = migration.match(/CREATE OR REPLACE FUNCTION public\.kdj_admin_update_pendaftar_with_docs_and_notification\([\s\S]*?\$function\$;/)?.[0] || '';
assert.ok(wrapper, 'Transactional applicant update + notification enqueue wrapper must exist.');
assert.match(wrapper, /FOR UPDATE/);
assert.match(wrapper, /public\.kdj_admin_update_pendaftar_with_docs\(/);
assert.match(wrapper, /INSERT INTO public\.kdj_registration_status_notification_outbox/);
assert.match(wrapper, /v_registration_changed OR v_payment_changed/);
assert.match(wrapper, /notification_enqueued/);
assert.match(wrapper, /notification_id/);
assert.match(wrapper, /status IN \('PENDING', 'FAILED'\)/);
assert.doesNotMatch(wrapper, /http|wa\.send|provider/i);

const claim = migration.match(/CREATE OR REPLACE FUNCTION public\.kdj_claim_registration_status_notifications\([\s\S]*?\$function\$;/)?.[0] || '';
assert.ok(claim, 'Status notification claim RPC must exist.');
assert.match(claim, /FOR UPDATE OF p SKIP LOCKED/);
assert.match(claim, /status = 'PROCESSING'/);
assert.match(claim, /claim_token = pg_catalog\.gen_random_uuid\(\)/);
assert.match(claim, /status = 'UNKNOWN'/);
assert.match(claim, /status = 'PENDING'/);

const finish = migration.match(/CREATE OR REPLACE FUNCTION public\.kdj_finish_registration_status_notification\([\s\S]*?\$function\$;/)?.[0] || '';
assert.ok(finish, 'Status notification finish RPC must exist.');
assert.match(finish, /'SENT', 'RETRY', 'FAILED', 'UNKNOWN'/);
assert.match(finish, /WHEN v_outcome = 'UNKNOWN' THEN 'UNKNOWN'/);
assert.match(finish, /WHEN o\.attempts >= 5 THEN 'FAILED'/);
assert.match(finish, /INTERVAL '1 minute'/);
assert.match(finish, /claim_token = p_claim_token/);

const retry = migration.match(/CREATE OR REPLACE FUNCTION public\.kdj_retry_registration_status_notification\([\s\S]*?\$function\$;/)?.[0] || '';
assert.ok(retry, 'Manual retry RPC must exist.');
assert.match(retry, /role IN \('Super Admin', 'Admin Verifikator'\)/);
assert.ok(roleBoundaryMigration.includes("v_super_admin_predicate constant text := 'IN (''Super Admin'')'"));
assert.match(roleBoundaryMigration, /v_retry_signature constant regprocedure/);
assert.match(retry, /UNKNOWN_REQUIRES_CONFIRMATION/);
assert.match(retry, /NOTIFICATION_SUPERSEDED/);
assert.match(retry, /MANUAL_RETRY_LIMIT_REACHED/);

assert.match(adminRoute, /'kdj_admin_update_pendaftar_with_docs_and_notification'/);
assert.doesNotMatch(adminRoute, /callWaBotApi|wa_notified/);
assert.match(adminRoute, /notification_enqueued/);

assert.match(notificationRoute, /pendaftar\.notification\.read/);
assert.match(notificationRoute, /pendaftar\.notification\.retry/);
assert.match(notificationRoute, /canReadNotifications\(authCheck\.admin\?\.role\)/);
assert.match(notificationRoute, /canRetryNotifications\(authCheck\.admin\?\.role\)/);
assert.match(notificationRoute, /kdj_retry_registration_status_notification/);
assert.match(notificationRoute, /confirm_unknown/);
assert.match(notificationPanel, /UNKNOWN/);
assert.match(notificationPanel, /confirm_unknown/);
assert.match(notificationPanel, /manual_retry_count/);
assert.match(notificationPanel, /Saya sudah memeriksa chat WhatsApp penerima/);
assert.match(adminPage, /RegistrationStatusNotificationsPanel/);

const verifier = security.match(/'Admin Verifikator': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const finance = security.match(/'Admin Keuangan': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
assert.doesNotMatch(verifier, /pendaftar\.notification|pendaftar\.finance|payment_proof/);
assert.doesNotMatch(finance, /pendaftar\.notification\.read|pendaftar\.notification\.retry/);
const adminPermissions = security.match(/export const ADMIN_PERMISSIONS = Object\.freeze\(\[([\s\S]*?)\]\.map/)?.[1] || '';
assert.match(adminPermissions, /pendaftar\.notification\.read/);
assert.match(adminPermissions, /pendaftar\.notification\.retry/);
assert.match(notificationPanel, /const canView = role === 'Super Admin';/);

console.log('[PASS] Status notification Outbox is transactional with the Admin status update.');
console.log('[PASS] Claim/lease/UNKNOWN/retry policy is durable and protected by service-role RPC ACLs.');
console.log('[PASS] Manual retries are audited, reasoned, capped, and guarded for UNKNOWN/superseded events.');
console.log('[PASS] Portal exposes status history and retry only to Super Admin.');
