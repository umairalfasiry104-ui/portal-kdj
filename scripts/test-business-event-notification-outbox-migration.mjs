import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261228160000_kdj_business_event_notification_outbox_v1.sql'), 'utf8');
const fixture = fs.readFileSync(path.join(root, 'scripts/fixtures/test-business-event-outbox-setup.sql'), 'utf8');
const db = new PGlite();
const ids = {
    super: '90000000-0000-4000-8000-000000000001',
    verifier: '90000000-0000-4000-8000-000000000002',
    consultant: '90000000-0000-4000-8000-000000000003',
    finance: '90000000-0000-4000-8000-000000000004',
    viewer: '90000000-0000-4000-8000-000000000005',
    student: '91000000-0000-4000-8000-000000000001'
};
const scalar = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const uuid = () => crypto.randomUUID();

async function addDoc(type, pendaftarId = ids.student, id = uuid()) {
    await db.query('INSERT INTO public.kdj_student_progress_document_events(id,pendaftar_id,event_type) VALUES($1,$2,$3)',
        [id, pendaftarId, type === 'DOCUMENT_PUBLISHED' ? 'PUBLISH' : 'UNPUBLISH']);
    return id;
}
async function addRefund(type, pendaftarId = ids.student, id = uuid()) {
    await db.query('INSERT INTO public.kdj_departure_payment_events(id,pendaftar_id,event_type) VALUES($1,$2,$3)',
        [id, pendaftarId, type]);
    return id;
}
async function reserve(token, kind = 'DOCUMENT') {
    return scalar('SELECT public.kdj_reserve_scheduled_outbound($1,$2,$3,false,NULL,60,180) AS value',
        [token, kind, 'd05e:' + token]);
}

