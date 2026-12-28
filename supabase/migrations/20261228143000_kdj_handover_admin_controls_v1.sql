-- D-05b: durable handover episodes, Admin chat-handler controls, escalation
-- preflight/reconciliation, one-shot Portal reminders, and append-only conversations.
-- Additive migration. D-01..D-05a objects and functions are not replaced.
BEGIN;

CREATE TABLE public.kdj_handover_sessions (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    phone_local text NOT NULL
        CHECK (phone_local ~ '^08[0-9]{8,13}$'),
    status text NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('OPEN', 'RESUMED', 'PAUSED', 'CLOSED')),
    reason text NOT NULL
        CHECK (pg_catalog.length(pg_catalog.btrim(reason)) BETWEEN 3 AND 1000),
    summary text
        CHECK (summary IS NULL OR pg_catalog.length(summary) <= 4000),
    trigger_source text NOT NULL
        CHECK (trigger_source IN ('BOT_ESCALATION', 'ADMIN_MANUAL', 'SYSTEM')),
    assigned_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    assigned_role text
        CHECK (assigned_role IS NULL OR assigned_role IN
            ('Super Admin', 'Admin Konsultan', 'Admin Verifikator', 'Admin Keuangan', 'Admin Viewer')),
    started_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    reminder_due_at timestamptz NOT NULL,
    reminder_triggered_at timestamptz,
    resumed_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    resumed_by_role text
        CHECK (resumed_by_role IS NULL OR resumed_by_role IN ('Super Admin', 'Admin Konsultan')),
    resumed_at timestamptz,
    resume_note text
        CHECK (resume_note IS NULL OR pg_catalog.length(resume_note) <= 2000),
    escalation_delivery_status text NOT NULL DEFAULT 'PENDING'
        CHECK (escalation_delivery_status IN ('PENDING', 'SEND_STARTED', 'SENT', 'FAILED', 'UNKNOWN')),
    escalation_provider_message_id text
        CHECK (escalation_provider_message_id IS NULL OR pg_catalog.length(escalation_provider_message_id) <= 200),
    escalation_last_error text
        CHECK (escalation_last_error IS NULL OR pg_catalog.length(escalation_last_error) <= 1000),
    updated_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    updated_by_role text
        CHECK (updated_by_role IS NULL OR updated_by_role IN ('Super Admin', 'Admin Konsultan')),
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT kdj_handover_resume_metadata_check CHECK (
        (status = 'RESUMED' AND resumed_at IS NOT NULL AND resumed_by_admin_id IS NOT NULL
            AND resumed_by_role IS NOT NULL AND resume_note IS NOT NULL)
        OR status <> 'RESUMED'
    )
);

CREATE UNIQUE INDEX kdj_handover_one_active_per_applicant_uidx
    ON public.kdj_handover_sessions(pendaftar_id)
    WHERE status IN ('OPEN', 'PAUSED');
CREATE INDEX kdj_handover_status_due_idx
    ON public.kdj_handover_sessions(status, reminder_due_at)
    WHERE status = 'OPEN';
CREATE INDEX kdj_handover_applicant_history_idx
    ON public.kdj_handover_sessions(pendaftar_id, started_at DESC);

