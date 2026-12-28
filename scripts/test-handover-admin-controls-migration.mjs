import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261228143000_kdj_handover_admin_controls_v1.sql'), 'utf8');
const db = new PGlite();
const applicantId = '91000000-0000-4000-8000-000000000001';
const ids = {
  super: '90000000-0000-4000-8000-000000000001',
  consultant: '90000000-0000-4000-8000-000000000002',
  verifier: '90000000-0000-4000-8000-000000000003',
  finance: '90000000-0000-4000-8000-000000000004',
  viewer: '90000000-0000-4000-8000-000000000005'
};
const scalar = async (sql, params = []) => (await db.query(sql, params)).rows[0];

try {
  await db.exec(`
    DO $roles$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN CREATE ROLE postgres SUPERUSER; END IF;
    END;
    $roles$;
    CREATE TABLE public.admins (
      id uuid PRIMARY KEY, role text NOT NULL,
      is_active boolean NOT NULL DEFAULT true, disabled_at timestamptz
    );
    CREATE TABLE public.pendaftar (
      id uuid PRIMARY KEY, no_wa text NOT NULL UNIQUE,
      chat_handler text NOT NULL DEFAULT 'BOT'
        CHECK (chat_handler IN ('BOT', 'HUMAN', 'PAUSED')),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO public.admins(id, role) VALUES
      ('90000000-0000-4000-8000-000000000001', 'Super Admin'),
      ('90000000-0000-4000-8000-000000000002', 'Admin Konsultan'),
      ('90000000-0000-4000-8000-000000000003', 'Admin Verifikator'),
      ('90000000-0000-4000-8000-000000000004', 'Admin Keuangan'),
      ('90000000-0000-4000-8000-000000000005', 'Admin Viewer');
    INSERT INTO public.pendaftar(id, no_wa, chat_handler)
    VALUES ('91000000-0000-4000-8000-000000000001', '6281234567890', 'BOT');
  `);

  await db.exec(migration);
  console.log('PASS: D-05b migration applies to the D-05a-compatible baseline.');

  const opened = await scalar(
    'SELECT public.kdj_open_handover_session($1, $2, $3, $4, $5, NULL, NULL) AS result',
    [applicantId, '081234567890', 'Perlu tindak lanjut konsultan', 'Ringkasan uji', 'BOT_ESCALATION']
  );
  const sessionId = opened.result.session_id;
  assert.equal(opened.result.success, true);
  assert.equal(opened.result.chat_handler, 'HUMAN');
  assert.equal((await scalar('SELECT chat_handler FROM public.pendaftar WHERE id = $1', [applicantId])).chat_handler, 'HUMAN');
  const openedSession = await scalar('SELECT started_at, reminder_due_at, status FROM public.kdj_handover_sessions WHERE id = $1', [sessionId]);
  assert.equal(openedSession.status, 'OPEN');
  assert.equal(Math.round((new Date(openedSession.reminder_due_at) - new Date(openedSession.started_at)) / 1000), 7200);
  const secondOpen = await scalar(
    'SELECT public.kdj_open_handover_session($1, $2, $3, $4, $5, NULL, NULL) AS result',
    [applicantId, '081234567890', 'Alasan berubah', 'Ringkasan baru', 'BOT_ESCALATION']
  );
  assert.equal(secondOpen.result.session_id, sessionId);
  assert.equal(secondOpen.result.created, false);
  const duplicateDue = await scalar('SELECT reminder_due_at FROM public.kdj_handover_sessions WHERE id = $1', [sessionId]);
  assert.equal(new Date(duplicateDue.reminder_due_at).toISOString(), new Date(openedSession.reminder_due_at).toISOString());
  assert.equal((await scalar('SELECT count(*)::int AS n FROM public.kdj_handover_sessions WHERE pendaftar_id = $1', [applicantId])).n, 1);
  console.log('PASS: open handover persists HUMAN before send, is idempotent, and retains the original +2h deadline.');

  await db.query("UPDATE public.kdj_handover_sessions SET reminder_due_at = now() - interval '1 second' WHERE id = $1", [sessionId]);
  assert.equal((await scalar('SELECT count(*)::int AS n FROM public.kdj_trigger_due_handover_reminders(now())')).n, 1);
  assert.equal((await scalar('SELECT count(*)::int AS n FROM public.kdj_trigger_due_handover_reminders(now())')).n, 0);
  assert.ok((await scalar('SELECT reminder_triggered_at FROM public.kdj_handover_sessions WHERE id = $1', [sessionId])).reminder_triggered_at);
  console.log('PASS: 2-hour reminder is atomically claimed exactly once per OPEN episode.');

  await db.query('SELECT public.kdj_mark_handover_escalation_status($1, $2, NULL, NULL)', [sessionId, 'SEND_STARTED']);
  await db.query('SELECT public.kdj_mark_handover_escalation_status($1, $2, NULL, $3)', [sessionId, 'UNKNOWN', 'Provider outcome ambiguous']);
  assert.equal((await scalar('SELECT escalation_delivery_status FROM public.kdj_handover_sessions WHERE id = $1', [sessionId])).escalation_delivery_status, 'UNKNOWN');
  await assert.rejects(
    db.query('SELECT public.kdj_mark_handover_escalation_status($1, $2, NULL, NULL)', [sessionId, 'SEND_STARTED']),
    /TRANSITION_REJECTED/
  );
  await db.query(
    'SELECT public.kdj_admin_reconcile_handover_escalation($1, $2, $3, $4, $5, $6)',
    [sessionId, ids.consultant, 'Admin Konsultan', 'SENT', 'Terkonfirmasi di perangkat Admin', 'provider-confirmed-id']
  );
  assert.equal((await scalar('SELECT escalation_delivery_status FROM public.kdj_handover_sessions WHERE id = $1', [sessionId])).escalation_delivery_status, 'SENT');
  console.log('PASS: SEND_STARTED â†’ UNKNOWN cannot be auto-claimed again; manual reconciliation requires an authorized Admin.');

  const activated = await scalar(
    'SELECT public.kdj_admin_transition_chat_handler($1, $2, $3, $4, $5, $6) AS result',
    [applicantId, 'ACTIVATE_BOT', ids.consultant, 'Admin Konsultan', 'Pelanggan sudah dilayani', 'Aktifkan AI kembali setelah konsultasi selesai']
  );
  assert.equal(activated.result.chat_handler, 'BOT');
  const resumed = await scalar('SELECT status, resumed_by_admin_id, resumed_at, resume_note FROM public.kdj_handover_sessions WHERE id = $1', [sessionId]);
  assert.equal(resumed.status, 'RESUMED');
  assert.equal(resumed.resumed_by_admin_id, ids.consultant);
  assert.ok(resumed.resumed_at);
  assert.equal(resumed.resume_note, 'Aktifkan AI kembali setelah konsultasi selesai');

  await db.query(
    'SELECT public.kdj_admin_transition_chat_handler($1, $2, $3, $4, $5, NULL)',
    [applicantId, 'TAKE_OVER', ids.super, 'Super Admin', 'Perlu pemeriksaan manual']
  );
  assert.equal((await scalar('SELECT chat_handler FROM public.pendaftar WHERE id = $1', [applicantId])).chat_handler, 'HUMAN');
  assert.ok((await scalar('SELECT id FROM public.kdj_handover_sessions WHERE pendaftar_id = $1 AND status = $2', [applicantId, 'OPEN'])).id);
  await db.query(
    'SELECT public.kdj_admin_transition_chat_handler($1, $2, $3, $4, $5, NULL)',
    [applicantId, 'PAUSE_BOT', ids.consultant, 'Admin Konsultan', 'Menunggu konfirmasi internal']
  );
  assert.equal((await scalar('SELECT chat_handler FROM public.pendaftar WHERE id = $1', [applicantId])).chat_handler, 'PAUSED');
  await db.query(
    'SELECT public.kdj_admin_transition_chat_handler($1, $2, $3, $4, $5, $6)',
    [applicantId, 'ACTIVATE_BOT', ids.super, 'Super Admin', 'Dapat dilanjutkan', 'Mengaktifkan Bot setelah pause']
  );
  assert.equal((await scalar('SELECT chat_handler FROM public.pendaftar WHERE id = $1', [applicantId])).chat_handler, 'BOT');
  await assert.rejects(
    db.query(
      'SELECT public.kdj_admin_transition_chat_handler($1, $2, $3, $4, $5, $6)',
      [applicantId, 'ACTIVATE_BOT', ids.super, 'Super Admin', 'Transisi salah', 'Transisi salah']
    ),
    /CHAT_HANDLER_ACTIVATE_REQUIRES_HUMAN_OR_PAUSED/
  );
  console.log('PASS: BOT/HUMAN/PAUSED transitions and ACTIVATE_BOT episode closure/audit metadata.');

  const manualEpisode = await scalar(
    'SELECT public.kdj_open_handover_session($1, $2, $3, $4, $5, NULL, NULL) AS result',
    [applicantId, '081234567890', 'Manual escalation state reconciliation', 'Fixture for Portal operator', 'ADMIN_MANUAL']
  );
  const manualSessionId = manualEpisode.result.session_id;
  await db.query('SELECT public.kdj_mark_handover_escalation_status($1, $2, NULL, NULL)', [manualSessionId, 'SEND_STARTED']);
  await db.query(
    'SELECT public.kdj_admin_reconcile_handover_escalation($1, $2, $3, $4, $5, NULL)',
    [manualSessionId, ids.super, 'Super Admin', 'UNKNOWN', 'Admin checked manually; result remains uncertain']
  );
  assert.equal((await scalar('SELECT escalation_delivery_status FROM public.kdj_handover_sessions WHERE id = $1', [manualSessionId])).escalation_delivery_status, 'UNKNOWN');
  for (const [adminId, role] of [
    [ids.verifier, 'Admin Verifikator'],
    [ids.finance, 'Admin Keuangan'],
    [ids.viewer, 'Admin Viewer']
  ]) {
    await assert.rejects(
      db.query(
        'SELECT public.kdj_admin_reconcile_handover_escalation($1, $2, $3, $4, $5, NULL)',
        [manualSessionId, adminId, role, 'FAILED', 'Harus ditolak']
      ),
      /INVALID_HANDOVER_ESCALATION_RECONCILIATION/
    );
  }
  console.log('PASS: Portal can atomically mark stuck SEND_STARTED as UNKNOWN; only authorized roles can reconcile escalation.');

  for (const [adminId, role] of [
    [ids.verifier, 'Admin Verifikator'],
    [ids.finance, 'Admin Keuangan'],
    [ids.viewer, 'Admin Viewer']
  ]) {
    await assert.rejects(
      db.query(
        'SELECT public.kdj_admin_transition_chat_handler($1, $2, $3, $4, $5, NULL)',
        [applicantId, 'TAKE_OVER', adminId, role, 'Harus ditolak']
      ),
      /INVALID_CHAT_HANDLER_TRANSITION/
    );
  }
  console.log('PASS: Admin Verifikator, Admin Keuangan, and Admin Viewer are rejected by the RPC role boundary.');

  const firstMessage = await scalar(
    'SELECT public.kdj_record_conversation_message($1, $2, $3, $4, $5, $6, $7, NULL, NULL, $8, now()) AS result',
    [applicantId, '081234567890', 'INBOUND', 'CUSTOMER', 'Halo KDJ', 'TEXT', 'RECEIVED', 'provider-msg-unique-1']
  );
  const duplicateMessage = await scalar(
    'SELECT public.kdj_record_conversation_message($1, $2, $3, $4, $5, $6, $7, NULL, NULL, $8, now()) AS result',
    [applicantId, '081234567890', 'INBOUND', 'CUSTOMER', 'Halo KDJ (retry)', 'TEXT', 'RECEIVED', 'provider-msg-unique-1']
  );
  assert.equal(firstMessage.result.duplicate, false);
  assert.equal(duplicateMessage.result.duplicate, true);
  assert.equal(firstMessage.result.message_id, duplicateMessage.result.message_id);
  await assert.rejects(
    db.query('UPDATE public.kdj_conversation_messages SET body_text = $1 WHERE id = $2', ['changed', firstMessage.result.message_id]),
    /APPEND_ONLY/
  );
  await assert.rejects(
    db.query('DELETE FROM public.kdj_conversation_messages WHERE id = $1', [firstMessage.result.message_id]),
    /APPEND_ONLY/
  );
  console.log('PASS: conversation messages are append-only and provider_message_id is idempotent/unique.');

  const security = await scalar(`
    SELECT
      (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.kdj_handover_sessions'::regclass) AS handover_rls,
      (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.kdj_conversation_messages'::regclass) AS messages_rls,
      has_table_privilege('anon', 'public.kdj_handover_sessions', 'SELECT') AS anon_handover_select,
      has_table_privilege('authenticated', 'public.kdj_conversation_messages', 'SELECT') AS auth_message_select,
      has_table_privilege('service_role', 'public.kdj_handover_sessions', 'SELECT') AS service_handover_select,
      has_table_privilege('service_role', 'public.kdj_conversation_messages', 'DELETE') AS service_message_delete,
      has_function_privilege('anon', 'public.kdj_admin_transition_chat_handler(uuid,text,uuid,text,text,text)', 'EXECUTE') AS anon_transition_execute,
      has_function_privilege('authenticated', 'public.kdj_record_conversation_message(uuid,text,text,text,text,text,text,uuid,uuid,text,timestamp with time zone)', 'EXECUTE') AS auth_record_execute,
      has_function_privilege('service_role', 'public.kdj_admin_transition_chat_handler(uuid,text,uuid,text,text,text)', 'EXECUTE') AS service_transition_execute,
      (SELECT prosecdef FROM pg_proc WHERE oid = 'public.kdj_admin_transition_chat_handler(uuid,text,uuid,text,text,text)'::regprocedure) AS transition_definer,
      (SELECT proconfig FROM pg_proc WHERE oid = 'public.kdj_admin_transition_chat_handler(uuid,text,uuid,text,text,text)'::regprocedure) AS transition_config,
      (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = 'public.kdj_admin_transition_chat_handler(uuid,text,uuid,text,text,text)'::regprocedure) AS transition_owner
  `);
  assert.equal(security.handover_rls, true);
  assert.equal(security.messages_rls, true);
  assert.equal(security.anon_handover_select, false);
  assert.equal(security.auth_message_select, false);
  assert.equal(security.service_handover_select, true);
  assert.equal(security.service_message_delete, false);
  assert.equal(security.anon_transition_execute, false);
  assert.equal(security.auth_record_execute, false);
  assert.equal(security.service_transition_execute, true);
  assert.equal(security.transition_definer, true);
  assert.ok(Array.isArray(security.transition_config) && security.transition_config.some((value) => String(value).includes('search_path=""')));
  assert.equal(security.transition_owner, 'postgres');
  console.log('PASS: RLS/ACL denies anon/authenticated, service_role has least-privilege access, SECURITY DEFINER owner/search_path verified.');
  console.log('PASS: D-05b handover/admin controls PGlite migration contract.');
} finally {
  await db.close();
}
