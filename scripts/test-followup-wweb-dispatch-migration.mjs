import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261228153000_kdj_followup_whatsapp_web_dispatch_v1.sql'), 'utf8');
const db = new PGlite();
const admin = {
  super: '90000000-0000-4000-8000-000000000001',
  verifier: '90000000-0000-4000-8000-000000000002',
  consultant: '90000000-0000-4000-8000-000000000003',
  finance: '90000000-0000-4000-8000-000000000004',
  viewer: '90000000-0000-4000-8000-000000000005'
};
const scalar = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const uuid = () => crypto.randomUUID();
const phone = (n) => '08' + String(n).padStart(10, '0');

async function profile(number, version, sequenceId = uuid()) {
  const p = phone(number);
  await db.query(`
    INSERT INTO public.kdj_followup_profiles(phone_local,consent_granted,consent_text_version,consented_at,last_inbound_at,sequence_id,sequence_status)
    VALUES($1,true,$2,now()-interval '1 day',now()-interval '45 minutes',$3,'ACTIVE')
    ON CONFLICT(phone_local) DO UPDATE SET consent_granted=true,consent_text_version=EXCLUDED.consent_text_version,
      consented_at=EXCLUDED.consented_at,last_inbound_at=EXCLUDED.last_inbound_at,sequence_id=EXCLUDED.sequence_id,
      sequence_status='ACTIVE',opted_out_at=NULL,admin_stopped_at=NULL
  `, [p, version, sequenceId]);
  await db.query(`
    INSERT INTO public.kdj_lead_qualifications(phone_local,qualification_status,confirmed_category,confirmed_operational_status)
    VALUES($1,'CONFIRMED','DINGIN','NORMAL')
    ON CONFLICT(phone_local) DO UPDATE SET qualification_status='CONFIRMED',confirmed_category='DINGIN',confirmed_operational_status='NORMAL'
  `, [p]);
  await db.query(`
    INSERT INTO public.kdj_followup_conversation_state(phone_local,conversation_status,session_snapshot,last_inbound_at,last_activity_at)
    VALUES($1,'IDLE','{"state":"ai_mode"}'::jsonb,now()-interval '45 minutes',now()-interval '45 minutes')
    ON CONFLICT(phone_local) DO UPDATE SET conversation_status='IDLE',session_snapshot='{"state":"ai_mode"}'::jsonb,
      last_inbound_at=now()-interval '45 minutes',last_activity_at=now()-interval '45 minutes'
  `, [p]);
  await db.query(`
    INSERT INTO public.pendaftar(no_wa,chat_handler,status_pendaftaran) VALUES($1,'BOT','Leads Baru')
    ON CONFLICT(no_wa) DO UPDATE SET chat_handler='BOT',status_pendaftaran='Leads Baru',nama_lengkap=NULL,
      pilihan_kampus=NULL,pilihan_jurusan=NULL,no_paspor=NULL,tempat_lahir=NULL,tanggal_lahir=NULL,
      alamat_lengkap=NULL,asal_sekolah=NULL,tahun_lulus=NULL
  `, [p]);
  return { phone: p, sequenceId };
}

async function job(p, sequenceId, step, status='SCHEDULED', lane=null, sendStartedAt=null, token=uuid()) {
  const q = await db.query(`
    INSERT INTO public.kdj_followup_jobs(
      phone_local,sequence_id,step,due_at,status,idempotency_key,dispatch_lane,claim_token,
      claimed_by,claimed_at,lease_expires_at,send_started_at,attempt_count
    ) VALUES($1,$2,$3,now()-interval '1 minute',$4,$5,$6,$7,'fixture',now(),
      now()+interval '3 minutes',$8,1) RETURNING id
  `, [p,sequenceId,step,status,'d05d:' + sequenceId + ':' + step + ':' + uuid(),lane,token,sendStartedAt]);
  return { id:q.rows[0].id, token };
}
async function reserve(token, kind='FU_CAMPAIGN', ref='fixture:' + token, fu=kind==='FU_CAMPAIGN') {
  return scalar('SELECT public.kdj_reserve_scheduled_outbound($1,$2,$3,$4,$5,$6,$7) AS value',
    [token,kind,ref,fu,fu?15:null,60,180]);
}

