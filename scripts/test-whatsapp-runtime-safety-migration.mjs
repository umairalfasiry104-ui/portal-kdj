import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261228140000_kdj_whatsapp_runtime_safety_v1.sql'),
    'utf8'
);
const db = new PGlite();

try {
    await db.exec(`
        DO $roles$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'CREATE ROLE anon'; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'CREATE ROLE authenticated'; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE 'CREATE ROLE service_role'; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN EXECUTE 'CREATE ROLE postgres SUPERUSER'; END IF;
        END;
        $roles$;

        CREATE TABLE public.admins (
            id uuid PRIMARY KEY,
            role text NOT NULL,
            is_active boolean NOT NULL DEFAULT true,
            disabled_at timestamptz
        );

        CREATE TABLE public.pendaftar (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            no_wa text NOT NULL UNIQUE,
            chat_handler text NOT NULL DEFAULT 'BOT',
            updated_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT pendaftar_chat_handler_check CHECK (chat_handler IN ('BOT', 'HUMAN'))
        );

        CREATE TABLE public.kdj_system_controls (
            id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
            global_safe_mode boolean NOT NULL DEFAULT false,
            paused_modules text[] NOT NULL DEFAULT ARRAY[]::text[],
            updated_by uuid,
            updated_at timestamptz NOT NULL DEFAULT now()
        );
        INSERT INTO public.kdj_system_controls(id) VALUES (1);
    `);

    await db.exec(migration);

    const allowed = await db.query(`
        INSERT INTO public.pendaftar(no_wa, chat_handler)
        VALUES ('081234567890', 'PAUSED'), ('081234567891', 'HUMAN'), ('081234567892', 'BOT')
        RETURNING no_wa, chat_handler
    `);
    assert.equal(allowed.rows.length, 3);
    await assert.rejects(
        db.query("INSERT INTO public.pendaftar(no_wa, chat_handler) VALUES ('081234567893', 'UNKNOWN')"),
        /check constraint|violates check/i
    );
    console.log('PASS: chat_handler accepts BOT/HUMAN/PAUSED and rejects unknown values.');

    const controls = await db.query("SELECT safe_mode_outbound FROM public.kdj_system_controls WHERE id = 1");
    assert.equal(controls.rows[0].safe_mode_outbound, false);
    const column = await db.query(`
        SELECT is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'kdj_system_controls'
          AND column_name = 'safe_mode_outbound'
    `);
    assert.equal(column.rows[0].is_nullable, 'NO');
    assert.match(String(column.rows[0].column_default), /false/i);
    const leadColumn = await db.query(`
        SELECT is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'pendaftar'
          AND column_name = 'lead_source'
    `);
    assert.equal(leadColumn.rows[0].is_nullable, 'YES');
    console.log('PASS: safe_mode_outbound defaults false and lead_source is nullable.');

    const created = await db.query(
        "SELECT public.kdj_set_pendaftar_lead_source_if_null('081234567894', 'WA_DIRECT') AS result"
    );
    assert.equal(created.rows[0].result.lead_source, 'WA_DIRECT');
    assert.equal(created.rows[0].result.chat_handler, 'BOT');
    await db.query("SELECT public.kdj_set_pendaftar_lead_source_if_null('081234567894', 'WA_REF:KODE123')");
    const unchanged = await db.query("SELECT lead_source, chat_handler FROM public.pendaftar WHERE no_wa = '081234567894'");
    assert.equal(unchanged.rows[0].lead_source, 'WA_DIRECT');
    assert.equal(unchanged.rows[0].chat_handler, 'BOT');

    await db.query("UPDATE public.pendaftar SET chat_handler = 'HUMAN' WHERE no_wa = '081234567894'");
    await db.query("SELECT public.kdj_set_pendaftar_lead_source_if_null('081234567894', 'WA_UTM:INSTAGRAM')");
    const human = await db.query("SELECT lead_source, chat_handler FROM public.pendaftar WHERE no_wa = '081234567894'");
    assert.equal(human.rows[0].lead_source, 'WA_DIRECT');
    assert.equal(human.rows[0].chat_handler, 'HUMAN');

    await db.query("UPDATE public.pendaftar SET chat_handler = 'PAUSED' WHERE no_wa = '081234567894'");
    await db.query("SELECT public.kdj_set_pendaftar_lead_source_if_null('081234567894', 'WA_UTM:TIKTOK')");
    const paused = await db.query("SELECT lead_source, chat_handler FROM public.pendaftar WHERE no_wa = '081234567894'");
    assert.equal(paused.rows[0].lead_source, 'WA_DIRECT');
    assert.equal(paused.rows[0].chat_handler, 'PAUSED');
    console.log('PASS: lead_source is first-write-only and never changes HUMAN/PAUSED chat_handler.');

    const firstClaim = await db.query(
        "SELECT public.kdj_claim_whatsapp_inbound_event('WWEB', 'provider-msg-1', 'sender-hash-1', 'chat', 'corr-1') AS result"
    );
    assert.equal(firstClaim.rows[0].result.claimed, true);
    assert.equal(firstClaim.rows[0].result.duplicate, false);
    const duplicateClaim = await db.query(
        "SELECT public.kdj_claim_whatsapp_inbound_event('WWEB', 'provider-msg-1', 'sender-hash-1', 'chat', 'corr-2') AS result"
    );
    assert.equal(duplicateClaim.rows[0].result.claimed, false);
    assert.equal(duplicateClaim.rows[0].result.duplicate, true);
    assert.equal(duplicateClaim.rows[0].result.event_id, firstClaim.rows[0].result.event_id);

    const otherChannel = await db.query(
        "SELECT public.kdj_claim_whatsapp_inbound_event('CLOUD', 'provider-msg-1', 'sender-hash-1', 'text', 'corr-3') AS result"
    );
    assert.equal(otherChannel.rows[0].result.claimed, true);
    assert.equal(otherChannel.rows[0].result.duplicate, false);

    const completed = await db.query(
        "SELECT public.kdj_update_whatsapp_inbound_event($1, 'COMPLETED', NULL) AS result",
        [firstClaim.rows[0].result.event_id]
    );
    assert.equal(completed.rows[0].result.updated, true);
    const terminalTransition = await db.query(
        "SELECT public.kdj_update_whatsapp_inbound_event($1, 'PROCESSING', NULL) AS result",
        [firstClaim.rows[0].result.event_id]
    );
    assert.equal(terminalTransition.rows[0].result.updated, false);

    await db.query(`
        INSERT INTO public.kdj_whatsapp_inbound_events(
            channel, provider_message_id, sender_key, message_type, status, received_at
        ) VALUES
            ('WWEB', 'stale-received', 'sender-hash-2', 'chat', 'RECEIVED', now() - interval '10 minutes'),
            ('WWEB', 'stale-processing', 'sender-hash-3', 'ptt', 'PROCESSING', now() - interval '10 minutes')
    `);
    const sweep = await db.query("SELECT public.kdj_mark_stale_whatsapp_inbound_events(300) AS result");
    assert.equal(sweep.rows[0].result.success, true);
    assert.equal(sweep.rows[0].result.expired_stale, 1);
    assert.equal(sweep.rows[0].result.unknown, 1);
    assert.equal(sweep.rows[0].result.replayed, 0);
    const staleRows = await db.query(`
        SELECT provider_message_id, status, processed_at IS NOT NULL AS processed
        FROM public.kdj_whatsapp_inbound_events
        WHERE provider_message_id IN ('stale-received', 'stale-processing')
        ORDER BY provider_message_id
    `);
    assert.deepEqual(staleRows.rows.map((row) => row.status).sort(), ['EXPIRED_STALE', 'UNKNOWN']);
    assert.ok(staleRows.rows.every((row) => row.processed));
    console.log('PASS: provider dedup is unique per channel; terminal events cannot replay; startup sweep marks RECEIVED/PROCESSING stale without replay.');

    await db.query(`
        INSERT INTO public.admins(id, role, is_active)
        VALUES ('90000000-0000-4000-8000-000000000001', 'Super Admin', true)
    `);
    const savedControls = await db.query(`
        SELECT public.kdj_admin_update_system_controls(
            true, true, ARRAY['whatsapp_inbound', 'ai_reply', 'whatsapp_outbound', 'fu'],
            '90000000-0000-4000-8000-000000000001'
        ) AS result
    `);
    assert.equal(savedControls.rows[0].result.success, true);
    assert.equal(savedControls.rows[0].result.global_safe_mode, true);
    assert.equal(savedControls.rows[0].result.safe_mode_outbound, true);
    assert.deepEqual(savedControls.rows[0].result.paused_modules, ['ai_reply', 'fu', 'whatsapp_inbound', 'whatsapp_outbound']);
    const auditCount = await db.query('SELECT count(*)::int AS count FROM public.kdj_system_control_events');
    assert.equal(auditCount.rows[0].count, 1);
    console.log('PASS: Super Admin control update preserves module list and appends immutable audit snapshot.');

    const security = await db.query(`
        SELECT
            (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.kdj_whatsapp_inbound_events'::regclass) AS inbound_rls,
            has_table_privilege('anon', 'public.kdj_whatsapp_inbound_events', 'SELECT') AS anon_select,
            has_table_privilege('authenticated', 'public.kdj_whatsapp_inbound_events', 'SELECT') AS authenticated_select,
            has_table_privilege('service_role', 'public.kdj_whatsapp_inbound_events', 'SELECT') AS service_select,
            has_function_privilege('anon', 'public.kdj_claim_whatsapp_inbound_event(text,text,text,text,text)', 'EXECUTE') AS anon_execute,
            has_function_privilege('authenticated', 'public.kdj_claim_whatsapp_inbound_event(text,text,text,text,text)', 'EXECUTE') AS authenticated_execute,
            has_function_privilege('service_role', 'public.kdj_claim_whatsapp_inbound_event(text,text,text,text,text)', 'EXECUTE') AS service_execute,
            (SELECT prosecdef FROM pg_proc WHERE oid = 'public.kdj_claim_whatsapp_inbound_event(text,text,text,text,text)'::regprocedure) AS claim_security_definer,
            (SELECT proconfig FROM pg_proc WHERE oid = 'public.kdj_claim_whatsapp_inbound_event(text,text,text,text,text)'::regprocedure) AS claim_proconfig,
            (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid = 'public.kdj_claim_whatsapp_inbound_event(text,text,text,text,text)'::regprocedure) AS claim_owner
    `);
    const sec = security.rows[0];
    assert.equal(sec.inbound_rls, true);
    assert.equal(sec.anon_select, false);
    assert.equal(sec.authenticated_select, false);
    assert.equal(sec.service_select, true);
    assert.equal(sec.anon_execute, false);
    assert.equal(sec.authenticated_execute, false);
    assert.equal(sec.service_execute, true);
    assert.equal(sec.claim_security_definer, true);
    assert.ok(Array.isArray(sec.claim_proconfig) && sec.claim_proconfig.some((v) => String(v).includes('search_path=""')));
    assert.equal(sec.claim_owner, 'postgres');

    const controlSecurity = await db.query(`
        SELECT
            has_function_privilege('anon', 'public.kdj_admin_update_system_controls(boolean,boolean,text[],uuid)', 'EXECUTE') AS anon_execute,
            has_function_privilege('authenticated', 'public.kdj_admin_update_system_controls(boolean,boolean,text[],uuid)', 'EXECUTE') AS authenticated_execute,
            has_function_privilege('service_role', 'public.kdj_admin_update_system_controls(boolean,boolean,text[],uuid)', 'EXECUTE') AS service_execute
    `);
    assert.equal(controlSecurity.rows[0].anon_execute, false);
    assert.equal(controlSecurity.rows[0].authenticated_execute, false);
    assert.equal(controlSecurity.rows[0].service_execute, true);
    console.log('PASS: RLS/ACL deny anon/authenticated, service_role is allowed, SECURITY DEFINER owner/search_path verified.');

    console.log('PASS: WhatsApp runtime-safety migration PGlite contract.');
} finally {
    await db.close();
}