CREATE TABLE public.kdj_conversation_messages (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    handover_session_id uuid REFERENCES public.kdj_handover_sessions(id) ON DELETE RESTRICT,
    phone_local text NOT NULL CHECK (phone_local ~ '^08[0-9]{8,13}$'),
    direction text NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND', 'INTERNAL_NOTE')),
    sender_role text NOT NULL CHECK (sender_role IN ('CUSTOMER', 'BOT', 'ADMIN', 'SYSTEM')),
    sender_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    provider_message_id text UNIQUE
        CHECK (provider_message_id IS NULL OR pg_catalog.length(provider_message_id) BETWEEN 1 AND 200),
    body_text text NOT NULL CHECK (pg_catalog.length(body_text) BETWEEN 1 AND 12000),
    message_type text NOT NULL CHECK (message_type IN ('TEXT', 'AUDIO', 'SYSTEM_EVENT', 'NOTE')),
    delivery_status text NOT NULL DEFAULT 'NOT_APPLICABLE'
        CHECK (delivery_status IN ('PENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'UNKNOWN', 'RECEIVED', 'NOT_APPLICABLE')),
    occurred_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT kdj_conversation_message_sender_check CHECK (
        (sender_role = 'ADMIN' AND sender_admin_id IS NOT NULL)
        OR (sender_role <> 'ADMIN' AND sender_admin_id IS NULL)
    )
);
CREATE INDEX kdj_conversation_messages_applicant_time_idx
    ON public.kdj_conversation_messages(pendaftar_id, occurred_at DESC, created_at DESC);
CREATE INDEX kdj_conversation_messages_session_time_idx
    ON public.kdj_conversation_messages(handover_session_id, occurred_at DESC)
    WHERE handover_session_id IS NOT NULL;

COMMENT ON TABLE public.kdj_handover_sessions IS
'D-05b durable handover episodes. reminder_due_at is started_at + 2 hours; reminder_triggered_at is claimed once by the Portal sweep. escalation SEND_STARTED/UNKNOWN must never be auto-retried; only an authorized manual reconciliation may resolve UNKNOWN.';
COMMENT ON TABLE public.kdj_conversation_messages IS
'D-05b append-only conversation history for inbound customers, Bot replies, Portal Admin notes, and system handover events. whatsapp-web.js cannot guarantee capture of manual Admin messages sent directly from a phone; messages with fromMe=true are intentionally filtered by inbound processing. This table does not claim that such manual phone messages are present.';
COMMENT ON COLUMN public.kdj_conversation_messages.provider_message_id IS
'Nullable provider identifier. Unique when present and used for idempotent event capture; Portal-only internal notes do not have a provider identifier.';

ALTER TABLE public.kdj_handover_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_conversation_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_handover_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.kdj_conversation_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.kdj_handover_sessions TO service_role;
GRANT SELECT, INSERT ON TABLE public.kdj_conversation_messages TO service_role;

-- A message-history row can never be edited or physically deleted.
CREATE OR REPLACE FUNCTION public.kdj_prevent_conversation_message_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'CONVERSATION_MESSAGE_APPEND_ONLY';
END;
$function$;

CREATE TRIGGER trg_kdj_conversation_messages_append_only
BEFORE UPDATE OR DELETE ON public.kdj_conversation_messages
FOR EACH ROW EXECUTE FUNCTION public.kdj_prevent_conversation_message_mutation();

-- Internal append-only insert helper. A provider ID collision returns the original row.
CREATE OR REPLACE FUNCTION public.kdj_record_conversation_message(
    p_pendaftar_id uuid,
    p_phone_local text,
    p_direction text,
    p_sender_role text,
    p_body_text text,
    p_message_type text,
    p_delivery_status text DEFAULT 'NOT_APPLICABLE',
    p_handover_session_id uuid DEFAULT NULL,
    p_sender_admin_id uuid DEFAULT NULL,
    p_provider_message_id text DEFAULT NULL,
    p_occurred_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_id uuid;
    v_duplicate boolean := false;
BEGIN
    IF p_pendaftar_id IS NULL
       OR p_phone_local IS NULL OR p_phone_local !~ '^08[0-9]{8,13}$'
       OR p_direction NOT IN ('INBOUND', 'OUTBOUND', 'INTERNAL_NOTE')
       OR p_sender_role NOT IN ('CUSTOMER', 'BOT', 'ADMIN', 'SYSTEM')
       OR p_body_text IS NULL OR pg_catalog.length(p_body_text) NOT BETWEEN 1 AND 12000
       OR p_message_type NOT IN ('TEXT', 'AUDIO', 'SYSTEM_EVENT', 'NOTE')
       OR p_delivery_status NOT IN ('PENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'UNKNOWN', 'RECEIVED', 'NOT_APPLICABLE')
       OR (p_provider_message_id IS NOT NULL AND pg_catalog.length(p_provider_message_id) NOT BETWEEN 1 AND 200)
       OR (p_sender_role = 'ADMIN' AND p_sender_admin_id IS NULL)
       OR (p_sender_role <> 'ADMIN' AND p_sender_admin_id IS NOT NULL)
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_CONVERSATION_MESSAGE';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.pendaftar p WHERE p.id = p_pendaftar_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'CONVERSATION_APPLICANT_NOT_FOUND';
    END IF;
    IF p_handover_session_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.kdj_handover_sessions h
        WHERE h.id = p_handover_session_id AND h.pendaftar_id = p_pendaftar_id
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CONVERSATION_HANDOVER_SESSION_MISMATCH';
    END IF;
    IF p_sender_role = 'ADMIN' AND NOT EXISTS (
        SELECT 1 FROM public.admins a
        WHERE a.id = p_sender_admin_id AND a.is_active IS TRUE
          AND COALESCE(a.disabled_at, 'infinity'::timestamptz) = 'infinity'::timestamptz
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'CONVERSATION_ADMIN_ACTOR_NOT_ACTIVE';
    END IF;
    IF p_direction = 'INBOUND' AND p_sender_role <> 'CUSTOMER'
       OR p_direction = 'OUTBOUND' AND p_sender_role NOT IN ('BOT', 'ADMIN')
       OR p_direction = 'INTERNAL_NOTE' AND p_sender_role NOT IN ('ADMIN', 'SYSTEM')
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CONVERSATION_DIRECTION_SENDER_MISMATCH';
    END IF;

    INSERT INTO public.kdj_conversation_messages(
        pendaftar_id, handover_session_id, phone_local, direction, sender_role,
        sender_admin_id, provider_message_id, body_text, message_type,
        delivery_status, occurred_at
    )
    VALUES (
        p_pendaftar_id, p_handover_session_id, p_phone_local, p_direction, p_sender_role,
        p_sender_admin_id, NULLIF(p_provider_message_id, ''), p_body_text, p_message_type,
        p_delivery_status, COALESCE(p_occurred_at, pg_catalog.now())
    )
    ON CONFLICT (provider_message_id) DO NOTHING
    RETURNING id INTO v_id;

    IF v_id IS NULL AND p_provider_message_id IS NOT NULL THEN
        SELECT m.id INTO v_id
        FROM public.kdj_conversation_messages m
        WHERE m.provider_message_id = p_provider_message_id;
        v_duplicate := v_id IS NOT NULL;
    END IF;

    IF v_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'CONVERSATION_MESSAGE_INSERT_UNCONFIRMED';
    END IF;

    RETURN pg_catalog.jsonb_build_object('success', true, 'message_id', v_id, 'duplicate', v_duplicate);
END;
$function$;

-- Open the durable episode and switch the lead to HUMAN in one transaction.
-- Repeated opens of an OPEN episode do not reset its reminder deadline.
CREATE OR REPLACE FUNCTION public.kdj_open_handover_session(
    p_pendaftar_id uuid,
    p_phone_local text,
    p_reason text,
    p_summary text DEFAULT NULL,
    p_trigger_source text DEFAULT 'BOT_ESCALATION',
    p_assigned_admin_id uuid DEFAULT NULL,
    p_assigned_role text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_lead public.pendaftar%ROWTYPE;
    v_session public.kdj_handover_sessions%ROWTYPE;
    v_created boolean := false;
    v_reopened boolean := false;
    v_now timestamptz := pg_catalog.now();
BEGIN
    IF p_pendaftar_id IS NULL OR p_phone_local IS NULL OR p_phone_local !~ '^08[0-9]{8,13}$'
       OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000
       OR (p_summary IS NOT NULL AND pg_catalog.length(p_summary) > 4000)
       OR p_trigger_source NOT IN ('BOT_ESCALATION', 'ADMIN_MANUAL', 'SYSTEM')
       OR (p_assigned_role IS NOT NULL AND p_assigned_role NOT IN ('Super Admin', 'Admin Konsultan', 'Admin Verifikator', 'Admin Keuangan', 'Admin Viewer'))
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_HANDOVER_OPEN_PAYLOAD';
    END IF;

    SELECT * INTO v_lead
    FROM public.pendaftar p
    WHERE p.id = p_pendaftar_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'HANDOVER_APPLICANT_NOT_FOUND';
    END IF;
    IF v_lead.chat_handler NOT IN ('BOT', 'HUMAN', 'PAUSED') THEN
        RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'HANDOVER_CHAT_HANDLER_STATE_INVALID';
    END IF;

    -- Persist HUMAN before the caller is permitted to start the notification send.
    UPDATE public.pendaftar
    SET chat_handler = 'HUMAN', updated_at = v_now
    WHERE id = p_pendaftar_id;

    SELECT * INTO v_session
    FROM public.kdj_handover_sessions h
    WHERE h.pendaftar_id = p_pendaftar_id AND h.status IN ('OPEN', 'PAUSED')
    ORDER BY h.started_at DESC
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
        IF v_session.status = 'PAUSED' THEN
            UPDATE public.kdj_handover_sessions
            SET status = 'OPEN', updated_at = v_now
            WHERE id = v_session.id
            RETURNING * INTO v_session;
            v_reopened := true;
        END IF;
    ELSE
        INSERT INTO public.kdj_handover_sessions(
            pendaftar_id, phone_local, status, reason, summary, trigger_source,
            started_at, reminder_due_at
        )
        VALUES (
            p_pendaftar_id, p_phone_local, 'OPEN', pg_catalog.btrim(p_reason),
            NULLIF(pg_catalog.btrim(p_summary), ''), p_trigger_source,
            v_now, v_now + INTERVAL '2 hours'
        )
        RETURNING * INTO v_session;
        v_created := true;
    END IF;

    IF v_created OR v_reopened THEN
        PERFORM public.kdj_record_conversation_message(
            p_pendaftar_id, p_phone_local, 'INTERNAL_NOTE', 'SYSTEM',
            CASE WHEN v_created THEN 'HANDOVER_OPENED: ' ELSE 'HANDOVER_REOPENED: ' END || pg_catalog.btrim(p_reason),
            'SYSTEM_EVENT', 'NOT_APPLICABLE', v_session.id, NULL, NULL, v_now
        );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'pendaftar_id', p_pendaftar_id,
        'session_id', v_session.id, 'status', v_session.status,
        'created', v_created, 'reopened', v_reopened,
        'chat_handler', 'HUMAN',
        'reminder_due_at', v_session.reminder_due_at,
        'escalation_delivery_status', v_session.escalation_delivery_status
    );
END;
$function$;

-- A single preflight claim gates the only outbound escalation attempt.
-- SEND_STARTED and UNKNOWN are never reset to PENDING by this RPC.
CREATE OR REPLACE FUNCTION public.kdj_mark_handover_escalation_status(
    p_session_id uuid,
    p_status text,
    p_provider_message_id text DEFAULT NULL,
    p_last_error text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_session public.kdj_handover_sessions%ROWTYPE;
BEGIN
    IF p_session_id IS NULL OR p_status NOT IN ('SEND_STARTED', 'SENT', 'FAILED', 'UNKNOWN')
       OR (p_provider_message_id IS NOT NULL AND pg_catalog.length(p_provider_message_id) > 200)
       OR (p_last_error IS NOT NULL AND pg_catalog.length(p_last_error) > 1000)
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_HANDOVER_ESCALATION_STATUS';
    END IF;

    SELECT * INTO v_session
    FROM public.kdj_handover_sessions h
    WHERE h.id = p_session_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'HANDOVER_SESSION_NOT_FOUND';
    END IF;

    IF v_session.escalation_delivery_status = p_status AND p_status <> 'SEND_STARTED' THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'status', v_session.escalation_delivery_status, 'idempotent', true);
    ELSIF v_session.escalation_delivery_status = 'PENDING' AND p_status = 'SEND_STARTED' THEN
        UPDATE public.kdj_handover_sessions
        SET escalation_delivery_status = 'SEND_STARTED',
            escalation_last_error = NULL,
            updated_at = pg_catalog.now()
        WHERE id = p_session_id
        RETURNING * INTO v_session;
    ELSIF v_session.escalation_delivery_status = 'SEND_STARTED' AND p_status IN ('SENT', 'FAILED', 'UNKNOWN') THEN
        UPDATE public.kdj_handover_sessions
        SET escalation_delivery_status = p_status,
            escalation_provider_message_id = COALESCE(NULLIF(p_provider_message_id, ''), escalation_provider_message_id),
            escalation_last_error = CASE WHEN p_status = 'SENT' THEN NULL ELSE NULLIF(pg_catalog.btrim(p_last_error), '') END,
            updated_at = pg_catalog.now()
        WHERE id = p_session_id
        RETURNING * INTO v_session;
    ELSE
        RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'HANDOVER_ESCALATION_TRANSITION_REJECTED';
    END IF;

    RETURN pg_catalog.jsonb_build_object('success', true, 'status', v_session.escalation_delivery_status, 'idempotent', false);
END;
$function$;

-- Atomic Admin transition. Only active Super Admin and Admin Konsultan may control chats.
CREATE OR REPLACE FUNCTION public.kdj_admin_transition_chat_handler(
    p_pendaftar_id uuid,
    p_action text,
    p_admin_id uuid,
    p_admin_role text,
    p_reason text,
    p_resume_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_lead public.pendaftar%ROWTYPE;
    v_session public.kdj_handover_sessions%ROWTYPE;
    v_now timestamptz := pg_catalog.now();
    v_new_handler text;
    v_session_id uuid;
    v_reason text := pg_catalog.btrim(COALESCE(p_reason, ''));
    v_resume_note text := pg_catalog.btrim(COALESCE(p_resume_note, ''));
    v_action_label text;
    v_phone_local text;
BEGIN
    IF p_pendaftar_id IS NULL OR p_admin_id IS NULL
       OR p_admin_role IS NULL OR p_action IS NULL
       OR p_admin_role NOT IN ('Super Admin', 'Admin Konsultan')
       OR p_action NOT IN ('ACTIVATE_BOT', 'TAKE_OVER', 'PAUSE_BOT')
       OR pg_catalog.length(v_reason) NOT BETWEEN 3 AND 1000
       OR (p_action = 'ACTIVATE_BOT' AND pg_catalog.length(v_resume_note) NOT BETWEEN 3 AND 2000)
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_CHAT_HANDLER_TRANSITION';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins a
    WHERE a.id = p_admin_id AND a.role = p_admin_role AND a.is_active IS TRUE
      AND COALESCE(a.disabled_at, 'infinity'::timestamptz) = 'infinity'::timestamptz
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'HANDOVER_ADMIN_ROLE_FORBIDDEN';
    END IF;

    SELECT * INTO v_lead
    FROM public.pendaftar p
    WHERE p.id = p_pendaftar_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'HANDOVER_APPLICANT_NOT_FOUND';
    END IF;
    v_phone_local := pg_catalog.regexp_replace(COALESCE(v_lead.no_wa, ''), '[^0-9]', '', 'g');
    IF pg_catalog.left(v_phone_local, 2) = '62' THEN
        v_phone_local := '0' || pg_catalog.substr(v_phone_local, 3);
    ELSIF pg_catalog.left(v_phone_local, 1) = '8' THEN
        v_phone_local := '0' || v_phone_local;
    END IF;
    IF v_phone_local !~ '^08[0-9]{8,13}$' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'HANDOVER_APPLICANT_PHONE_INVALID';
    END IF;

    SELECT * INTO v_session
    FROM public.kdj_handover_sessions h
    WHERE h.pendaftar_id = p_pendaftar_id AND h.status IN ('OPEN', 'PAUSED')
    ORDER BY h.started_at DESC LIMIT 1
    FOR UPDATE;
    IF FOUND THEN v_session_id := v_session.id; ELSE v_session_id := NULL; END IF;

    IF p_action = 'ACTIVATE_BOT' THEN
        IF v_lead.chat_handler NOT IN ('HUMAN', 'PAUSED') THEN
            RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'CHAT_HANDLER_ACTIVATE_REQUIRES_HUMAN_OR_PAUSED';
        END IF;
        v_new_handler := 'BOT';
        v_action_label := 'BOT_ACTIVATED';
        UPDATE public.pendaftar SET chat_handler = 'BOT', updated_at = v_now WHERE id = p_pendaftar_id;

        IF v_session_id IS NOT NULL THEN
            UPDATE public.kdj_handover_sessions
            SET status = 'RESUMED', resumed_by_admin_id = p_admin_id,
                resumed_by_role = p_admin_role, resumed_at = v_now,
                resume_note = v_resume_note, updated_by_admin_id = p_admin_id,
                updated_by_role = p_admin_role, updated_at = v_now
            WHERE id = v_session_id;
        ELSE
            -- Legacy HUMAN/PAUSED records predate D-05b. Preserve the resume audit without
            -- fabricating an earlier start time or silently refusing the existing session.
            INSERT INTO public.kdj_handover_sessions(
                pendaftar_id, phone_local, status, reason, summary, trigger_source,
                started_at, reminder_due_at, resumed_by_admin_id, resumed_by_role,
                resumed_at, resume_note, updated_by_admin_id, updated_by_role
            )
            VALUES (
                p_pendaftar_id, v_phone_local, 'RESUMED',
                'Legacy HUMAN/PAUSED state resumed without a recorded D-05b episode',
                NULL, 'SYSTEM', v_now, v_now + INTERVAL '2 hours',
                p_admin_id, p_admin_role, v_now, v_resume_note,
                p_admin_id, p_admin_role
            )
            RETURNING id INTO v_session_id;
        END IF;
    ELSIF p_action = 'TAKE_OVER' THEN
        IF v_lead.chat_handler NOT IN ('BOT', 'PAUSED') THEN
            RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'CHAT_HANDLER_TAKEOVER_REQUIRES_BOT_OR_PAUSED';
        END IF;
        v_new_handler := 'HUMAN';
        v_action_label := 'ADMIN_TAKEOVER';
        UPDATE public.pendaftar SET chat_handler = 'HUMAN', updated_at = v_now WHERE id = p_pendaftar_id;

        IF v_session_id IS NOT NULL THEN
            UPDATE public.kdj_handover_sessions
            SET status = 'OPEN', reason = v_reason,
                assigned_admin_id = p_admin_id, assigned_role = p_admin_role,
                trigger_source = 'ADMIN_MANUAL', updated_by_admin_id = p_admin_id,
                updated_by_role = p_admin_role, updated_at = v_now
            WHERE id = v_session_id;
        ELSE
            INSERT INTO public.kdj_handover_sessions(
                pendaftar_id, phone_local, status, reason, trigger_source,
                assigned_admin_id, assigned_role, started_at, reminder_due_at,
                updated_by_admin_id, updated_by_role
            )
            VALUES (
                p_pendaftar_id, v_phone_local, 'OPEN', v_reason, 'ADMIN_MANUAL',
                p_admin_id, p_admin_role, v_now, v_now + INTERVAL '2 hours',
                p_admin_id, p_admin_role
            )
            RETURNING id INTO v_session_id;
        END IF;
    ELSE
        IF v_lead.chat_handler NOT IN ('BOT', 'HUMAN') THEN
            RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'CHAT_HANDLER_PAUSE_REQUIRES_BOT_OR_HUMAN';
        END IF;
        v_new_handler := 'PAUSED';
        v_action_label := 'BOT_PAUSED';
        UPDATE public.pendaftar SET chat_handler = 'PAUSED', updated_at = v_now WHERE id = p_pendaftar_id;

        IF v_session_id IS NOT NULL THEN
            UPDATE public.kdj_handover_sessions
            SET status = 'PAUSED', reason = v_reason,
                assigned_admin_id = p_admin_id, assigned_role = p_admin_role,
                updated_by_admin_id = p_admin_id, updated_by_role = p_admin_role,
                updated_at = v_now
            WHERE id = v_session_id;
        ELSE
            INSERT INTO public.kdj_handover_sessions(
                pendaftar_id, phone_local, status, reason, trigger_source,
                assigned_admin_id, assigned_role, started_at, reminder_due_at,
                updated_by_admin_id, updated_by_role
            )
            VALUES (
                p_pendaftar_id, v_phone_local, 'PAUSED', v_reason, 'ADMIN_MANUAL',
                p_admin_id, p_admin_role, v_now, v_now + INTERVAL '2 hours',
                p_admin_id, p_admin_role
            )
            RETURNING id INTO v_session_id;
        END IF;
    END IF;

    PERFORM public.kdj_record_conversation_message(
        p_pendaftar_id, v_phone_local, 'INTERNAL_NOTE', 'ADMIN',
        v_action_label || ': ' || v_reason
          || CASE WHEN p_action = 'ACTIVATE_BOT' THEN ' | Catatan resume: ' || v_resume_note ELSE '' END,
        'SYSTEM_EVENT', 'NOT_APPLICABLE', v_session_id, p_admin_id, NULL, v_now
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'pendaftar_id', p_pendaftar_id, 'chat_handler', v_new_handler,
        'session_id', v_session_id, 'action', p_action, 'actor_admin_id', p_admin_id,
        'actor_role', p_admin_role, 'occurred_at', v_now
    );
END;
$function$;

-- Only authorized Admins can reconcile UNKNOWN manually. This never sends or retries WA.
CREATE OR REPLACE FUNCTION public.kdj_admin_reconcile_handover_escalation(
    p_session_id uuid,
    p_admin_id uuid,
    p_admin_role text,
    p_resolution text,
    p_note text,
    p_provider_message_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_session public.kdj_handover_sessions%ROWTYPE;
    v_note text := pg_catalog.btrim(COALESCE(p_note, ''));
BEGIN
    IF p_session_id IS NULL OR p_admin_id IS NULL
       OR p_admin_role NOT IN ('Super Admin', 'Admin Konsultan')
       OR p_resolution NOT IN ('SENT', 'FAILED', 'UNKNOWN')
       OR pg_catalog.length(v_note) NOT BETWEEN 5 AND 1000
       OR (p_provider_message_id IS NOT NULL AND pg_catalog.length(p_provider_message_id) > 200)
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_HANDOVER_ESCALATION_RECONCILIATION';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins a
    WHERE a.id = p_admin_id AND a.role = p_admin_role AND a.is_active IS TRUE
      AND COALESCE(a.disabled_at, 'infinity'::timestamptz) = 'infinity'::timestamptz
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'HANDOVER_ADMIN_ROLE_FORBIDDEN';
    END IF;

    SELECT * INTO v_session
    FROM public.kdj_handover_sessions h
    WHERE h.id = p_session_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'HANDOVER_SESSION_NOT_FOUND';
    END IF;
    IF (p_resolution = 'UNKNOWN' AND v_session.escalation_delivery_status <> 'SEND_STARTED')
       OR (p_resolution IN ('SENT', 'FAILED') AND v_session.escalation_delivery_status <> 'UNKNOWN') THEN
        RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'HANDOVER_ESCALATION_RECONCILIATION_STATE_MISMATCH';
    END IF;

    UPDATE public.kdj_handover_sessions
    SET escalation_delivery_status = p_resolution,
        escalation_provider_message_id = COALESCE(NULLIF(p_provider_message_id, ''), escalation_provider_message_id),
        escalation_last_error = CASE WHEN p_resolution IN ('FAILED', 'UNKNOWN') THEN v_note ELSE NULL END,
        updated_by_admin_id = p_admin_id, updated_by_role = p_admin_role,
        updated_at = pg_catalog.now()
    WHERE id = p_session_id
    RETURNING * INTO v_session;

    PERFORM public.kdj_record_conversation_message(
        v_session.pendaftar_id, v_session.phone_local, 'INTERNAL_NOTE', 'ADMIN',
        'ESCALATION_RECONCILED_' || p_resolution || ': ' || v_note,
        'SYSTEM_EVENT', 'NOT_APPLICABLE', v_session.id, p_admin_id, NULL, pg_catalog.now()
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'session_id', v_session.id,
        'escalation_delivery_status', v_session.escalation_delivery_status,
        'reconciled_by_admin_id', p_admin_id, 'reconciled_by_role', p_admin_role
    );
END;
$function$;

-- Portal GET atomically claims each due reminder once per episode. It sends no WhatsApp.
CREATE OR REPLACE FUNCTION public.kdj_trigger_due_handover_reminders(
    p_now timestamptz DEFAULT NULL
)
RETURNS TABLE (
    handover_session_id uuid,
    pendaftar_id uuid,
    phone_local text,
    reminder_due_at timestamptz,
    reminder_triggered_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    RETURN QUERY
    UPDATE public.kdj_handover_sessions h
    SET reminder_triggered_at = COALESCE(p_now, pg_catalog.now()),
        updated_at = COALESCE(p_now, pg_catalog.now())
    WHERE h.status = 'OPEN'
      AND h.reminder_triggered_at IS NULL
      AND h.reminder_due_at <= COALESCE(p_now, pg_catalog.now())
    RETURNING h.id, h.pendaftar_id, h.phone_local, h.reminder_due_at, h.reminder_triggered_at;
END;
$function$;

-- Explicit ownership and RPC ACLs: app-facing calls are service_role only.
ALTER FUNCTION public.kdj_prevent_conversation_message_mutation() OWNER TO postgres;
ALTER FUNCTION public.kdj_record_conversation_message(uuid, text, text, text, text, text, text, uuid, uuid, text, timestamptz) OWNER TO postgres;
ALTER FUNCTION public.kdj_open_handover_session(uuid, text, text, text, text, uuid, text) OWNER TO postgres;
ALTER FUNCTION public.kdj_mark_handover_escalation_status(uuid, text, text, text) OWNER TO postgres;
ALTER FUNCTION public.kdj_admin_transition_chat_handler(uuid, text, uuid, text, text, text) OWNER TO postgres;
ALTER FUNCTION public.kdj_admin_reconcile_handover_escalation(uuid, uuid, text, text, text, text) OWNER TO postgres;
ALTER FUNCTION public.kdj_trigger_due_handover_reminders(timestamptz) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.kdj_prevent_conversation_message_mutation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kdj_record_conversation_message(uuid, text, text, text, text, text, text, uuid, uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_open_handover_session(uuid, text, text, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_mark_handover_escalation_status(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_transition_chat_handler(uuid, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_reconcile_handover_escalation(uuid, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_trigger_due_handover_reminders(timestamptz) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_record_conversation_message(uuid, text, text, text, text, text, text, uuid, uuid, text, timestamptz) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_open_handover_session(uuid, text, text, text, text, uuid, text) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_mark_handover_escalation_status(uuid, text, text, text) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_transition_chat_handler(uuid, text, uuid, text, text, text) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_reconcile_handover_escalation(uuid, uuid, text, text, text, text) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_trigger_due_handover_reminders(timestamptz) TO postgres, service_role;

COMMIT;