try {
  await db.exec(`
    DO $roles$ BEGIN
      IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='postgres') THEN CREATE ROLE postgres SUPERUSER; END IF;
    END; $roles$;
    CREATE SCHEMA private;
    CREATE TABLE public.admins(id uuid PRIMARY KEY,role text NOT NULL,is_active boolean NOT NULL DEFAULT true,disabled_at timestamptz);
    INSERT INTO public.admins(id,role) VALUES
      ('90000000-0000-4000-8000-000000000001','Super Admin'),
      ('90000000-0000-4000-8000-000000000002','Admin Verifikator'),
      ('90000000-0000-4000-8000-000000000003','Admin Konsultan'),
      ('90000000-0000-4000-8000-000000000004','Admin Keuangan'),
      ('90000000-0000-4000-8000-000000000005','Admin Viewer');

    CREATE TABLE public.kdj_system_controls(id smallint PRIMARY KEY DEFAULT 1,global_safe_mode boolean NOT NULL DEFAULT false,
      safe_mode_outbound boolean NOT NULL DEFAULT false,paused_modules text[] NOT NULL DEFAULT ARRAY[]::text[]);
    INSERT INTO public.kdj_system_controls(id) VALUES(1);
    CREATE TABLE public.kdj_system_heartbeats(component text,instance_id text,status text,details jsonb,observed_at timestamptz DEFAULT now());
    CREATE TABLE public.kdj_followup_delivery_gate(id smallint PRIMARY KEY DEFAULT 1,delivery_enabled boolean NOT NULL DEFAULT false,
      compliance_status text NOT NULL DEFAULT 'BLOCKED',approved_channel text,approved_by uuid,approved_at timestamptz,
      review_reference text,approved_phone_number_id text,approved_templates jsonb,approved_template_language text,updated_at timestamptz DEFAULT now());
    INSERT INTO public.kdj_followup_delivery_gate(id) VALUES(1);

    CREATE TABLE public.kdj_followup_profiles(profile_id uuid DEFAULT gen_random_uuid() UNIQUE,phone_local text PRIMARY KEY,
      consent_granted boolean NOT NULL DEFAULT false,consent_text_version text,consented_at timestamptz,consent_source text,
      consent_evidence jsonb DEFAULT '{}'::jsonb,opted_out_at timestamptz,last_inbound_at timestamptz,last_inbound_message_id text,
      sequence_id uuid,sequence_status text NOT NULL DEFAULT 'AWAITING_CONSENT',stop_reason text,admin_stopped_at timestamptz,
      admin_stopped_by uuid,admin_stop_reason text,updated_at timestamptz DEFAULT now(),
      consent_prompt_claim_token uuid,consent_prompt_version text,consent_prompted_at timestamptz,
      consent_prompt_message_id text,consent_prompt_sequence_id uuid,consent_prompt_lease_expires_at timestamptz,
      consent_prompt_send_started_at timestamptz,consent_prompt_outcome text,consent_prompt_claimed_at timestamptz,
      consent_prompt_attempt_count integer DEFAULT 0,consent_prompt_failure_code text);
    CREATE TABLE public.kdj_lead_qualifications(phone_local text PRIMARY KEY,qualification_status text,confirmed_category text,confirmed_operational_status text);
    CREATE TABLE public.kdj_followup_conversation_state(phone_local text PRIMARY KEY,conversation_status text,session_snapshot jsonb,
      last_inbound_at timestamptz,last_activity_at timestamptz,updated_at timestamptz DEFAULT now());
    CREATE TABLE public.pendaftar(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),no_wa text UNIQUE NOT NULL,
      chat_handler text NOT NULL DEFAULT 'BOT',status_pendaftaran text DEFAULT 'Leads Baru',nama_lengkap text,pilihan_kampus text,
      pilihan_jurusan text,no_paspor text,tempat_lahir text,tanggal_lahir date,alamat_lengkap text,asal_sekolah text,
      tahun_lulus integer,created_at timestamptz DEFAULT now());
    CREATE TABLE public.dokumen_pendaftar(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),pendaftar_id uuid NOT NULL);
    CREATE TABLE public.jadwal_konsultasi(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),no_wa text NOT NULL,status text NOT NULL,jadwal_pilihan timestamptz NOT NULL);
    CREATE TABLE public.kdj_followup_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),phone_local text NOT NULL,sequence_id uuid NOT NULL,
      step smallint NOT NULL,due_at timestamptz NOT NULL,status text NOT NULL,held_reason text,idempotency_key text NOT NULL UNIQUE,
      attempt_count integer NOT NULL DEFAULT 0,last_error text,stop_reason text,created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),lease_expires_at timestamptz,claim_token uuid,claimed_by text,claimed_at timestamptz,
      send_started_at timestamptz,sent_at timestamptz,provider_message_id text UNIQUE,template_name text,template_language text,
      UNIQUE(sequence_id,step));
    CREATE TABLE public.kdj_followup_consent_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),phone_local text,action text,
      source text,text_version text,consent_text text,evidence jsonb DEFAULT '{}'::jsonb,created_at timestamptz DEFAULT now());
    CREATE TABLE public.kdj_conversation_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),pendaftar_id uuid,phone_local text,
      direction text,actor_type text,message_type text,body text,delivery_status text,provider_message_id text UNIQUE,created_at timestamptz);
    CREATE FUNCTION private.kdj_supported_phone_aliases(p_phone text) RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
      SELECT ARRAY[p_phone,CASE WHEN left(p_phone,2)='08' THEN '62'||substr(p_phone,2) ELSE p_phone END]::text[]
    $$;

    CREATE FUNCTION public.kdj_claim_followup_cloud_jobs(p_worker_id text,p_limit integer,p_lease_seconds integer,p_daily_limit integer)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    DECLARE v_job record;
    BEGIN
      FOR v_job IN SELECT j.id FROM public.kdj_followup_jobs j
        WHERE j.status = 'SCHEDULED'
          AND j.due_at <= pg_catalog.now()
          AND EXISTS (SELECT 1 FROM public.kdj_followup_profiles p
            WHERE p.phone_local=j.phone_local AND p.consent_text_version = 'KDJ-WA-FU-2.0')
      LOOP
        UPDATE public.kdj_followup_jobs SET status = 'PROCESSING',
            claim_token = pg_catalog.gen_random_uuid(),claimed_by=p_worker_id,claimed_at=pg_catalog.now() WHERE id=v_job.id;
        UPDATE public.kdj_followup_jobs SET status = 'SCHEDULED',
        claim_token = NULL, claimed_by = NULL, claimed_at = NULL, updated_at=pg_catalog.now() WHERE id=v_job.id;
      END LOOP;
      RETURN '{"success":true}'::jsonb;
    END; $$;
    CREATE FUNCTION public.kdj_mark_followup_cloud_send_started(p_job_id uuid,p_claim_token uuid,p_template_name text,p_phone_number_id text,p_template_language text)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
      RETURN (SELECT jsonb_build_object('consent',p.consent_text_version) FROM public.kdj_followup_profiles p
        WHERE p.phone_local IS NOT NULL AND p.consent_text_version = 'KDJ-WA-FU-2.0');
    END; $$;
    CREATE FUNCTION public.kdj_finish_followup_consent_prompt_v3(p_phone_local text,p_claim_token uuid,p_outcome text,p_message_id text,p_reason text)
    RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    DECLARE v_rows integer;
    BEGIN
      UPDATE public.kdj_followup_profiles SET updated_at=now() WHERE phone_local=p_phone_local;
      GET DIAGNOSTICS v_rows=ROW_COUNT;
      RETURN jsonb_build_object('success',true,'updated',v_rows=1);
    END; $$;
  `);

  await db.exec(migration);
  console.log('PASS: migration applies to D-05a-compatible fixture.');
  const gate=await scalar('SELECT delivery_enabled,daily_fu_limit,daily_total_outbound_limit,min_delay_seconds,max_delay_seconds,circuit_breaker_threshold FROM public.kdj_followup_wweb_gate WHERE id=1');
  assert.deepEqual(gate,{delivery_enabled:false,daily_fu_limit:15,daily_total_outbound_limit:60,min_delay_seconds:15,max_delay_seconds:60,circuit_breaker_threshold:3});
  assert.equal((await scalar('SELECT count(*)::int AS n FROM public.kdj_holiday_calendar')).n,0);
  await assert.rejects(db.query('UPDATE public.kdj_followup_wweb_gate SET daily_fu_limit=31 WHERE id=1'));
  await assert.rejects(db.query('UPDATE public.kdj_followup_wweb_gate SET daily_total_outbound_limit=61 WHERE id=1'));
  const off=await scalar("SELECT public.kdj_followup_wweb_claim_next('fixture-worker',180) AS value");
  assert.equal(off.value.claimed,false);
  assert.equal(off.value.reason,'WWEB_GATE_OFF_OR_CIRCUIT_BREAKER');
  console.log('PASS: WWeb default OFF, caps, delay defaults, empty holiday seed.');

  const v2=await profile(1001,'KDJ-WA-FU-2.0');
  const v3=await profile(1002,'KDJ-WA-FU-3.0');
  assert.equal((await scalar('SELECT public.kdj_is_followup_wweb_eligible($1::text,$2::uuid,1::smallint) AS value',[v2.phone,v2.sequenceId])).value,true);
  assert.equal((await scalar('SELECT public.kdj_is_followup_wweb_eligible($1::text,$2::uuid,1::smallint) AS value',[v3.phone,v3.sequenceId])).value,true);
  const cloudDef=await scalar("SELECT pg_get_functiondef('public.kdj_claim_followup_cloud_jobs(text,integer,integer,integer)'::regprocedure) AS value");
  assert.match(cloudDef.value,/dispatch_lane = 'CLOUD'/);
  assert.ok(cloudDef.value.includes("dispatch_lane IS NULL OR j.dispatch_lane = 'CLOUD'"));
  const cloudSendDef=await scalar("SELECT pg_get_functiondef('public.kdj_mark_followup_cloud_send_started(uuid,uuid,text,text,text)'::regprocedure) AS value");
  assert.ok(cloudSendDef.value.includes('KDJ-WA-FU-2.0'));
  assert.ok(cloudSendDef.value.includes('KDJ-WA-FU-3.0'));
  console.log('PASS: consent v2/v3 compatibility and Cloud claim lane exclusivity guard.');

  await db.query("INSERT INTO public.kdj_holiday_calendar(holiday_date,label) VALUES('2026-12-28','Fixture holiday')");
  const window=await scalar("SELECT public.kdj_next_business_window_wib('2026-12-25 17:30:00+07'::timestamptz) AS value");
  assert.equal(new Date(window.value).toISOString(),'2026-12-29T02:00:00.000Z');
  console.log('PASS: WIB business-window helper skips weekend and an active holiday.');

  const todayValue=(await scalar("SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date AS value")).value;
  const today=todayValue instanceof Date ? todayValue.toISOString().slice(0,10) : String(todayValue);
  for(let i=0;i<15;i++) assert.equal((await reserve(uuid(),'FU_CAMPAIGN','fu:'+i,true)).value.reserved,true);
  const fuOver=await reserve(uuid(),'FU_CAMPAIGN','fu:over',true);
  assert.equal(fuOver.value.reason,'FU_DAILY_LIMIT');
  for(let i=0;i<45;i++) assert.equal((await reserve(uuid(),'STATUS','status:'+i,false)).value.reserved,true);
  const totalOver=await reserve(uuid(),'DOCUMENT','doc:over',false);
  assert.equal(totalOver.value.reason,'TOTAL_DAILY_OUTBOUND_LIMIT');
  const counts=await scalar('SELECT fu_campaign_reserved,scheduled_outbound_reserved FROM public.kdj_outbound_daily_counters WHERE business_date=$1::date',[today]);
  assert.deepEqual(counts,{fu_campaign_reserved:15,scheduled_outbound_reserved:60});
  await db.query("INSERT INTO public.kdj_outbound_daily_counters(business_date) VALUES($1::date-1)",[today]);
  assert.equal((await scalar('SELECT count(*)::int AS n FROM public.kdj_outbound_daily_counters')).n,2);
  console.log('PASS: durable WIB counters enforce FU 15 and total 60; counters are keyed by business date.');

  await db.query('DELETE FROM public.kdj_outbound_daily_reservations');
  await db.query('UPDATE public.kdj_outbound_daily_counters SET fu_campaign_sent=0,scheduled_outbound_sent=0,fu_campaign_reserved=0,scheduled_outbound_reserved=0');

  const s=await profile(2001,'KDJ-WA-FU-3.0');
  const h1=await job(s.phone,s.sequenceId,1,'PROCESSING','WWEB',new Date().toISOString());
  const h3=await job(s.phone,s.sequenceId,2,'HELD_COMPLIANCE');
  await reserve(h1.token);
  const done1=await scalar("SELECT public.kdj_followup_wweb_complete($1,$2,'SENT','provider-h1',NULL,NULL) AS value",[h1.id,h1.token]);
  assert.equal(done1.value.status,'SENT');
  const sent1=await scalar('SELECT sent_at FROM public.kdj_followup_jobs WHERE id=$1',[h1.id]);
  const expect3=await scalar("SELECT public.kdj_next_business_window_wib($1::timestamptz+interval '2 days') AS value",[sent1.sent_at]);
  const row3=await scalar('SELECT due_at,status FROM public.kdj_followup_jobs WHERE id=$1',[h3.id]);
  assert.equal(new Date(row3.due_at).toISOString(),new Date(expect3.value).toISOString());
  assert.equal(row3.status,'SCHEDULED');

  const token3=uuid();
  await db.query("UPDATE public.kdj_followup_jobs SET status='PROCESSING',dispatch_lane='WWEB',claim_token=$1,send_started_at=now(),lease_expires_at=now()+interval '3 minutes',attempt_count=1 WHERE id=$2",[token3,h3.id]);
  await reserve(token3);
  const h7=await job(s.phone,s.sequenceId,3,'HELD_COMPLIANCE');
  await scalar("SELECT public.kdj_followup_wweb_complete($1,$2,'SENT','provider-h3',NULL,NULL) AS value",[h3.id,token3]);
  const sent3=await scalar('SELECT sent_at FROM public.kdj_followup_jobs WHERE id=$1',[h3.id]);
  const expect7=await scalar("SELECT public.kdj_next_business_window_wib($1::timestamptz+interval '4 days') AS value",[sent3.sent_at]);
  const row7=await scalar('SELECT due_at,status FROM public.kdj_followup_jobs WHERE id=$1',[h7.id]);
  assert.equal(new Date(row7.due_at).toISOString(),new Date(expect7.value).toISOString());
  assert.equal(row7.status,'SCHEDULED');
  console.log('PASS: H+3 = actual H+1 sent_at +2d; H+7 = actual H+3 sent_at +4d.');

  await db.query('UPDATE public.kdj_followup_wweb_gate SET delivery_enabled=true,circuit_breaker_tripped_at=NULL,circuit_breaker_reason=NULL,consecutive_failures=0 WHERE id=1');
  for(let i=0;i<3;i++){
    const p=await profile(3001+i,'KDJ-WA-FU-3.0');
    const j=await job(p.phone,p.sequenceId,1,'PROCESSING','WWEB');
    await reserve(j.token);
    const failed=await scalar("SELECT public.kdj_followup_wweb_complete($1,$2,'FAILED',NULL,'PRE_SEND_FAILURE','Fixture failure') AS value",[j.id,j.token]);
    assert.equal(failed.value.status,'FAILED');
  }
  const breaker=await scalar('SELECT delivery_enabled,circuit_breaker_tripped_at,consecutive_failures FROM public.kdj_followup_wweb_gate WHERE id=1');
  assert.equal(breaker.delivery_enabled,false);
  assert.ok(breaker.circuit_breaker_tripped_at);
  assert.equal(breaker.consecutive_failures,3);
  console.log('PASS: 3 consecutive failures trip the WWeb circuit breaker.');

  await db.query('UPDATE public.kdj_followup_wweb_gate SET delivery_enabled=true,circuit_breaker_tripped_at=NULL,circuit_breaker_reason=NULL,consecutive_failures=0 WHERE id=1');
  const manualProfile=await profile(4001,'KDJ-WA-FU-3.0');
  const manualJob=await job(manualProfile.phone,manualProfile.sequenceId,1);
  const manual=await scalar('SELECT public.kdj_admin_followup_manual_send($1,$2) AS value',[manualJob.id,admin.super]);
  assert.equal(manual.value.success,true);
  assert.equal(manual.value.job.dispatch_lane,'MANUAL');
  for(const actor of [admin.verifier,admin.consultant,admin.finance,admin.viewer]){
    await assert.rejects(db.query('SELECT public.kdj_admin_followup_manual_send($1,$2)',[manualJob.id,actor]));
  }
  console.log('PASS: manual send lane reservation and Super Admin-only authorization.');

  const unknownProfile=await profile(5001,'KDJ-WA-FU-3.0');
  const tokenUnknown=uuid();
  const unknownJob=await job(unknownProfile.phone,unknownProfile.sequenceId,1,'PROCESSING','WWEB',new Date().toISOString(),tokenUnknown);
  await reserve(tokenUnknown);
  const next=await job(unknownProfile.phone,unknownProfile.sequenceId,2,'SCHEDULED');
  const unknown=await scalar("SELECT public.kdj_followup_wweb_complete($1,$2,'UNKNOWN',NULL,'OUTCOME_UNKNOWN','Ambiguous provider response') AS value",[unknownJob.id,tokenUnknown]);
  assert.equal(unknown.value.status,'UNKNOWN');
  assert.equal((await scalar('SELECT sequence_status FROM public.kdj_followup_profiles WHERE phone_local=$1',[unknownProfile.phone])).sequence_status,'STOPPED');
  assert.equal((await scalar("SELECT status FROM public.kdj_followup_jobs WHERE id=$1",[next.id])).status,'CANCELLED');
  assert.equal((await scalar('SELECT state FROM public.kdj_outbound_daily_reservations WHERE reservation_id=$1',[tokenUnknown])).state,'UNKNOWN');
  console.log('PASS: post-SEND_STARTED UNKNOWN consumes quota and terminates the sequence.');

  const reconProfile=await profile(6001,'KDJ-WA-FU-3.0');
  const reconToken=uuid();
  const reconJob=await job(reconProfile.phone,reconProfile.sequenceId,1,'UNKNOWN','WWEB',new Date().toISOString(),reconToken);
  await reserve(reconToken);
  const reconNext=await job(reconProfile.phone,reconProfile.sequenceId,2,'CANCELLED');
  const reconciled=await scalar("SELECT public.kdj_admin_reconcile_followup_job($1,$2,'MARK_SENT','Admin verified delivery','provider-reconciled') AS value",[reconJob.id,admin.super]);
  assert.equal(reconciled.value.success,true);
  const sent=await scalar('SELECT sent_at,status FROM public.kdj_followup_jobs WHERE id=$1',[reconJob.id]);
  const nextDue=await scalar('SELECT due_at,status FROM public.kdj_followup_jobs WHERE id=$1',[reconNext.id]);
  const expected=await scalar("SELECT public.kdj_next_business_window_wib($1::timestamptz+interval '2 days') AS value",[sent.sent_at]);
  assert.equal(sent.status,'SENT');
  assert.equal(nextDue.status,'SCHEDULED');
  assert.equal(new Date(nextDue.due_at).toISOString(),new Date(expected.value).toISOString());
  for(const actor of [admin.verifier,admin.consultant,admin.finance,admin.viewer]){
    await assert.rejects(db.query("SELECT public.kdj_admin_reconcile_followup_job($1,$2,'CANCEL_SEQUENCE','Not permitted',NULL)",[reconJob.id,actor]));
  }
  console.log('PASS: MARK_SENT reconciliation reanchors the next step and is Super Admin-only.');

  const security=await scalar(`
    SELECT
      (SELECT relrowsecurity FROM pg_class WHERE oid='public.kdj_holiday_calendar'::regclass) AS holiday_rls,
      (SELECT relrowsecurity FROM pg_class WHERE oid='public.kdj_followup_wweb_gate'::regclass) AS gate_rls,
      has_table_privilege('anon','public.kdj_holiday_calendar','SELECT') AS anon_read,
      has_table_privilege('authenticated','public.kdj_followup_wweb_gate','SELECT') AS auth_read,
      has_table_privilege('service_role','public.kdj_outbound_daily_counters','SELECT') AS service_read,
      has_function_privilege('anon','public.kdj_followup_wweb_claim_next(text,integer)','EXECUTE') AS anon_exec,
      has_function_privilege('authenticated','public.kdj_admin_followup_manual_send(uuid,uuid)','EXECUTE') AS auth_exec,
      has_function_privilege('service_role','public.kdj_followup_wweb_claim_next(text,integer)','EXECUTE') AS service_exec,
      (SELECT prosecdef FROM pg_proc WHERE oid='public.kdj_followup_wweb_claim_next(text,integer)'::regprocedure) AS definer,
      (SELECT proconfig FROM pg_proc WHERE oid='public.kdj_followup_wweb_claim_next(text,integer)'::regprocedure) AS config,
      (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid='public.kdj_followup_wweb_claim_next(text,integer)'::regprocedure) AS owner
  `);
  assert.equal(security.holiday_rls,true);
  assert.equal(security.gate_rls,true);
  assert.equal(security.anon_read,false);
  assert.equal(security.auth_read,false);
  assert.equal(security.service_read,true);
  assert.equal(security.anon_exec,false);
  assert.equal(security.auth_exec,false);
  assert.equal(security.service_exec,true);
  assert.equal(security.definer,true);
  assert.ok(Array.isArray(security.config) && security.config.some(v => String(v).includes('search_path=""')));
  assert.equal(security.owner,'postgres');
  console.log('PASS: RLS/ACL denial for anon/authenticated and SECURITY DEFINER owner/search_path.');

  console.log('PASS: D-05d WhatsApp Web dispatcher PGlite migration contract.');
} finally {
  await db.close();
}
