import assert from 'node:assert/strict';
import fs from 'node:fs';
const migration=fs.readFileSync(new URL('../supabase/migrations/20261109133525_kdj_lead_qualification_fu_final_20261109.sql',import.meta.url),'utf8');
const botFile = new URL('../../kdj-wa-bot/lib/system-ops.js', import.meta.url);
const bot = fs.existsSync(botFile) ? fs.readFileSync(botFile, 'utf8') : null;
const api=fs.readFileSync(new URL('../app/api/admin/followups/route.js',import.meta.url),'utf8');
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
} else {
  console.log('[SKIP] Cross-repository Bot source assertion: kdj-wa-bot is not checked out in this isolated Portal CI workspace; Bot CI validates the Bot repository independently.');
}
assert.match(api,/dispatch_enabled: false/);
console.log('PASS: idle evaluator, lifecycle stops, idempotency, delivery stays blocked.');
