import assert from 'node:assert/strict';
import {
  assertReject,
  createD06Database,
  ids,
  scalar,
  seedAdmins,
  seedOtpOnly,
  sha256,
  uuid
} from './d06-migration-test-helpers.mjs';

const { db, baselineCount, targetCount } = await createD06Database();
try {
  await seedAdmins(db);

  const eligible = {
    super: await seedOtpOnly(db, '081234561001', 'super-restore'),
    verifier: await seedOtpOnly(db, '081234561002', 'verifier-denial'),
    consultant: await seedOtpOnly(db, '081234561003', 'consultant-denial'),
    finance: await seedOtpOnly(db, '081234561004', 'finance-denial'),
    viewer: await seedOtpOnly(db, '081234561005', 'viewer-denial'),
    otp: await seedOtpOnly(db, '081234561006', 'otp-auto-unarchive'),
    inbound: await seedOtpOnly(db, '081234561007', 'wa-auto-unarchive'),
    remain: await seedOtpOnly(db, '081234561008', 'remain-archived')
  };

  const addBlocked = async (phone, label) => seedOtpOnly(db, phone, label);

  const form = await addBlocked('081234561101', 'form-started');
  await db.query('SELECT public.kdj_record_pendaftar_form_started($1::uuid)', [form.id]);

  const biodata = await addBlocked('081234561102', 'biodata-filled');
  await db.query(
    "UPDATE public.pendaftar SET nama_leads='Ada nama',nama_lengkap='Nama Lengkap',email='ada@example.test' WHERE id=$1",
    [biodata.id]
  );

  const doc = await addBlocked('081234561103', 'document-upload');
  await db.query(
    `INSERT INTO public.dokumen_pendaftar(pendaftar_id,jenis_dokumen,file_path)
     VALUES($1,'Ijazah','d06/fullchain/ijazah.pdf')`,
    [doc.id]
  );

  const booking = await addBlocked('081234561104', 'consultation-and-booking');
  const bookingRow = await scalar(db,
    `INSERT INTO public.jadwal_konsultasi(nama_leads,no_wa,jadwal_pilihan)
     VALUES('D06 Full-chain',$1,(((pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date + 1) + time '11:00') AT TIME ZONE 'Asia/Jakarta') RETURNING id`,
    [booking.phone]
  );
  await db.query(
    `INSERT INTO public.booking_notification_outbox(
       booking_id,event_type,recipient_phone,jadwal_pilihan,metode,idempotency_key
     ) VALUES($1,'BOOKING_CREATED',$2,(((pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date + 1) + time '11:00') AT TIME ZONE 'Asia/Jakarta','Zoom',$3)`,
    [bookingRow.id, booking.phone, 'd06-full-booking-' + uuid()]
  );

  const payment = await addBlocked('081234561105', 'registration-payment-and-proof');
  const paymentRow = await scalar(db,
    `INSERT INTO public.kdj_registration_payments(
       pendaftar_id,invoice_ref,amount_idr,initial_submission_at,deadline_at
     ) VALUES($1,$2,2000000,pg_catalog.now(),pg_catalog.now()+interval '24 hours')
     RETURNING id`,
    [payment.id, 'D06-FULL-REG-' + payment.id]
  );
  await db.query(
    `INSERT INTO public.kdj_registration_payment_proofs(
       payment_id,attempt_no,object_path,original_filename,mime_type,size_bytes
     ) VALUES($1,1,'d06/fullchain/payment.pdf','payment.pdf','application/pdf',1024)`,
    [paymentRow.id]
  );

  const pkgId = 'D06-FULLCHAIN-PACKAGE';
  await db.query(
    `INSERT INTO public.kdj_departure_packages(id,name,base_price_idr,description)
     VALUES($1,'D06 Full-chain Package',1000000,'PGlite fixture only')`,
    [pkgId]
  );

  const orderApplicant = await addBlocked('081234561106', 'departure-order-payment-refund');
  const reportDay = await scalar(db,
    "SELECT ((pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date - 1)::date AS day");
  const orderRow = await scalar(db,
    `INSERT INTO public.kdj_departure_orders(
       pendaftar_id,package_id,package_name,total_amount_idr,remaining_amount_idr,
       created_at,updated_at
     ) VALUES($1,$2,'D06 Full-chain Package',1000000,1000000,
       ($3::date::timestamp AT TIME ZONE 'Asia/Jakarta')+interval '2 hours',
       ($3::date::timestamp AT TIME ZONE 'Asia/Jakarta')+interval '2 hours')
     RETURNING id`,
    [orderApplicant.id, pkgId, reportDay.day]
  );
  await db.query(
    `INSERT INTO public.kdj_departure_payment_events(
       order_id,pendaftar_id,event_type,actor_type,amount_idr,created_at
     ) VALUES($1,$2,'PACKAGE_SELECTED','STUDENT',1000000,
       ($3::date::timestamp AT TIME ZONE 'Asia/Jakarta')+interval '2 hours')`,
    [orderRow.id, orderApplicant.id, reportDay.day]
  );
  await scalar(db,
    `INSERT INTO public.refund_requests(
       order_id,pendaftar_id,refund_type,exception_category,
       source_package_id,source_package_name,source_package_base_amount_idr,
       source_order_total_amount_idr,gross_amount_idr,net_amount_idr,
       request_reason,requested_by_admin_id,idempotency_key,created_at
     ) VALUES(
       $1,$2,'FULL_PACKAGE','APPROVED_EXCEPTION',
       $3,'D06 Full-chain Package',1000000,1000000,1000000,1000000,
       'PGlite D06 test refund',$4,$5,
       ($6::date::timestamp AT TIME ZONE 'Asia/Jakarta')+interval '2 hours'
     ) RETURNING id`,
    [orderRow.id, orderApplicant.id, pkgId, ids.super, 'd06-full-refund-' + uuid(), reportDay.day]
  );

  const outboxApplicant = await addBlocked('081234561107', 'business-event-outbox-unknown');
  await db.query(
    `INSERT INTO public.kdj_business_event_notification_outbox(
       event_domain,event_type,source_event_id,idempotency_key,pendaftar_id,
       recipient_phone,message_text,status,created_at,updated_at
     ) VALUES(
       'REFUND','REFUND_REQUESTED',$1,$2,$3,$4,'D06 test event','UNKNOWN',
       ($5::date::timestamp AT TIME ZONE 'Asia/Jakarta')+interval '3 hours',
       ($5::date::timestamp AT TIME ZONE 'Asia/Jakarta')+interval '3 hours'
     )`,
    [uuid(), 'd06-full-outbox-' + uuid(), outboxApplicant.id, outboxApplicant.phone, reportDay.day]
  );

  const followup = await addBlocked('081234561108', 'followup-profile');
  await db.query(
    'INSERT INTO public.kdj_followup_profiles(phone_local) VALUES($1)',
    [followup.phone]
  );

  const handover = await addBlocked('081234561109', 'handover-session');
  await db.query(
    `INSERT INTO public.kdj_handover_sessions(
       pendaftar_id,phone_local,reason,trigger_source,reminder_due_at,started_at,status
     ) VALUES(
       $1,$2,'D06 full-chain handover activity','ADMIN_MANUAL',
       ($3::date::timestamp AT TIME ZONE 'Asia/Jakarta')+interval '3 hours',
       ($3::date::timestamp AT TIME ZONE 'Asia/Jakarta')+interval '1 hour','OPEN'
     )`,
    [handover.id, handover.phone, reportDay.day]
  );

  const conversation = await addBlocked('081234561110', 'whatsapp-conversation-message');
  await db.query(
    `INSERT INTO public.kdj_conversation_messages(
       pendaftar_id,phone_local,direction,sender_role,body_text,message_type,occurred_at
     ) VALUES($1,$2,'INBOUND','CUSTOMER','Pesan WA asli','TEXT',pg_catalog.now())`,
    [conversation.id, conversation.phone]
  );

  const inbound = await addBlocked('081234561111', 'whatsapp-inbound-event');
  await db.query(
    `INSERT INTO public.kdj_whatsapp_inbound_events(
       channel,provider_message_id,sender_key,message_type
     ) VALUES('WWEB',$1,$2,'chat')`,
    ['D06-FULL-WA-' + uuid(), sha256('6281234561111@c.us')]
  );

  for (const [phone, alias, label] of [
    ['081234561112', '6281234561112', 'ID'],
    ['962791234567', '0791234567', 'JO'],
    ['967711234567', '0711234567', 'YE']
  ]) {
    const applicant = await addBlocked(phone, 'phone-alias-' + label);
    await db.query(
      `INSERT INTO public.jadwal_konsultasi(nama_leads,no_wa,jadwal_pilihan)
       VALUES($1,$2,(((pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date + 1) + time '11:00') AT TIME ZONE 'Asia/Jakarta')`,
      ['D06 ' + label + ' alias', alias]
    );
    assert.equal(
      (await scalar(db,
        "SELECT private.kdj_is_pendaftar_auto_archive_eligible($1::uuid,pg_catalog.now()-interval '30 days') AS ok",
        [applicant.id])).ok,
      false,
      'Phone alias ' + label + ' must block auto-archive'
    );
  }

  const paused = await addBlocked('081234561115', 'chat-handler-paused');
  await db.query("UPDATE public.pendaftar SET chat_handler='PAUSED' WHERE id=$1", [paused.id]);
  const human = await addBlocked('081234561116', 'chat-handler-human');
  await db.query("UPDATE public.pendaftar SET chat_handler='HUMAN' WHERE id=$1", [human.id]);
  const sourceLead = await addBlocked('081234561117', 'lead-source-populated');
  await db.query("UPDATE public.pendaftar SET lead_source='REFERRAL' WHERE id=$1", [sourceLead.id]);
  const consent = await addBlocked('081234561118', 'followup-consent-populated');
  await db.query('UPDATE public.pendaftar SET followup_consent=true WHERE id=$1', [consent.id]);
  const progress = await addBlocked('081234561119', 'student-progress-not-default');
  await db.query("UPDATE public.pendaftar SET student_progress='{}'::jsonb WHERE id=$1", [progress.id]);
  const login = await addBlocked('081234561120', 'recent-otp-login');
  await db.query('UPDATE public.pendaftar SET last_login_at=pg_catalog.now()-interval \'2 days\' WHERE id=$1', [login.id]);
  const recentlyUpdated = await addBlocked('081234561121', 'recently-updated');
  await db.query('UPDATE public.pendaftar SET updated_at=pg_catalog.now() WHERE id=$1', [recentlyUpdated.id]);

  const blockedForCheck = [
    form, biodata, doc, booking, payment, orderApplicant, outboxApplicant,
    followup, handover, conversation, inbound, paused, human, sourceLead,
    consent, progress, login, recentlyUpdated
  ];
  for (const applicant of blockedForCheck) {
    const eligibility = await scalar(db,
      "SELECT private.kdj_is_pendaftar_auto_archive_eligible($1::uuid,pg_catalog.now()-interval '30 days') AS ok",
      [applicant.id]
    );
    assert.equal(eligibility.ok, false, applicant.label + ' must be excluded from auto-archive');
  }

  const preview = await scalar(db,
    'SELECT public.kdj_preview_auto_archive_candidates(30,200) AS result');
  assert.equal(preview.result.total_candidates, 8);
  assert.deepEqual(
    preview.result.candidates.map((item) => item.pendaftar_id).sort(),
    Object.values(eligible).map((item) => item.id).sort()
  );

  await assertReject(db, 'SELECT public.kdj_preview_auto_archive_candidates(29,200)', [], /INVALID_AUTO_ARCHIVE_ARGUMENTS/);
  await assertReject(db, 'SELECT public.kdj_run_auto_archive(29,200,NULL,NULL,NULL)', [], /INVALID_AUTO_ARCHIVE_ARGUMENTS/);
  await assertReject(db,
    "SELECT public.kdj_run_auto_archive(30,200,$1::uuid,'Admin Keuangan','invalid manual role')",
    [ids.finance],
    /SUPER_ADMIN_REQUIRED_FOR_MANUAL_AUTO_ARCHIVE/
  );

  const autoRun = await scalar(db, 'SELECT public.kdj_run_auto_archive(30,200,NULL,NULL,NULL) AS result');
  assert.equal(autoRun.result.archived_count, 8);
  const secondRun = await scalar(db, 'SELECT public.kdj_run_auto_archive(30,200,NULL,NULL,NULL) AS result');
  assert.equal(secondRun.result.archived_count, 0);
  const auditArchiveCount = await scalar(db,
    "SELECT pg_catalog.count(*)::integer AS n FROM public.kdj_pendaftar_archive_events WHERE action='ARCHIVED' AND source='AUTO_INACTIVE_30D'");
  assert.equal(auditArchiveCount.n, 8);

  const restoreSuper = await scalar(db,
    `SELECT public.kdj_admin_restore_archived_pendaftar(
       $1::uuid,$2::uuid,'Super Admin','Super Admin restoration'
     ) AS result`,
    [eligible.super.id, ids.super]
  );
  assert.equal(restoreSuper.result.success, true);

  for (const [key, adminId, role] of [
    ['verifier', ids.verifier, 'Admin Verifikator'],
    ['consultant', ids.consultant, 'Admin Konsultan'],
    ['finance', ids.finance, 'Admin Keuangan'],
    ['viewer', ids.viewer, 'Admin Viewer']
  ]) {
    await assertReject(db,
      'SELECT public.kdj_admin_restore_archived_pendaftar($1::uuid,$2::uuid,$3::text,$4::text)',
      [eligible[key].id, adminId, role, 'Blocked non-super restore'],
      /SUPER_ADMIN_REQUIRED_FOR_ARCHIVE_RESTORE/
    );
    assert.ok((await scalar(db,
      'SELECT archived_at IS NOT NULL AS archived FROM public.pendaftar WHERE id=$1',
      [eligible[key].id])).archived, role + ' must not restore');
  }

  await assertReject(db,
    "SELECT public.kdj_admin_restore_archived_pendaftar($1::uuid,$2::uuid,'Super Admin','x')",
    [eligible.finance.id, ids.super],
    /INVALID_ARCHIVE_RESTORE_ARGUMENTS/
  );

  const otp = await scalar(db,
    `SELECT public.kdj_auto_unarchive_pendaftar($1::uuid,'AUTO_OTP_LOGIN',NULL) AS result`,
    [eligible.otp.id]
  );
  assert.equal(otp.result.unarchived, true);
  const otpState = await scalar(db,
    'SELECT archived_at IS NULL AS active,last_login_at IS NOT NULL AS login_seen,last_activity_at IS NOT NULL AS activity_seen FROM public.pendaftar WHERE id=$1',
    [eligible.otp.id]
  );
  assert.deepEqual(otpState, { active: true, login_seen: true, activity_seen: true });

  const wa = await scalar(db,
    `SELECT public.kdj_auto_unarchive_pendaftar($1::uuid,'AUTO_WHATSAPP_INBOUND',NULL) AS result`,
    [eligible.inbound.id]
  );
  assert.equal(wa.result.unarchived, true);
  await assertReject(db,
    "SELECT public.kdj_auto_unarchive_pendaftar($1::uuid,'BACKGROUND_WORKER',NULL)",
    [eligible.inbound.id],
    /INVALID_AUTO_UNARCHIVE_SOURCE/
  );
  await assertReject(db,
    "SELECT public.kdj_auto_unarchive_pendaftar($1::uuid,'FU_DISPATCH',NULL)",
    [eligible.inbound.id],
    /INVALID_AUTO_UNARCHIVE_SOURCE/
  );

  const auditBeforeActiveSignal = await scalar(db,
    'SELECT pg_catalog.count(*)::integer AS n FROM public.kdj_pendaftar_archive_events');
  await db.query(
    "SELECT public.kdj_auto_unarchive_pendaftar($1::uuid,'AUTO_OTP_LOGIN',NULL)",
    [eligible.super.id]
  );
  assert.equal((await scalar(db,
    'SELECT pg_catalog.count(*)::integer AS n FROM public.kdj_pendaftar_archive_events')).n,
  auditBeforeActiveSignal.n,
  'Already active account must not receive a fake AUTO_UNARCHIVED event');

  const manualCandidate = await seedOtpOnly(db, '081234561130', 'manual-super-admin-archive');
  const manualRun = await scalar(db,
    `SELECT public.kdj_run_auto_archive(
       30,200,$1::uuid,'Super Admin','Manual archive by Super Admin'
     ) AS result`,
    [ids.super]
  );
  assert.equal(manualRun.result.archived_count, 1);
  assert.equal((await scalar(db,
    'SELECT archive_source FROM public.pendaftar WHERE id=$1',
    [manualCandidate.id])).archive_source, 'MANUAL_ADMIN');

  await assertReject(db,
    "UPDATE public.kdj_pendaftar_archive_events SET reason='tampered reason' WHERE pendaftar_id=$1",
    [eligible.super.id],
    /PENDAFTAR_ARCHIVE_EVENT_APPEND_ONLY/
  );
  await assertReject(db,
    'DELETE FROM public.kdj_pendaftar_archive_events WHERE pendaftar_id=$1',
    [eligible.super.id],
    /PENDAFTAR_ARCHIVE_EVENT_APPEND_ONLY/
  );
  await assertReject(db,
    'DELETE FROM public.pendaftar WHERE id=$1',
    [eligible.super.id]
  );

  const ydayStart = await scalar(db,
    "SELECT ($1::date::timestamp AT TIME ZONE 'Asia/Jakarta') AS at",
    [reportDay.day]
  );
  const auditEvents = [
    [eligible.remain.id, 'ARCHIVED', 'AUTO_INACTIVE_30D', null, null, 'Synthetic prior-day archive'],
    [eligible.remain.id, 'RESTORED', 'MANUAL_ADMIN', ids.super, 'Super Admin', 'Synthetic prior-day restore'],
    [eligible.remain.id, 'AUTO_UNARCHIVED', 'AUTO_OTP_LOGIN', null, null, 'Synthetic prior-day OTP reactivation']
  ];
  for (let i = 0; i < auditEvents.length; i += 1) {
    const event = auditEvents[i];
    await db.query(
      `INSERT INTO public.kdj_pendaftar_archive_events(
         pendaftar_id,action,source,actor_admin_id,actor_role,reason,created_at
       ) VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz+($8::integer*interval '1 hour'))`,
      [...event, ydayStart.at, i + 5]
    );
  }

  const report = await scalar(db,
    'SELECT public.kdj_get_admin_daily_report_d06_supplement($1::date) AS result',
    [reportDay.day]
  );
  const reportValue = report.result;
  assert.equal(reportValue.timezone, 'Asia/Jakarta');
  assert.equal(reportValue.refund_requests.total, 1);
  assert.equal(reportValue.refund_requests.by_status.REQUESTED, 1);
  assert.equal(reportValue.departure_orders.created_on_date, 1);
  assert.equal(reportValue.departure_orders.by_payment_status.UNPAID, 1);
  assert.equal(reportValue.departure_payments.event_count, 1);
  assert.equal(reportValue.departure_payments.by_event_type.PACKAGE_SELECTED, 1);
  assert.equal(reportValue.handover_sessions.opened_on_date, 1);
  assert.ok(reportValue.handover_sessions.open_now >= 1);
  assert.equal(reportValue.business_event_notification_outbox.unknown_created_on_date, 1);
  assert.equal(reportValue.business_event_notification_outbox.unknown_current, 1);
  assert.equal(reportValue.archive.archived_on_date, 1);
  assert.equal(reportValue.archive.restored_on_date, 1);
  assert.equal(reportValue.archive.auto_unarchived_on_date, 1);
  assert.equal(reportValue.archive.total_archived_now, 6);

  await assertReject(db,
    "SELECT public.kdj_get_admin_daily_report_d06_supplement((pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date)",
    [],
    /INVALID_D06_DAILY_REPORT_DATE/
  );

  const v2 = await scalar(db,
    `SELECT p.prosecdef,p.proowner::regrole::text AS owner,p.proconfig,
            pg_catalog.pg_get_functiondef(p.oid) AS definition
     FROM pg_catalog.pg_proc p
     WHERE p.oid='public.kdj_generate_admin_daily_report(date)'::regprocedure`
  );
  assert.equal(v2.prosecdef, true);
  assert.equal(v2.owner, 'postgres');
  assert.ok(v2.proconfig.includes('search_path=""'));
  assert.match(v2.definition, /kdj_admin_daily_report_runs/);
  const versionDefault = await scalar(db,
    `SELECT column_default FROM information_schema.columns
     WHERE table_schema='public' AND table_name='kdj_admin_daily_report_runs'
       AND column_name='report_version'`
  );
  assert.equal(versionDefault.column_default, '2');

  const appendOnlyRls = await scalar(db,
    `SELECT c.relrowsecurity AS rls,
       pg_catalog.has_table_privilege('anon','public.kdj_pendaftar_archive_events','SELECT') AS anon_select,
       pg_catalog.has_table_privilege('authenticated','public.kdj_pendaftar_archive_events','SELECT') AS auth_select,
       pg_catalog.has_table_privilege('service_role','public.kdj_pendaftar_archive_events','SELECT') AS service_select
     FROM pg_catalog.pg_class c
     WHERE c.oid='public.kdj_pendaftar_archive_events'::regclass`
  );
  assert.deepEqual(appendOnlyRls, {
    rls: true,
    anon_select: false,
    auth_select: false,
    service_select: true
  });

  const rpcAcl = await scalar(db,
    `SELECT
       pg_catalog.has_function_privilege('anon','public.kdj_preview_auto_archive_candidates(integer,integer)','EXECUTE') AS anon_preview,
       pg_catalog.has_function_privilege('authenticated','public.kdj_preview_auto_archive_candidates(integer,integer)','EXECUTE') AS auth_preview,
       pg_catalog.has_function_privilege('service_role','public.kdj_preview_auto_archive_candidates(integer,integer)','EXECUTE') AS service_preview,
       pg_catalog.has_function_privilege('anon','public.kdj_admin_restore_archived_pendaftar(uuid,uuid,text,text)','EXECUTE') AS anon_restore,
       pg_catalog.has_function_privilege('authenticated','public.kdj_admin_restore_archived_pendaftar(uuid,uuid,text,text)','EXECUTE') AS auth_restore,
       pg_catalog.has_function_privilege('service_role','public.kdj_admin_restore_archived_pendaftar(uuid,uuid,text,text)','EXECUTE') AS service_restore`
  );
  assert.deepEqual(rpcAcl, {
    anon_preview: false,
    auth_preview: false,
    service_preview: true,
    anon_restore: false,
    auth_restore: false,
    service_restore: true
  });

  const d05Gates = await scalar(db,
    `SELECT delivery_enabled,daily_total_outbound_limit
     FROM public.kdj_followup_wweb_gate WHERE id=1`
  );
  assert.deepEqual(d05Gates, { delivery_enabled: false, daily_total_outbound_limit: 60 });
  const d05Triggers = await scalar(db,
    `SELECT pg_catalog.count(*)::integer AS n
     FROM pg_catalog.pg_trigger
     WHERE NOT tgisinternal AND tgrelid IN (
       'public.kdj_student_progress_document_events'::regclass,
       'public.kdj_departure_payment_events'::regclass
     )`
  );
  assert.ok(d05Triggers.n >= 2, 'D-05 #16 transactional outbox triggers must remain installed.');
  const tableNote = await scalar(db,
    `SELECT pg_catalog.obj_description('public.kdj_pendaftar_archive_events'::regclass,'pg_class') AS note`
  );
  assert.match(tableNote.note, /append-only/i);

  assert.equal(baselineCount, 37);
  assert.equal(targetCount, 17);
  console.log('PASS test-d06-full-chain-migration: raw 37 historical + Delta A + #3-#17 + Delta B + Delta C (1 pg_cron skipped); full whitelist blockers, auto/manual archive, Super Admin-only restore, append-only audit, OTP/WA unarchive, report supplement metrics, preserved V2, strict RLS/ACL, D-05 OFF/60 and outbox triggers.');
} finally {
  await db.close();
}
