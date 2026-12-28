import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationDir = path.join(root, 'supabase', 'migrations');
const firstTarget = '20261227150000';
const lastTarget = '20261228160000';
const targetMigrations = fs.readdirSync(migrationDir).filter((name) =>
  name.endsWith('.sql') && name.slice(0,14) >= firstTarget && name.slice(0,14) <= lastTarget
).sort();
assert.equal(targetMigrations.length,16,'Expected exactly protected D-01..D-05e migrations.');
assert.match(targetMigrations[14],/^20261228153000_/);
assert.match(targetMigrations[15],/^20261228160000_/);

const db = new PGlite({extensions:{pgcrypto}});
const scalar = async (sql,params=[]) => (await db.query(sql,params)).rows[0];
const rows = async (sql,params=[]) => (await db.query(sql,params)).rows;
const uuid = () => crypto.randomUUID();
const ids = {
  super:'90000000-0000-4000-8000-000000000001',
  verifier:'90000000-0000-4000-8000-000000000002',
  consultant:'90000000-0000-4000-8000-000000000003',
  finance:'90000000-0000-4000-8000-000000000004',
  viewer:'90000000-0000-4000-8000-000000000005'
};

async function applySql(file) {
  const sql = fs.readFileSync(path.join(migrationDir,file),'utf8').replace(/^\uFEFF/,'');
  try { await db.exec(sql); }
  catch(error) { error.message = 'Migration replay failed at '+file+': '+error.message; throw error; }
}
async function applyCutoverDoc(file) {
  const docPath = path.join(root, 'docs', 'cutover-20261228', file);
  const sql = fs.readFileSync(docPath, 'utf8').replace(/^\uFEFF/, '');
  try { await db.exec(sql); }
  catch(error) { error.message = 'Cutover delta replay failed at '+file+': '+error.message; throw error; }
}
async function seedPlatform() {
  await db.exec([
    'CREATE SCHEMA IF NOT EXISTS extensions;',
    'CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;',
    'CREATE SCHEMA IF NOT EXISTS storage;',
    'CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text NOT NULL,public boolean NOT NULL DEFAULT false,file_size_limit bigint,allowed_mime_types text[]);',
    'CREATE TABLE IF NOT EXISTS storage.objects(id text PRIMARY KEY,bucket_id text NOT NULL,name text NOT NULL);',
    'ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;',
    'DO $roles$ BEGIN',
    "IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;",
    "IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;",
    "IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;",
    "IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='postgres') THEN CREATE ROLE postgres SUPERUSER; END IF;",
    'END; $roles$;'
  ].join('\n'));
}
async function replaySchema() {
  await seedPlatform();
  const baseline = fs.readdirSync(migrationDir).filter(n => n.endsWith('.sql') && n < firstTarget).sort();
  assert.equal(baseline.length, 38, 'Expected 37 Production historical migrations plus one pg_cron migration.');
  assert.ok(baseline.includes('20261125035817_support_jordan_yemen_whatsapp_numbers.sql'));
  let applied = 0;
  for (const file of baseline) {
    if (file.startsWith('20261109134305_')) {
      console.log('PGlite skip (pg_cron unavailable): ' + file);
      continue;
    }
    await applySql(file);
    applied++;
  }
  assert.equal(applied, 37);

  // Production has already installed Admin Keuangan in the role CHECK.
  // Delta A replaces #2 only for the financial-document resend role gate.
  await applyCutoverDoc('delta-a-resend-gate.sql');
  for (const file of targetMigrations.slice(2, 6)) await applySql(file); // #3-#6

  // Remove the empty historic H-45 table set immediately before replacement #7.
  await applyCutoverDoc('delta-b-retire-old-h45-thin-trigger.sql');
  for (const file of targetMigrations.slice(6)) await applySql(file); // #7-#16

  console.log('PASS: Production-path replay applied 37 historical migrations + Delta A + #3-#16 + Delta B; skipped only pg_cron.');
}async function seedAdmins() {
  await db.query('INSERT INTO public.admins(id,username,nama_admin,role,is_active) VALUES ($1,$2,$3,$4,true),($5,$6,$7,$8,true),($9,$10,$11,$12,true),($13,$14,$15,$16,true),($17,$18,$19,$20,true)',[
    ids.super,'d05f-super','D05f Super Admin','Super Admin',
    ids.verifier,'d05f-verifier','D05f Verifikator','Admin Verifikator',
    ids.consultant,'d05f-consultant','D05f Konsultan','Admin Konsultan',
    ids.finance,'d05f-finance','D05f Keuangan','Admin Keuangan',
    ids.viewer,'d05f-viewer','D05f Viewer','Admin Viewer'
  ]);
}
async function seedApplicant(name,phone,status='Approved') {
  const id=uuid();
  const localPhone=phone||('08'+String(Math.floor(Math.random()*1e10)).padStart(10,'0'));
  await db.query("INSERT INTO public.pendaftar(id,no_wa,nama_leads,nama_lengkap,status_pendaftaran,pilihan_kampus,pilihan_jurusan,passport_status,chat_handler) VALUES($1,$2,$3,CASE WHEN $4='Approved' THEN $3 ELSE NULL END,$4,CASE WHEN $4='Approved' THEN 'University of Jordan' ELSE NULL END,CASE WHEN $4='Approved' THEN 'Dirosat Islamiyah' ELSE NULL END,CASE WHEN $4='Approved' THEN 'SUDAH_ADA' ELSE 'BELUM_ADA' END,'BOT')",
    [id,localPhone,name,status]);
  if(status==='Approved') {
    await db.query("INSERT INTO public.kdj_registration_payments(pendaftar_id,invoice_ref,amount_idr,status,initial_submission_at,deadline_at,paid_at,verified_by,verified_at) VALUES($1,$2,2000000,'PAID',now()-interval '1 day',now()+interval '1 day',now(),$3,now())",[id,'D05F-REG-'+id,ids.finance]);
    for(const type of ['pasfoto','ijazah','transkrip','akta_kelahiran','paspor']) {
      await db.query("INSERT INTO public.dokumen_pendaftar(pendaftar_id,jenis_dokumen,file_path,status_dokumen) VALUES($1,$2,$3,'approved')",
        [id,type,'d05f/'+id+'/'+type+'.pdf']);
    }
  }
  return {id,phone:localPhone};
}

