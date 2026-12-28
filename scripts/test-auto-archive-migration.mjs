import assert from 'node:assert/strict';
import {
  assertReject,
  createD06Database,
  ids,
  rows,
  scalar,
  seedAdmins,
  seedOtpOnly,
  sha256,
  uuid
} from './d06-migration-test-helpers.mjs';

const { db, baselineCount, targetCount } = await createD06Database();
try {
  await seedAdmins(db);

  const eligible = await seedOtpOnly(db, '081234560101', 'restore-by-super-admin');
  const otpLogin = await seedOtpOnly(db, '081234560102', 'otp-auto-unarchive');
  const inbound = await seedOtpOnly(db, '081234560103', 'wa-auto-unarchive');

  const blocked = [];
  const addBlocked = async (phone, label, updateSql = null, params = []) => {
    const applicant = await seedOtpOnly(db, phone, label);
    if (updateSql) await db.query(updateSql, [applicant.id, ...params]);
    blocked.push(applicant);
    return applicant;
  };

  await addBlocked('081234560104', 'biodata-name',
    'UPDATE public.pendaftar SET nama_lengkap = $2 WHERE id = $1', ['Nama Terisi']);
  await addBlocked('081234560105', 'form-started',
    'UPDATE public.pendaftar SET form_started_at = pg_catalog.now() WHERE id = $1');
  await addBlocked('081234560106', 'chat-paused',
    "UPDATE public.pendaftar SET chat_handler = 'PAUSED' WHERE id = $1");
  await addBlocked('081234560107', 'chat-human',
    "UPDATE public.pendaftar SET chat_handler = 'HUMAN' WHERE id = $1");
  await addBlocked('081234560108', 'lead-source',
    "UPDATE public.pendaftar SET lead_source = 'REFERRAL' WHERE id = $1");
  await addBlocked('081234560109', 'consent-default',
    'UPDATE public.pendaftar SET followup_consent = true WHERE id = $1');
  await addBlocked('081234560110', 'student-progress-default',
    "UPDATE public.pendaftar SET student_progress = '{\"progress_status\":\"IN_PROGRESS\"}'::jsonb WHERE id = $1");

  const document = await addBlocked('081234560111', 'document-activity');
  await db.query(
    `INSERT INTO public.dokumen_pendaftar(pendaftar_id,jenis_dokumen,file_path)
     VALUES($1,'Ijazah','d06-test/ijazah.pdf')`,
    [document.id]
  );

  const booking = await addBlocked('081234560112', 'consultation-booking');
  const bookingRow = await scalar(db,
    `INSERT INTO public.jadwal_konsultasi(nama_leads,no_wa,jadwal_pilihan)
     VALUES('D06 booking',$1,(((pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date + 1) + time '11:00') AT TIME ZONE 'Asia/Jakarta') RETURNING id`,
    [booking.phone]
  );
  await db.query(
    `INSERT INTO public.booking_notification_outbox(
       booking_id,event_type,recipient_phone,jadwal_pilihan,metode,idempotency_key
     ) VALUES($1,'BOOKING_CREATED',$2,(((pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date + 1) + time '11:00') AT TIME ZONE 'Asia/Jakarta','Zoom',$3)`,
    [bookingRow.id, booking.phone, 'd06-booking-' + uuid()]
  );

  const payment = await addBlocked('081234560113', 'registration-payment');
  await db.query(
    `INSERT INTO public.kdj_registration_payments(
       pendaftar_id,invoice_ref,amount_idr,initial_submission_at,deadline_at
     ) VALUES($1,$2,2000000,pg_catalog.now(),pg_catalog.now()+interval '24 hours')`,
    [payment.id, 'D06-REG-' + payment.id]
  );

  for (const [phone, alias, label] of [
    ['081234560114', '6281234560114', 'ID'],
    ['962791234567', '0791234567', 'JO'],
    ['967711234567', '0711234567', 'YE']
  ]) {
    const applicant = await addBlocked(phone, 'phone-alias-' + label);
    await db.query(
      `INSERT INTO public.jadwal_konsultasi(nama_leads,no_wa,jadwal_pilihan)
       VALUES($1,$2,(((pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date + 1) + time '11:00') AT TIME ZONE 'Asia/Jakarta')`,
      ['Alias ' + label, alias]
    );
    assert.equal(
      (await scalar(db,
        'SELECT private.kdj_is_pendaftar_auto_archive_eligible($1::uuid,pg_catalog.now()-interval \'30 days\') AS eligible',
        [applicant.id])).eligible,
      false,
      'Phone alias must block ' + label
    );
  }

  const inboundAlias = await addBlocked('081234560115', 'wa-inbound-hash');
  const senderKey = sha256('6281234560115@c.us');
  await db.query(
    `INSERT INTO public.kdj_whatsapp_inbound_events(
       channel,provider_message_id,sender_key,message_type
     ) VALUES('WWEB',$1,$2,'chat')`,
    ['D06-INBOUND-' + uuid(), senderKey]
  );

  for (const applicant of [document, booking, payment, inboundAlias]) {
    assert.equal(
      (await scalar(db,
        'SELECT private.kdj_is_pendaftar_auto_archive_eligible($1::uuid,pg_catalog.now()-interval \'30 days\') AS eligible',
        [applicant.id])).eligible,
      false,
      applicant.label + ' activity must fail eligibility'
    );
  }

  const preview = await scalar(db,
    'SELECT public.kdj_preview_auto_archive_candidates(30,200) AS result');
  assert.equal(preview.result.total_candidates, 3);
  const previewIds = preview.result.candidates.map((item) => item.pendaftar_id).sort();
  assert.deepEqual(previewIds, [eligible.id, otpLogin.id, inbound.id].sort());

  await assertReject(db,
    'SELECT public.kdj_preview_auto_archive_candidates(29,200)',
    [],
    /INVALID_AUTO_ARCHIVE_ARGUMENTS/
  );
  await assertReject(db,
    'SELECT public.kdj_run_auto_archive(29,200,NULL,NULL,NULL)',
    [],
    /INVALID_AUTO_ARCHIVE_ARGUMENTS/
  );

  const archived = await scalar(db,
    'SELECT public.kdj_run_auto_archive(30,200,NULL,NULL,NULL) AS result');
  assert.equal(archived.result.archived_count, 3);
  const archivedState = await rows(db,
    `SELECT id,archived_at,archive_source FROM public.pendaftar
     WHERE id=ANY($1::uuid[]) ORDER BY id`,
    [[eligible.id, otpLogin.id, inbound.id]]
  );
  assert.equal(archivedState.length, 3);
  assert.ok(archivedState.every((row) => row.archived_at && row.archive_source === 'AUTO_INACTIVE_30D'));
  const auditBeforeSecondRun = await scalar(db,
    'SELECT pg_catalog.count(*)::integer AS total FROM public.kdj_pendaftar_archive_events');
  const secondRun = await scalar(db,
    'SELECT public.kdj_run_auto_archive(30,200,NULL,NULL,NULL) AS result');
  assert.equal(secondRun.result.archived_count, 0);
  assert.equal((await scalar(db,
    'SELECT pg_catalog.count(*)::integer AS total FROM public.kdj_pendaftar_archive_events')).total,
  auditBeforeSecondRun.total);

  const restored = await scalar(db,
    `SELECT public.kdj_admin_restore_archived_pendaftar(
       $1::uuid,$2::uuid,'Super Admin','Targeted Super Admin restore'
     ) AS result`,
    [eligible.id, ids.super]
  );
  assert.equal(restored.result.success, true);
  assert.equal((await scalar(db,
    'SELECT archived_at FROM public.pendaftar WHERE id=$1',
    [eligible.id])).archived_at, null);

  const otpUnarchive = await scalar(db,
    `SELECT public.kdj_auto_unarchive_pendaftar($1::uuid,'AUTO_OTP_LOGIN',NULL) AS result`,
    [otpLogin.id]
  );
  assert.equal(otpUnarchive.result.unarchived, true);
  assert.equal((await scalar(db,
    'SELECT archived_at IS NULL AS active,last_login_at IS NOT NULL AS login_seen FROM public.pendaftar WHERE id=$1',
    [otpLogin.id])).active, true);
  assert.equal((await scalar(db,
    'SELECT last_login_at IS NOT NULL AS login_seen FROM public.pendaftar WHERE id=$1',
    [otpLogin.id])).login_seen, true);

  const waUnarchive = await scalar(db,
    `SELECT public.kdj_auto_unarchive_pendaftar($1::uuid,'AUTO_WHATSAPP_INBOUND',NULL) AS result`,
    [inbound.id]
  );
  assert.equal(waUnarchive.result.unarchived, true);
  await assertReject(db,
    `SELECT public.kdj_auto_unarchive_pendaftar($1::uuid,'WORKER_BACKGROUND',NULL)`,
    [inbound.id],
    /INVALID_AUTO_UNARCHIVE_SOURCE/
  );

  const formTarget = await seedOtpOnly(db, '081234560116', 'form-start-rpc');
  const firstForm = await scalar(db,
    'SELECT public.kdj_record_pendaftar_form_started($1::uuid) AS result',
    [formTarget.id]
  );
  const firstStartedAt = firstForm.result.form_started_at;
  const secondForm = await scalar(db,
    'SELECT public.kdj_record_pendaftar_form_started($1::uuid) AS result',
    [formTarget.id]
  );
  assert.equal(secondForm.result.form_started_at, firstStartedAt);
  assert.equal((await scalar(db,
    'SELECT last_activity_at IS NOT NULL AS activity_seen FROM public.pendaftar WHERE id=$1',
    [formTarget.id])).activity_seen, true);

  const archiveActions = await rows(db,
    `SELECT action,source,pg_catalog.count(*)::integer AS total
     FROM public.kdj_pendaftar_archive_events
     GROUP BY action,source ORDER BY action,source`
  );
  assert.deepEqual(
    archiveActions.map((item) => [item.action, item.source, item.total]),
    [
      ['ARCHIVED', 'AUTO_INACTIVE_30D', 3],
      ['AUTO_UNARCHIVED', 'AUTO_OTP_LOGIN', 1],
      ['AUTO_UNARCHIVED', 'AUTO_WHATSAPP_INBOUND', 1],
      ['RESTORED', 'MANUAL_ADMIN', 1]
    ]
  );

  const wwebGate = await scalar(db,
    'SELECT delivery_enabled,daily_total_outbound_limit FROM public.kdj_followup_wweb_gate WHERE id=1');
  assert.deepEqual(wwebGate, { delivery_enabled: false, daily_total_outbound_limit: 60 });
  const sourceTriggers = await scalar(db,
    `SELECT pg_catalog.count(*)::integer AS total
     FROM pg_catalog.pg_trigger
     WHERE NOT tgisinternal AND tgrelid IN (
       'public.kdj_student_progress_document_events'::regclass,
       'public.kdj_departure_payment_events'::regclass
     )`
  );
  assert.ok(sourceTriggers.total >= 2, 'D-05 #16 source outbox triggers must remain installed.');

  const acl = await scalar(db,
    `SELECT
       pg_catalog.has_function_privilege('anon','public.kdj_run_auto_archive(integer,integer,uuid,text,text)','EXECUTE') AS anon_exec,
       pg_catalog.has_function_privilege('authenticated','public.kdj_run_auto_archive(integer,integer,uuid,text,text)','EXECUTE') AS authenticated_exec,
       pg_catalog.has_function_privilege('service_role','public.kdj_run_auto_archive(integer,integer,uuid,text,text)','EXECUTE') AS service_exec,
       pg_catalog.has_table_privilege('anon','public.kdj_pendaftar_archive_events','SELECT') AS anon_audit_read,
       pg_catalog.has_table_privilege('authenticated','public.kdj_pendaftar_archive_events','SELECT') AS auth_audit_read`
  );
  assert.deepEqual(acl, {
    anon_exec: false,
    authenticated_exec: false,
    service_exec: true,
    anon_audit_read: false,
    auth_audit_read: false
  });

  console.log('PASS test-auto-archive-migration: raw Production-path replay: 37 historical + Delta A + #3-#17 + Delta B + Delta C; strict OTP-only whitelist, ID/JO/YE aliases, form/name/document/booking/payment/WA/chat/default-state blockers, idempotent archive, OTP/WA auto-unarchive, restore, RLS/ACL and D-05 OFF/60 gate.');
} finally {
  await db.close();
}