try {
    await db.exec(fixture);
    const sourceSql = "SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('owner',p.proowner,'acl',p.proacl,'config',p.proconfig,'security',p.prosecdef,'definition',pg_catalog.pg_get_functiondef(p.oid)) ORDER BY p.oid) AS functions FROM pg_catalog.pg_proc p WHERE p.oid IN ('public.kdj_admin_publish_student_progress_document(uuid,uuid,boolean)'::regprocedure,'public.kdj_admin_unpublish_student_progress_document(uuid,uuid,text)'::regprocedure,'public.kdj_admin_create_refund_request(uuid,text,text,text,integer,text,text,text,uuid)'::regprocedure,'public.kdj_admin_decide_refund_request(uuid,text,text,uuid)'::regprocedure,'public.kdj_admin_complete_refund_transfer(uuid,uuid)'::regprocedure)";
    const before = await scalar(sourceSql);
    await db.exec(migration);
    const after = await scalar(sourceSql);
    assert.deepEqual(after.functions, before.functions);
    const gate = await scalar('SELECT delivery_enabled,circuit_breaker_tripped_at,circuit_breaker_threshold FROM public.kdj_followup_wweb_gate WHERE id=1');
    assert.deepEqual(gate, { delivery_enabled: false, circuit_breaker_tripped_at: null, circuit_breaker_threshold: 3 });
    console.log('PASS: migration applies; guarded source RPC definitions/owner/ACL/security and WWeb default OFF stay unchanged.');

    await db.query('INSERT INTO public.pendaftar(id,no_wa) VALUES($1,$2)', [ids.student, '081234567890']);
    const docPublish = await addDoc('DOCUMENT_PUBLISHED');
    await addDoc('DOCUMENT_UNPUBLISHED');
    const refundTypes = ['REFUND_REQUESTED', 'REFUND_APPROVED', 'REFUND_REJECTED', 'REFUND_CANCELLED', 'REFUND_TRANSFERRED'];
    for (const type of refundTypes) await addRefund(type);

    const eventCounts = await scalar("SELECT count(*)::integer total,count(*) FILTER(WHERE event_domain='DEPARTURE_DOCUMENT')::integer documents,count(*) FILTER(WHERE event_domain='REFUND')::integer refunds FROM public.kdj_business_event_notification_outbox");
    assert.deepEqual(eventCounts, { total: 7, documents: 2, refunds: 5 });
    const replay = await scalar("SELECT public.kdj_enqueue_business_event_notification('DEPARTURE_DOCUMENT','DOCUMENT_PUBLISHED',$1,$2) AS id", [docPublish, ids.student]);
    const original = await scalar('SELECT id FROM public.kdj_business_event_notification_outbox WHERE source_event_id=$1', [docPublish]);
    assert.equal(replay.id, original.id);

    await db.exec('BEGIN');
    const rollbackId = uuid();
    await db.query('INSERT INTO public.kdj_student_progress_document_events(id,pendaftar_id,event_type) VALUES($1,$2,$3)', [rollbackId, ids.student, 'PUBLISH']);
    await db.exec('ROLLBACK');
    assert.equal((await scalar('SELECT count(*)::integer n FROM public.kdj_business_event_notification_outbox')).n, 7);
    assert.equal((await scalar('SELECT count(*)::integer n FROM public.kdj_student_progress_document_events WHERE id=$1', [rollbackId])).n, 0);
    console.log('PASS: 2 document + 5 refund events enqueue; replay is idempotent; rollback leaves no outbox orphan.');

    const unsafe = await scalar("SELECT count(*)::integer n FROM public.kdj_business_event_notification_outbox WHERE message_text ~* '(https?://|www[.]|[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(^|/)(progress|refund|storage|documents?)/)'");
    assert.equal(unsafe.n, 0);
    assert.equal((await scalar('SELECT count(DISTINCT event_type)::integer n FROM public.kdj_business_event_notification_outbox')).n, 7);
    console.log('PASS: all 7 fixed message snapshots exclude URLs, storage paths, hashes and internal UUIDs.');

    await db.query('UPDATE public.kdj_system_controls SET global_safe_mode=true WHERE id=1');
    let hold = await scalar("SELECT public.kdj_claim_business_event_notification('test-worker',120) AS value");
    assert.equal(hold.value.claimed, false);
    await db.query('UPDATE public.kdj_system_controls SET global_safe_mode=false,safe_mode_outbound=true WHERE id=1');
    hold = await scalar("SELECT public.kdj_claim_business_event_notification('test-worker',120) AS value");
    assert.equal(hold.value.claimed, false);
    await db.exec("UPDATE public.kdj_system_controls SET safe_mode_outbound=false,paused_modules=ARRAY['business_event_notifications'] WHERE id=1");
    hold = await scalar("SELECT public.kdj_claim_business_event_notification('test-worker',120) AS value");
    assert.equal(hold.value.claimed, false);
    await db.query('UPDATE public.kdj_system_controls SET paused_modules=ARRAY[]::text[] WHERE id=1');
    await db.query('UPDATE public.kdj_followup_wweb_gate SET circuit_breaker_tripped_at=now() WHERE id=1');
    hold = await scalar("SELECT public.kdj_claim_business_event_notification('test-worker',120) AS value");
    assert.equal(hold.value.claimed, false);
    await db.query('UPDATE public.kdj_followup_wweb_gate SET circuit_breaker_tripped_at=NULL WHERE id=1');
    console.log('PASS: global_safe_mode, safe_mode_outbound, paused_modules and shared circuit breaker hold claims.');

    const first = await scalar("SELECT public.kdj_claim_business_event_notification('test-worker',120) AS value");
    assert.equal(first.value.claimed, true);
    const job = first.value.job;
    const started = await scalar('SELECT public.kdj_mark_send_started_business_event_notification($1,$2) AS value', [job.notification_id, job.claim_token]);
    assert.equal(started.value.success, true);
    const unknown = await scalar("SELECT public.kdj_finish_business_event_notification($1,$2,'UNKNOWN',NULL,'SEND_TIMEOUT','Ambiguous result') AS value", [job.notification_id, job.claim_token]);
    assert.equal(unknown.value.status, 'UNKNOWN');
    assert.equal((await scalar('SELECT state FROM public.kdj_outbound_daily_reservations WHERE reservation_id=$1', [job.claim_token])).state, 'UNKNOWN');
    assert.equal((await scalar('SELECT scheduled_outbound_sent FROM public.kdj_outbound_daily_counters')).scheduled_outbound_sent, 1);
    const second = await scalar("SELECT public.kdj_claim_business_event_notification('test-worker',120) AS value");
    assert.equal(second.value.claimed, true);
    assert.notEqual(second.value.job.notification_id, job.notification_id);
    const preSendFailed = await scalar("SELECT public.kdj_finish_business_event_notification($1,$2,'FAILED',NULL,'PRE_SEND_FAILURE','Recipient not resolved') AS value",
        [second.value.job.notification_id, second.value.job.claim_token]);
    assert.equal(preSendFailed.value.success, true);
    assert.equal((await scalar('SELECT state FROM public.kdj_outbound_daily_reservations WHERE reservation_id=$1', [second.value.job.claim_token])).state, 'RELEASED');
    console.log('PASS: post-SEND_STARTED UNKNOWN consumes quota and is not auto-retried; pre-send FAILED releases quota.');

    await db.query('DELETE FROM public.kdj_outbound_daily_reservations');
    await db.query('UPDATE public.kdj_outbound_daily_counters SET scheduled_outbound_reserved=0,scheduled_outbound_sent=0');
    for (let i = 0; i < 60; i++) assert.equal((await reserve(uuid(), i % 2 ? 'REFUND' : 'DOCUMENT')).value.reserved, true);
    const full = await scalar("SELECT public.kdj_claim_business_event_notification('quota-worker',120) AS value");
    assert.equal(full.value.claimed, false);
    assert.equal(full.value.reason, 'TOTAL_DAILY_OUTBOUND_LIMIT');
    assert.deepEqual(await scalar('SELECT scheduled_outbound_reserved,scheduled_outbound_sent FROM public.kdj_outbound_daily_counters'),
        { scheduled_outbound_reserved: 60, scheduled_outbound_sent: 0 });
    console.log('PASS: DOCUMENT and REFUND share the combined 60/day counter.');

    await db.query('DELETE FROM public.kdj_outbound_daily_reservations');
    await db.query('UPDATE public.kdj_outbound_daily_counters SET scheduled_outbound_reserved=0,scheduled_outbound_sent=0');
    const docRetry = await addDoc('DOCUMENT_PUBLISHED');
    const docUnknown = await addDoc('DOCUMENT_UNPUBLISHED');
    const refundSent = await addRefund('REFUND_APPROVED');
    const refundCancel = await addRefund('REFUND_CANCELLED');
    const rowId = async (sourceId) => (await scalar('SELECT id FROM public.kdj_business_event_notification_outbox WHERE source_event_id=$1', [sourceId])).id;
    const docRetryId = await rowId(docRetry);
    const docUnknownId = await rowId(docUnknown);
    const refundSentId = await rowId(refundSent);
    const refundCancelId = await rowId(refundCancel);

    await db.query("UPDATE public.kdj_business_event_notification_outbox SET status='FAILED',next_attempt_at=NULL WHERE id=$1", [docRetryId]);
    let result = await scalar("SELECT public.kdj_admin_reconcile_business_event_notification($1,'DEPARTURE_DOCUMENT','RETRY','Valid retry reason',$2,NULL) AS value", [docRetryId, ids.verifier]);
    assert.equal(result.value.status, 'PENDING');
    await db.query("UPDATE public.kdj_business_event_notification_outbox SET status='UNKNOWN',send_started_at=now() WHERE id=$1", [docUnknownId]);
    result = await scalar("SELECT public.kdj_admin_reconcile_business_event_notification($1,'DEPARTURE_DOCUMENT','MARK_FAILED_RETRYABLE','Manual result confirmed',$2,NULL) AS value", [docUnknownId, ids.verifier]);
    assert.equal(result.value.status, 'PENDING');
    await db.query("UPDATE public.kdj_business_event_notification_outbox SET status='UNKNOWN',send_started_at=now() WHERE id=$1", [refundSentId]);
    result = await scalar("SELECT public.kdj_admin_reconcile_business_event_notification($1,'REFUND','MARK_SENT','Provider confirms delivered',$2,'wamid.MANUAL') AS value", [refundSentId, ids.finance]);
    assert.equal(result.value.status, 'SENT');
    await db.query("UPDATE public.kdj_business_event_notification_outbox SET status='UNKNOWN',send_started_at=now() WHERE id=$1", [refundCancelId]);
    result = await scalar("SELECT public.kdj_admin_reconcile_business_event_notification($1,'REFUND','CANCEL','Duplicate will not resend',$2,NULL) AS value", [refundCancelId, ids.finance]);
    assert.equal(result.value.status, 'CANCELLED');

    await assert.rejects(db.query("SELECT public.kdj_admin_reconcile_business_event_notification($1,'REFUND','CANCEL','Cross domain denied',$2,NULL)", [refundSentId, ids.verifier]), /BUSINESS_EVENT_NOTIFICATION_DOMAIN_ROLE_REQUIRED/);
    await assert.rejects(db.query("SELECT public.kdj_admin_reconcile_business_event_notification($1,'DEPARTURE_DOCUMENT','CANCEL','Cross domain denied',$2,NULL)", [docRetryId, ids.finance]), /BUSINESS_EVENT_NOTIFICATION_DOMAIN_ROLE_REQUIRED/);
    for (const actor of [ids.consultant, ids.viewer]) {
        for (const domain of ['DEPARTURE_DOCUMENT', 'REFUND']) {
            const target = domain === 'DEPARTURE_DOCUMENT' ? docRetryId : refundSentId;
            await assert.rejects(db.query('SELECT public.kdj_admin_reconcile_business_event_notification($1,$2,$3,$4,$5,NULL)', [target, domain, 'CANCEL', 'Unauthorized role', actor]), /BUSINESS_EVENT_NOTIFICATION_DOMAIN_ROLE_REQUIRED/);
        }
    }
    await assert.rejects(db.query("SELECT public.kdj_admin_reconcile_business_event_notification($1,'REFUND','MARK_SENT','Missing provider ID',$2,NULL)", [refundCancelId, ids.finance]), /INVALID_BUSINESS_EVENT_RECONCILIATION/);
    await assert.rejects(db.query("SELECT public.kdj_admin_reconcile_business_event_notification($1,'REFUND','CANCEL','',$2,NULL)", [refundCancelId, ids.finance]), /INVALID_BUSINESS_EVENT_RECONCILIATION/);
    await db.query("UPDATE public.kdj_business_event_notification_outbox SET status='FAILED',next_attempt_at=NULL WHERE id=$1", [docRetryId]);
    result = await scalar("SELECT public.kdj_admin_reconcile_business_event_notification($1,'DEPARTURE_DOCUMENT','CANCEL','Super Admin final decision',$2,NULL) AS value", [docRetryId, ids.super]);
    assert.equal(result.value.status, 'CANCELLED');
    console.log('PASS: FAILED retry and UNKNOWN reconciliation; exact Super Admin/Verifikator/Keuangan domain RBAC; Konsultan/Viewer denied.');

    const security = await scalar("SELECT (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='public.kdj_business_event_notification_outbox'::regclass) rls,has_table_privilege('anon','public.kdj_business_event_notification_outbox','SELECT') anon_read,has_table_privilege('authenticated','public.kdj_business_event_notification_outbox','SELECT') auth_read,has_table_privilege('service_role','public.kdj_business_event_notification_outbox','SELECT') service_read,has_function_privilege('anon','public.kdj_claim_business_event_notification(text,integer)','EXECUTE') anon_exec,has_function_privilege('authenticated','public.kdj_admin_reconcile_business_event_notification(uuid,text,text,text,uuid,text)','EXECUTE') auth_exec,has_function_privilege('service_role','public.kdj_claim_business_event_notification(text,integer)','EXECUTE') service_exec,(SELECT prosecdef FROM pg_catalog.pg_proc WHERE oid='public.kdj_claim_business_event_notification(text,integer)'::regprocedure) definer,(SELECT proconfig FROM pg_catalog.pg_proc WHERE oid='public.kdj_claim_business_event_notification(text,integer)'::regprocedure) config,(SELECT pg_catalog.pg_get_userbyid(proowner) FROM pg_catalog.pg_proc WHERE oid='public.kdj_claim_business_event_notification(text,integer)'::regprocedure) owner");
    assert.equal(security.rls, true);
    assert.equal(security.anon_read, false);
    assert.equal(security.auth_read, false);
    assert.equal(security.service_read, true);
    assert.equal(security.anon_exec, false);
    assert.equal(security.auth_exec, false);
    assert.equal(security.service_exec, true);
    assert.equal(security.definer, true);
    assert.ok(Array.isArray(security.config) && security.config.some((value) => String(value).includes('search_path=""')));
    assert.equal(security.owner, 'postgres');
    await assert.rejects(db.query('DELETE FROM public.kdj_business_event_notification_outbox WHERE id=$1', [docRetryId]), /BUSINESS_EVENT_NOTIFICATION_OUTBOX_APPEND_ONLY/);
    console.log('PASS: strict RLS/ACL, SECURITY DEFINER empty search_path, postgres owner, service_role access, hard-delete blocked.');
    console.log('PASS: D-05e business-event notification outbox PGlite migration contract.');
} finally {
    await db.close();
}