async function testPhoneHelpers() {
  const tests=[
    ['081234567890','081234567890'],['6281234567890','081234567890'],['+62 812-3456-7890','081234567890'],
    ['0791234567','962791234567'],['+962771234567','962771234567'],['0771234567',null],
    ['0711234567','967711234567'],['+967721234567','967721234567'],['0721234567',null],
    ['12345',null],['+12025550123',null]
  ];
  for(const [input,expected] of tests) assert.equal((await scalar('SELECT private.kdj_normalize_supported_phone($1) value',[input])).value,expected,input);
  assert.deepEqual((await scalar("SELECT private.kdj_supported_phone_aliases('081234567890') value")).value,['081234567890','6281234567890','+6281234567890']);
  assert.deepEqual((await scalar("SELECT private.kdj_supported_phone_aliases('0791234567') value")).value,['962791234567','+962791234567','0791234567']);
  assert.deepEqual((await scalar("SELECT private.kdj_supported_phone_aliases('0711234567') value")).value,['967711234567','+967711234567','0711234567']);
  assert.deepEqual((await scalar("SELECT private.kdj_supported_phone_aliases('+967721234567') value")).value,['967721234567','+967721234567']);
  assert.deepEqual((await scalar("SELECT private.kdj_supported_phone_aliases('0721234567') value")).value,[]);
  const acl=await scalar("SELECT has_function_privilege('anon','private.kdj_normalize_supported_phone(text)','EXECUTE') a1,has_function_privilege('authenticated','private.kdj_normalize_supported_phone(text)','EXECUTE') a2,has_function_privilege('service_role','private.kdj_normalize_supported_phone(text)','EXECUTE') a3,has_function_privilege('anon','private.kdj_supported_phone_aliases(text)','EXECUTE') b1,has_function_privilege('authenticated','private.kdj_supported_phone_aliases(text)','EXECUTE') b2,has_function_privilege('service_role','private.kdj_supported_phone_aliases(text)','EXECUTE') b3");
  assert.deepEqual(acl,{a1:false,a2:false,a3:false,b1:false,b2:false,b3:false});
  console.log('PASS a: original ID/JO/YE helpers, ambiguous/invalid rejection, aliases and direct EXECUTE denial.');
}
async function recordDocument(applicantId,type,name) {
  const result=await scalar('SELECT public.kdj_admin_record_student_progress_document($1::uuid,$2::text,$3::text,$4::text,$5::text,128::bigint,NULL::text,$6::uuid,NULL::text) value',
    [applicantId,type,'progress/'+applicantId+'/'+type.toLowerCase()+'/'+name,name,'application/pdf',ids.verifier]);
  return result.value.document_id;
}
async function testDocumentOutbox() {
  const applicant=await seedApplicant('D05f Document Applicant','081234567890');
  const doc=await recordDocument(applicant.id,'LOA','d05f-loa.pdf');
  await db.query('SELECT public.kdj_admin_publish_student_progress_document($1::uuid,$2::uuid,false)',[doc,ids.verifier]);
  await db.query("SELECT public.kdj_admin_unpublish_student_progress_document($1::uuid,$2::uuid,'D05f E2E unpublish reason')",[doc,ids.verifier]);
  const events=await rows("SELECT e.id,e.event_type,o.id outbox_id,o.event_domain,o.event_type outbox_type,o.message_text FROM public.kdj_student_progress_document_events e JOIN public.kdj_business_event_notification_outbox o ON o.source_event_id=e.id WHERE e.document_id=$1 AND e.event_type IN('PUBLISH','UNPUBLISH') ORDER BY e.created_at,e.id",[doc]);
  assert.equal(events.length,2);
  assert.deepEqual(events.map(e=>e.outbox_type),['DOCUMENT_PUBLISHED','DOCUMENT_UNPUBLISHED']);
  for(const e of events) {
    assert.equal(e.event_domain,'DEPARTURE_DOCUMENT');
    assert.ok(!/(https?:\/\/|www\.|[0-9a-f]{64}|(^|\/)(progress|refund|storage|documents?)\/)/i.test(e.message_text));
    assert.ok(!e.message_text.includes(ids.verifier));
    assert.ok(!e.message_text.includes('D05f E2E unpublish reason'));
    const replay=await scalar('SELECT public.kdj_enqueue_business_event_notification($1::text,$2::text,$3::uuid,$4::uuid) value',['DEPARTURE_DOCUMENT',e.outbox_type,e.id,applicant.id]);
    assert.equal(replay.value,e.outbox_id);
  }
  const second=await seedApplicant('D05f Rollback Applicant','081234567891');
  const rollbackDoc=await recordDocument(second.id,'SUKETMAH','rollback.pdf');
  const before=await scalar('SELECT count(*)::int n FROM public.kdj_business_event_notification_outbox');
  await db.exec('BEGIN');
  await db.query('SELECT public.kdj_admin_publish_student_progress_document($1::uuid,$2::uuid,false)',[rollbackDoc,ids.verifier]);
  await db.exec('ROLLBACK');
  assert.equal((await scalar('SELECT count(*)::int n FROM public.kdj_business_event_notification_outbox')).n,before.n);
  assert.equal((await scalar("SELECT count(*)::int n FROM public.kdj_student_progress_document_events WHERE document_id=$1 AND event_type='PUBLISH'",[rollbackDoc])).n,0);
  assert.deepEqual(await scalar('SELECT document_status,is_current FROM public.kdj_student_progress_documents WHERE id=$1',[rollbackDoc]),{document_status:'UPLOADED_DRAFT',is_current:false});
  console.log('PASS b: real D-02b Publish/Unpublish RPCs trigger sanitized/idempotent outbox rows; rollback removes source and outbox event.');
}
async function selectPackage(applicantId,packageId) {
  return scalar('SELECT public.kdj_select_departure_package($1::uuid,$2::text) value',[applicantId,packageId]);
}
async function verifiedPayment(orderId,applicantId,amount) {
  await db.query("INSERT INTO public.kdj_departure_installments(order_id,pendaftar_id,installment_no,amount_idr,object_path,original_filename,mime_type,size_bytes,sha256,status,verified_by,verified_at) VALUES($1::uuid,$2::uuid,1,$3,'d05f/'||$1::uuid::text||'/refund-proof.pdf','refund-proof.pdf','application/pdf',120,$4,'VERIFIED',$5,now())",[orderId,applicantId,amount,'a'.repeat(64),ids.finance]);
  await db.query("UPDATE public.kdj_departure_orders SET paid_amount_idr=$2,remaining_amount_idr=total_amount_idr-$2,payment_status='PAID',is_locked=true,fully_paid_at=now() WHERE id=$1",[orderId,amount]);
}
async function createRefund(orderId,key,reason) {
  return scalar("SELECT public.kdj_admin_create_refund_request($1::uuid,'FULL_PACKAGE','APPROVED_EXCEPTION',NULL,0,NULL,$2::text,$3::text,$4::uuid) value",[orderId,reason,key,ids.finance]);
}
async function decideRefund(refundId,action,reason=null) {
  return scalar('SELECT public.kdj_admin_decide_refund_request($1::uuid,$2::text,$3::text,$4::uuid) value',[refundId,action,reason,ids.finance]);
}
async function testRefundOutbox() {
  await db.query("INSERT INTO public.kdj_departure_packages(id,name,base_price_idr,description,includes_ticket_visa,is_platinum,is_active,sort_order) VALUES('D05F_REFUND_PACKAGE','D05f Refund Package',40000000,'Full-chain E2E package',true,false,true,900) ON CONFLICT(id) DO NOTHING");
  await db.query("INSERT INTO public.kdj_departure_package_eligibility(package_id,campus,major,all_majors) VALUES('D05F_REFUND_PACKAGE','University of Jordan','Dirosat Islamiyah',false) ON CONFLICT DO NOTHING");
  const scenarios=[];
  for(const label of ['approve','reject','cancel']) {
    const applicant=await seedApplicant('D05f Refund '+label);
    const selected=await selectPackage(applicant.id,'D05F_REFUND_PACKAGE');
    assert.ok(selected.value && selected.value.order && selected.value.order.id,'package selection RPC '+label+': '+JSON.stringify(selected.value));
    await verifiedPayment(selected.value.order.id,applicant.id,Number(selected.value.order.total_amount_idr));
    const reason='INTERNAL_REASON_'+label.toUpperCase()+'_MUST_NOT_ESCAPE';
    const created=await createRefund(selected.value.order.id,'d05f-refund-'+label+'-'+uuid(),reason);
    assert.equal(created.value.success,true);
    const refund=created.value.refund;
    const replay=await createRefund(selected.value.order.id,refund.idempotency_key,reason);
    assert.equal(replay.value.refund.id,refund.id);
    assert.equal(replay.value.idempotent_replay,true);
    if(label==='approve') {
      await decideRefund(refund.id,'APPROVE');
      await db.query("SELECT public.kdj_admin_attach_refund_evidence($1::uuid,'TRANSFER',$2::text,'transfer-proof.pdf','application/pdf',120,$3::text,$4::uuid)",[refund.id,applicant.id+'/'+refund.id+'/TRANSFER/'+uuid()+'.pdf','b'.repeat(64),ids.finance]);
      const transfer=await scalar('SELECT public.kdj_admin_complete_refund_transfer($1::uuid,$2::uuid) value',[refund.id,ids.finance]);
      assert.equal(transfer.value.refund.status,'TRANSFERRED');
    } else if(label==='reject') await decideRefund(refund.id,'REJECT','INTERNAL_DECISION_REJECT_MUST_NOT_ESCAPE');
    else await decideRefund(refund.id,'CANCEL','INTERNAL_DECISION_CANCEL_MUST_NOT_ESCAPE');
    scenarios.push(applicant.id);
  }
  const events=await rows("SELECT e.id,e.event_type,e.pendaftar_id,o.event_domain,o.event_type outbox_type,o.message_text,o.recipient_phone FROM public.kdj_departure_payment_events e JOIN public.kdj_business_event_notification_outbox o ON o.source_event_id=e.id WHERE e.pendaftar_id=ANY($1::uuid[]) AND e.event_type LIKE 'REFUND_%' ORDER BY e.created_at,e.id",[scenarios]);
  assert.equal(events.length,7);
  assert.deepEqual(events.map(e=>e.outbox_type).sort(),['REFUND_REQUESTED','REFUND_REQUESTED','REFUND_REQUESTED','REFUND_APPROVED','REFUND_REJECTED','REFUND_CANCELLED','REFUND_TRANSFERRED'].sort());
  for(const e of events) {
    assert.equal(e.event_domain,'REFUND');
    assert.ok(!/(https?:\/\/|www\.|[0-9a-f]{64}|(^|\/)(progress|refund|storage|documents?)\/)/i.test(e.message_text));
    assert.ok(!e.message_text.includes(ids.finance));
    assert.ok(!e.message_text.includes('INTERNAL_'));
    assert.ok(!e.message_text.includes('d05f-transfer.pdf'));
    assert.ok(e.recipient_phone.length>0);
  }
  console.log('PASS c: real D-04a Create/Decide Approve-Reject-Cancel/Complete Transfer RPCs emit sanitized refund outbox rows, create idempotency holds and no duplicate events.');
}
async function seedFollowup(phone) {
  const sequence=uuid();
  await db.query("INSERT INTO public.kdj_followup_profiles(phone_local,consent_granted,consent_text_version,consented_at,last_inbound_at,sequence_id,sequence_status) VALUES($1,true,'KDJ-WA-FU-3.0',now()-interval '1 day',now()-interval '45 minutes',$2,'ACTIVE')",[phone,sequence]);
  await db.query("INSERT INTO public.kdj_lead_qualifications(phone_local,qualification_status,confirmed_category,confirmed_operational_status,confirmed_by,confirmed_at) VALUES($1,'CONFIRMED','DINGIN','NORMAL',$2,now())",[phone,ids.super]);
  await db.query("INSERT INTO public.kdj_followup_conversation_state(phone_local,conversation_status,session_snapshot,last_inbound_at,last_activity_at) VALUES($1,'IDLE','{\"state\":\"ai_mode\"}'::jsonb,now()-interval '45 minutes',now()-interval '45 minutes')",[phone]);
  const applicant=await seedApplicant('D05f Followup Applicant',phone,'Leads Baru');
  const job=uuid();
  await db.query("INSERT INTO public.kdj_followup_jobs(id,phone_local,sequence_id,step,due_at,status,idempotency_key) VALUES($1,$2,$3,1,now()-interval '1 minute','SCHEDULED',$4)",[job,phone,sequence,'d05f-wweb-'+job]);
  return {phone,sequence,job,applicant:applicant.id};
}
async function reserveOutbound(token,kind,ref,isFu=false) {
  return scalar('SELECT public.kdj_reserve_scheduled_outbound($1::uuid,$2::text,$3::text,$4::boolean,$5::integer,60,180) value',[token,kind,ref,isFu,isFu?15:null]);
}
async function testOutbound() {
  assert.equal((await scalar('SELECT delivery_enabled FROM public.kdj_followup_wweb_gate WHERE id=1')).delivery_enabled,false);
  await db.query('UPDATE public.kdj_followup_wweb_gate SET delivery_enabled=true WHERE id=1');
  const fu=await seedFollowup('081234567892');
  await db.query('UPDATE public.kdj_system_controls SET global_safe_mode=true WHERE id=1');
  assert.equal((await scalar("SELECT public.kdj_claim_business_event_notification('safe-global',120) value")).value.claimed,false);
  assert.equal((await scalar("SELECT public.kdj_followup_wweb_claim_next('safe-global',180) value")).value.claimed,false);
  await db.query('UPDATE public.kdj_system_controls SET global_safe_mode=false,safe_mode_outbound=true WHERE id=1');
  assert.equal((await scalar("SELECT public.kdj_claim_business_event_notification('safe-outbound',120) value")).value.claimed,false);
  assert.equal((await scalar("SELECT public.kdj_followup_wweb_claim_next('safe-outbound',180) value")).value.claimed,false);
  await db.query('UPDATE public.kdj_system_controls SET safe_mode_outbound=false WHERE id=1');
  await db.query('UPDATE public.kdj_followup_wweb_gate SET circuit_breaker_tripped_at=now() WHERE id=1');
  assert.equal((await scalar("SELECT public.kdj_claim_business_event_notification('breaker',120) value")).value.claimed,false);
  assert.equal((await scalar("SELECT public.kdj_followup_wweb_claim_next('breaker',180) value")).value.claimed,false);
  await db.query('UPDATE public.kdj_followup_wweb_gate SET circuit_breaker_tripped_at=NULL,circuit_breaker_reason=NULL WHERE id=1');

  const windowState = await scalar(`
    SELECT EXTRACT(ISODOW FROM local_now)::integer AS iso_dow,
           local_now::time AS local_time,
           NOT EXISTS (SELECT 1 FROM public.kdj_holiday_calendar h WHERE h.holiday_date=local_now::date AND h.is_active IS TRUE) AS is_workday
    FROM (SELECT pg_catalog.now() AT TIME ZONE 'Asia/Jakarta' AS local_now) clock
  `);
  const localTime = String(windowState.local_time);
  const withinBusinessWindow = windowState.iso_dow >= 1 && windowState.iso_dow <= 5
    && windowState.is_workday === true
    && localTime >= '09:00:00' && localTime < '17:00:00';
  const claim=await scalar("SELECT public.kdj_followup_wweb_claim_next('d05f-worker',180) value");
  if (withinBusinessWindow) {
    assert.equal(claim.value.claimed,true,'WWeb claim should succeed within weekday WIB business window: '+JSON.stringify(claim.value));
    const w=claim.value.job;
    assert.equal((await scalar('SELECT public.kdj_followup_wweb_mark_send_started($1::uuid,$2::uuid) value',[w.job_id,w.claim_token])).value.success,true);
    const wfinish=await scalar("SELECT public.kdj_followup_wweb_complete($1::uuid,$2::uuid,'UNKNOWN',NULL,'OUTCOME_UNKNOWN','Ambiguous after SEND_STARTED') value",[w.job_id,w.claim_token]);
    assert.equal(wfinish.value.status,'UNKNOWN');
    assert.equal((await scalar('SELECT state FROM public.kdj_outbound_daily_reservations WHERE reservation_id=$1',[w.claim_token])).state,'UNKNOWN');
    assert.equal((await scalar('SELECT sequence_status FROM public.kdj_followup_profiles WHERE phone_local=$1',[fu.phone])).sequence_status,'STOPPED');
  } else {
    assert.equal(claim.value.claimed,false);
    assert.equal(claim.value.reason,'OUTSIDE_BUSINESS_WINDOW');
    console.log('SKIP: WWeb send-start/UNKNOWN success-path assertions outside weekday WIB 09:00-17:00; exact fail-closed window response asserted.');
  }
  const business=await scalar("SELECT public.kdj_claim_business_event_notification('d05f-outbox-worker',120) value");
  assert.equal(business.value.claimed,true);
  const b=business.value.job;
  assert.equal((await scalar('SELECT public.kdj_mark_send_started_business_event_notification($1::uuid,$2::uuid) value',[b.notification_id,b.claim_token])).value.success,true);
  const bfinish=await scalar("SELECT public.kdj_finish_business_event_notification($1::uuid,$2::uuid,'UNKNOWN',NULL,'SEND_TIMEOUT','Ambiguous after SEND_STARTED') value",[b.notification_id,b.claim_token]);
  assert.equal(bfinish.value.status,'UNKNOWN');
  assert.equal((await scalar('SELECT state FROM public.kdj_outbound_daily_reservations WHERE reservation_id=$1',[b.claim_token])).state,'UNKNOWN');

  await db.query('DELETE FROM public.kdj_outbound_daily_reservations');
  await db.query('UPDATE public.kdj_outbound_daily_counters SET fu_campaign_sent=0,scheduled_outbound_sent=0,fu_campaign_reserved=0,scheduled_outbound_reserved=0');
  for(let i=0;i<15;i++) assert.equal((await reserveOutbound(uuid(),'FU_CAMPAIGN','d05f-fu-'+i,true)).value.reserved,true);
  assert.equal((await reserveOutbound(uuid(),'FU_CAMPAIGN','d05f-fu-over',true)).value.reason,'FU_DAILY_LIMIT');
  for(let i=0;i<45;i++) assert.equal((await reserveOutbound(uuid(),i%2?'DOCUMENT':'REFUND','d05f-scheduled-'+i)).value.reserved,true);
  assert.equal((await reserveOutbound(uuid(),'DOCUMENT','d05f-total-over')).value.reason,'TOTAL_DAILY_OUTBOUND_LIMIT');
  const date=await scalar("SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date value");
  assert.deepEqual(await scalar('SELECT fu_campaign_reserved,scheduled_outbound_reserved,scheduled_outbound_sent FROM public.kdj_outbound_daily_counters WHERE business_date=$1::date',[date.value]),{fu_campaign_reserved:15,scheduled_outbound_reserved:60,scheduled_outbound_sent:0});
  await seedFollowup('081234567893');
  const wwebQuotaResult = (await scalar("SELECT public.kdj_followup_wweb_claim_next('quota-wweb',180) value")).value;
  assert.equal(wwebQuotaResult.reason, withinBusinessWindow ? 'TOTAL_DAILY_OUTBOUND_LIMIT' : 'OUTSIDE_BUSINESS_WINDOW');
  assert.equal((await scalar("SELECT public.kdj_claim_business_event_notification('quota-outbox',120) value")).value.reason,'TOTAL_DAILY_OUTBOUND_LIMIT');
  await db.query('UPDATE public.kdj_followup_wweb_gate SET delivery_enabled=false,circuit_breaker_tripped_at=NULL,circuit_breaker_reason=NULL WHERE id=1');
  await db.query('UPDATE public.kdj_system_controls SET global_safe_mode=false,safe_mode_outbound=false,paused_modules=ARRAY[]::text[] WHERE id=1');
  assert.equal((await scalar('SELECT delivery_enabled FROM public.kdj_followup_wweb_gate WHERE id=1')).delivery_enabled,false);
  console.log('PASS d: #15/#16 shared WIB 60/day and FU 15/day caps; both safe modes and shared breaker hold claims; UNKNOWN after SEND_STARTED is terminal and consumes quota; WWeb gate restored OFF.');
}
async function testHandoverKnowledge() {
  const lead=await seedApplicant('D05f Handover Applicant','081234567894','Leads Baru');
  const opened=await scalar("SELECT public.kdj_open_handover_session($1::uuid,'081234567894','D05f E2E handover','E2E handover context','BOT_ESCALATION',NULL,NULL) value",[lead.id]);
  const sid=opened.value.session_id;
  assert.equal(opened.value.chat_handler,'HUMAN');
  const session=await scalar('SELECT started_at,reminder_due_at,status FROM public.kdj_handover_sessions WHERE id=$1',[sid]);
  assert.equal(session.status,'OPEN');
  assert.equal(Math.round((new Date(session.reminder_due_at)-new Date(session.started_at))/1000),7200);
  const duplicate=await scalar("SELECT public.kdj_open_handover_session($1::uuid,'081234567894','duplicate','duplicate summary','BOT_ESCALATION',NULL,NULL) value",[lead.id]);
  assert.equal(duplicate.value.session_id,sid);
  assert.equal(duplicate.value.created,false);
  await db.query("UPDATE public.kdj_handover_sessions SET reminder_due_at=now()-interval '1 second' WHERE id=$1",[sid]);
  assert.equal((await scalar('SELECT count(*)::int n FROM public.kdj_trigger_due_handover_reminders(now())')).n,1);
  assert.equal((await scalar('SELECT count(*)::int n FROM public.kdj_trigger_due_handover_reminders(now())')).n,0);
  assert.equal((await scalar("SELECT public.kdj_admin_transition_chat_handler($1::uuid,'ACTIVATE_BOT',$2::uuid,'Admin Konsultan','selesai ditangani','Resume bot E2E') value",[lead.id,ids.consultant])).value.chat_handler,'BOT');
  assert.equal((await scalar("SELECT public.kdj_admin_transition_chat_handler($1::uuid,'TAKE_OVER',$2::uuid,'Super Admin','Admin mengambil alih',NULL) value",[lead.id,ids.super])).value.chat_handler,'HUMAN');
  assert.equal((await scalar("SELECT public.kdj_admin_transition_chat_handler($1::uuid,'PAUSE_BOT',$2::uuid,'Admin Konsultan','Bot dijeda sementara',NULL) value",[lead.id,ids.consultant])).value.chat_handler,'PAUSED');
  assert.equal((await scalar("SELECT public.kdj_admin_transition_chat_handler($1::uuid,'ACTIVATE_BOT',$2::uuid,'Super Admin','Pemeriksaan selesai','Resume dari pause') value",[lead.id,ids.super])).value.chat_handler,'BOT');

  const created=await scalar("SELECT public.kdj_save_monthly_knowledge('CREATE',NULL,jsonb_build_object('title','D05f published permanent','content','Permanent E2E','knowledge_tier','PERMANENT','starts_on',NULL,'ends_on',NULL,'target_departure_month',NULL,'discount_amount_idr',NULL),$1::uuid) value",[ids.super]);
  const kid=created.value.knowledge.id;
  await db.query('SELECT public.kdj_transition_knowledge_status($1::uuid,$2::text,$3::uuid)',[kid,'REVIEW',ids.super]);
  await db.query('SELECT public.kdj_transition_knowledge_status($1::uuid,$2::text,$3::uuid)',[kid,'PUBLISHED',ids.super]);
  const draft=await scalar("SELECT public.kdj_save_monthly_knowledge('CREATE',NULL,jsonb_build_object('title','D05f hidden draft','content','Private draft','knowledge_tier','PERMANENT','starts_on',NULL,'ends_on',NULL,'target_departure_month',NULL,'discount_amount_idr',NULL),$1::uuid) value",[ids.super]);
  const context=await scalar('SELECT public.kdj_get_bot_knowledge_context() value');
  assert.ok(context.value.permanent.some(item=>item.title==='D05f published permanent'));
  assert.ok(!context.value.permanent.some(item=>item.title==='D05f hidden draft'));
  assert.ok([...context.value.permanent,...context.value.temporary].every(item=>item.status==='PUBLISHED'));
  const before=await scalar('SELECT (SELECT count(*)::int FROM public.kdj_departure_packages) packages,(SELECT count(*)::int FROM public.referral_codes) promos');
  const master=await scalar('SELECT public.kdj_get_bot_master_data_context() value');
  const after=await scalar('SELECT (SELECT count(*)::int FROM public.kdj_departure_packages) packages,(SELECT count(*)::int FROM public.referral_codes) promos');
  assert.deepEqual(after,before);
  assert.equal(master.value.registration_fee.amount_idr,2000000);
  assert.ok(master.value.packages.some(pkg=>pkg.name==='D05f Refund Package'));
  const txt=JSON.stringify(master.value);
  for(const key of ['quota_limit','quota_used','admin_note','D05f hidden draft']) assert.ok(!txt.includes(key));
  assert.equal(draft.value.knowledge.status,'DRAFT');
  console.log('PASS e: BOT/HUMAN/PAUSED handover, +2h reminder exactly once, PUBLISHED-only knowledge and read-only non-sensitive master-data context.');
}
async function testCatalog() {
  const names=[
    ['private','kdj_normalize_supported_phone'],['private','kdj_supported_phone_aliases'],
    ['public','kdj_admin_publish_student_progress_document'],['public','kdj_admin_unpublish_student_progress_document'],
    ['public','kdj_admin_create_refund_request'],['public','kdj_admin_decide_refund_request'],
    ['public','kdj_admin_complete_refund_transfer'],['public','kdj_followup_wweb_claim_next'],
    ['public','kdj_claim_business_event_notification'],['public','kdj_reserve_scheduled_outbound'],
    ['public','kdj_finalize_scheduled_outbound'],['public','kdj_get_bot_knowledge_context'],
    ['public','kdj_get_bot_master_data_context'],['public','kdj_open_handover_session'],
    ['public','kdj_trigger_due_handover_reminders']
  ];
  for(const [schema,name] of names) {
    const v=await scalar('SELECT count(*)::int n FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname=$1 AND p.proname=$2',[schema,name]);
    assert.equal(v.n,1,'Overload ambiguity: '+schema+'.'+name);
  }
  const mismatch=await scalar("SELECT (SELECT count(*)::int FROM public.kdj_business_event_notification_outbox o JOIN public.kdj_student_progress_document_events e ON e.id=o.source_event_id WHERE o.event_domain='DEPARTURE_DOCUMENT' AND o.event_type IS DISTINCT FROM CASE e.event_type WHEN 'PUBLISH' THEN 'DOCUMENT_PUBLISHED' WHEN 'UNPUBLISH' THEN 'DOCUMENT_UNPUBLISHED' ELSE NULL END)+(SELECT count(*)::int FROM public.kdj_business_event_notification_outbox o JOIN public.kdj_departure_payment_events e ON e.id=o.source_event_id WHERE o.event_domain='REFUND' AND o.event_type IS DISTINCT FROM e.event_type) n");
  assert.equal(mismatch.n,0);
  assert.equal((await scalar('SELECT delivery_enabled FROM public.kdj_followup_wweb_gate WHERE id=1')).delivery_enabled,false);
  console.log('PASS f: target RPC overload scan clean, source/outbox event_type aligned, outbound default OFF.');
}
try {
  await replaySchema();
  await seedAdmins();
  await testPhoneHelpers();
  await testDocumentOutbox();
  await testRefundOutbox();
  await testOutbound();
  await testHandoverKnowledge();
  await testCatalog();
  console.log('PASS: D-05f raw full-chain migration replay + integrated E2E assertions a-f.');
} catch(error) {
  console.error('[FAIL] '+(error?.message||String(error)));
  if(error?.stack) console.error(error.stack);
  process.exitCode=1;
} finally {
  try {
    await db.query('UPDATE public.kdj_followup_wweb_gate SET delivery_enabled=false,circuit_breaker_tripped_at=NULL,circuit_breaker_reason=NULL WHERE id=1');
    await db.query('UPDATE public.kdj_system_controls SET global_safe_mode=false,safe_mode_outbound=false,paused_modules=ARRAY[]::text[] WHERE id=1');
  } catch {}
  await db.close();
}
