import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const migration = read('docs/database/migration-source-archive/2026-11-12/20261108_kdj_monitoring_followup_foundation.sql');
const systemApi = read('app/api/admin/system/route.js');
const followupApi = read('app/api/admin/followups/route.js');
const consentApi = read('app/api/followups/consent/route.js');
const botRoot = path.resolve(root, '..', 'kdj-wa-bot');

function readExternalBot(relativePath) {
    const absolutePath = path.resolve(botRoot, relativePath);
    if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
        if (process.env.KDJ_REQUIRE_BOT_REPO === '1') {
            throw new Error(`Required external Bot file missing: ${absolutePath}`);
        }
        console.log(`SKIP [EXTERNAL_BOT_REPO_MISSING]: ${absolutePath}`);
        return null;
    }
    return fs.readFileSync(absolutePath, 'utf8');
}
const adminPage = read('app/admin/page.js');
const followupPanel = read('app/admin/components/AdminFollowupsPanel.jsx');
const monitoringPanel = read('app/admin/components/AdminSystemPanel.jsx');
const publicPage = read('app/page.js');

assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.kdj_system_heartbeats/);
assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.kdj_system_incidents/);
assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.kdj_followup_jobs/);
assert.match(migration, /delivery_enabled boolean NOT NULL DEFAULT false/);
assert.match(migration, /compliance_status text NOT NULL DEFAULT 'BLOCKED'/);
assert.match(migration, /'HELD_COMPLIANCE'/);
assert.match(migration, /trg_kdj_cancel_fu_on_human_handover/);
assert.match(migration, /trg_kdj_cancel_fu_on_active_booking/);
assert.match(migration, /ALTER TABLE public\.kdj_followup_control_events ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /delivery_enabled = false OR/);
assert.match(migration, /kdj_admin_stop_followup/);
assert.match(migration, /kdj_record_followup_inbound/);
assert.match(migration, /REVOKE ALL ON FUNCTION public\.kdj_record_followup_inbound[^;]+FROM PUBLIC, anon, authenticated/);

assert.match(systemApi, /auth\.admin\.role !== 'Super Admin'/);
assert.match(systemApi, /kdj_record_system_heartbeat/);
assert.match(systemApi, /kdj_update_system_incident/);
assert.match(followupApi, /auth\.admin\.role !== 'Super Admin'/);
assert.match(followupApi, /kdj_admin_stop_followup/);
assert.match(consentApi, /getUserSession/);
assert.match(consentApi, /kdj_set_followup_consent/);
assert.match(adminPage, /AdminSystemPanel/);
assert.match(adminPage, /AdminFollowupsPanel/);
assert.match(followupPanel, /Stop FU/);
assert.match(monitoringPanel, /Incident Operasional/);
assert.doesNotMatch(publicPage, /Saya setuju menerima maksimal 3 pesan tindak lanjut WhatsApp|Tidak dicentang secara default|handleFollowupConsentChange|followupConsent|followup_consent/, 'Step 2 does not render or submit the optional follow-up consent control.');
assert.match(consentApi, /typeof body\.consented !== 'boolean'/, 'Consent API still requires an explicit boolean choice.');
assert.match(consentApi, /p_consented: body\.consented/, 'Consent API persists only the explicit consent value.');

console.log('PASS [PORTAL]: monitoring/FU schema, role gates, lifecycle cancellation, consent, and UI integration contracts.');

const bot = readExternalBot('index.js');
const botMessageHandler = readExternalBot(path.join('lib', 'whatsapp', 'message-handler.js'));
const systemOps = readExternalBot(path.join('lib', 'system-ops.js'));

if (bot !== null) {
    assert.ok(/recordFollowupInbound/.test(bot), 'Bot index.js must integrate recordFollowupInbound');
    assert.ok(/startBotSystemHeartbeats/.test(bot), 'Bot index.js must integrate startBotSystemHeartbeats');
}
if (botMessageHandler !== null) {
    assert.ok(/'gemini'/.test(botMessageHandler), 'Bot message handler must retain Gemini provider integration');
}
if (systemOps !== null) {
    assert.ok(/kdj_record_followup_inbound/.test(systemOps), 'Bot system-ops must record follow-up inbound events');
    assert.ok(/kdj_set_followup_consent/.test(systemOps), 'Bot system-ops must persist follow-up consent');
}

console.log('PASS: monitoring/FU contract checks completed; missing sibling Bot files are explicitly skipped.');
