import assert from 'node:assert/strict';
import fs from 'node:fs';
const migration=fs.readFileSync(new URL('../supabase/migrations/20261109133525_kdj_lead_qualification_fu_final_20261109.sql',import.meta.url),'utf8');
const botRootCandidates = [
  new URL('../../kdj-wa-bot-prd-v1.0/', import.meta.url),
  new URL('../../kdj-wa-bot/', import.meta.url)
];
const botRoot = botRootCandidates.find((candidate) => fs.existsSync(new URL('lib/system-ops.js', candidate)));
const botFile = botRoot ? new URL('lib/system-ops.js', botRoot) : null;
const bot = botFile ? fs.readFileSync(botFile, 'utf8') : null;
const api=fs.readFileSync(new URL('../app/api/admin/followups/route.js',import.meta.url),'utf8');
const consentRoute=fs.readFileSync(new URL('../app/api/followups/consent/route.js',import.meta.url),'utf8');
assert.match(migration,/jobs_created',0/);
assert.match(migration,/AWAITING_ADMIN_REVIEW/);
assert.match(migration,/ACTIVE_BOOKING/);
assert.match(migration,/REGISTRATION_IN_PROGRESS/);
assert.match(migration,/NOT IN \(\'draft\'\)/);
assert.match(migration,/HUMAN_HANDOVER/);
assert.match(migration,/ON CONFLICT\(sequence_id,step\) DO NOTHING/);
assert.match(migration,/WHATSAPP_COMPLIANCE_GATE/);
assert.match(migration,/pg_advisory_xact_lock/);
assert.match(migration,/GLOBAL_SAFE_MODE_OR_FOLLOWUP_MODULE_PAUSED/);
assert.match(migration,/global_safe_mode IS TRUE/);
assert.match(migration,/trg_kdj_followup_stop_from_pendaftar/);
assert.match(migration,/trg_kdj_followup_stop_from_booking/);
assert.match(migration,/trg_kdj_followup_stop_from_document/);
assert.match(migration,/LEGACY_PRE_ELIGIBILITY_CYCLE/);
assert.match(migration,/MIGRATION_BLOCKED: PROCESSING\/UNKNOWN FU jobs require reconciliation/);
assert.match(migration,/status='CANCELLED',stop_reason=CASE/);
assert.match(migration,/pg_catalog.lower\(pg_catalog.btrim\(p.status_pendaftaran\)\) NOT IN \('draft'\)/);
const inboundFunction = migration.match(/CREATE OR REPLACE FUNCTION public\.kdj_record_followup_inbound\([\s\S]*?\$function\$;/)?.[0] || '';
assert.ok(inboundFunction, 'Inbound RPC definition must exist.');
assert.doesNotMatch(inboundFunction,/INSERT INTO public\.kdj_followup_jobs/, 'Inbound RPC must never create FU jobs directly.');
if (bot) {
  assert.match(bot, /kdj_record_followup_inbound/);
  assert.match(bot, /isFollowupConsentMessage/);
  assert.match(bot, /EXPLICIT_SETUJU_FU_REPLY/);
} else {
  console.log('[SKIP] Cross-repository Bot source assertion: kdj-wa-bot is not checked out in this isolated Portal CI workspace; Bot CI validates the Bot repository independently.');
}
assert.match(api,/dispatch_enabled: dispatchEnabled/);
assert.match(api,/gate\.delivery_enabled === true/);
assert.match(api,/gate\.compliance_status === 'APPROVED'/);
assert.match(api,/gate\.approved_channel === 'WHATSAPP_CLOUD_API'/);
assert.match(api,/heartbeat\?\.details\?\.provider === 'WHATSAPP_CLOUD_API'/);
assert.match(api,/heartbeat\?\.details\?\.webhook_configured === true/);
assert.match(api,/heartbeat\?\.details\?\.template_h1/);
assert.match(api,/gate\.approved_templates\?\.H1/);
assert.match(api,/workerApprovalMatches/);
assert.match(api,/KDJ-WA-FU-2\.0/);
assert.match(api,/KDJ-WA-FU-3\.0/);
assert.match(consentRoute,/\['KDJ-WA-FU-2\.0', 'KDJ-WA-FU-3\.0'\]/);
const cloudMigration=fs.readFileSync(new URL('../supabase/migrations/20261204180446_kdj_followup_cloud_api_dispatch_v1_20261205.sql',import.meta.url),'utf8');
assert.match(cloudMigration,/kdj_claim_followup_cloud_jobs/);
assert.match(cloudMigration,/kdj_mark_followup_cloud_send_started/);
assert.match(cloudMigration,/kdj_finish_followup_cloud_job/);
assert.match(cloudMigration,/kdj_record_followup_cloud_reply/);
assert.match(cloudMigration,/kdj_claim_followup_consent_prompt/);
assert.match(cloudMigration,/kdj_finish_followup_consent_prompt/);
assert.match(cloudMigration,/FOLLOWUP_CONSENT_VERSION_MISMATCH/);
assert.match(cloudMigration,/FOLLOWUP_WHATSAPP_CONSENT_PROMPT_NOT_SENT/);
assert.match(cloudMigration,/followup_lead_status_compat/);
assert.match(cloudMigration,/pg_advisory_xact_lock/);
assert.match(cloudMigration,/INSERT INTO public\.pendaftar/);
assert.match(cloudMigration,/template_language/);
assert.ok(cloudMigration.includes("NOT IN ('draft', 'leads baru', 'lead baru')"), 'Default Leads Baru status must remain a lead, not an active registration.');
assert.match(cloudMigration,/delivery_enabled = false/);
assert.match(cloudMigration,/FOLLOWUP_CLOUD_WORKER_HEARTBEAT_STALE/);
assert.match(cloudMigration,/DELIVERY_UNKNOWN/);
const botWorkerFile = botRoot ? new URL('lib/followup-cloud-api.js', botRoot) : null;
if (fs.existsSync(botWorkerFile)) {
  const worker=fs.readFileSync(botWorkerFile,'utf8');
  assert.match(worker,/graph\.facebook\.com/);
  assert.match(worker,/kdj_mark_followup_cloud_send_started/);
  assert.match(worker,/kdj_finish_followup_cloud_job/);
  assert.doesNotMatch(worker,/whatsapp-web\.js|client\.sendMessage/);
  const handler=fs.readFileSync(new URL('lib/whatsapp/message-handler.js',botRoot),'utf8');
  assert.match(handler,/FOLLOWUP_CONSENT_PROMPT/);
  assert.match(handler,/consentedNow/);
} else {
  console.log('[SKIP] Cross-repository Cloud API worker assertion: Bot repo is not present in isolated Portal CI workspace; Bot CI tests the worker independently.');
}
console.log('PASS: idle evaluator, lifecycle stops, idempotency, Cloud API release gate and no Web.js follow-up dispatch.');
