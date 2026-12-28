-- D-05e: one generic, transaction-bound WhatsApp outbox for document and refund events.
-- Source ledger triggers run within the originating D-02b/D-04a RPC transaction.
-- Existing source RPCs are deliberately not redefined: their owners, ACLs, SECURITY DEFINER,
-- empty search_path, and D-03a3/D-04a lock ordering remain unchanged.
BEGIN;

DO $d05e_source_rpc_guard$
DECLARE
    v_spec record;
    v_oid oid;
    v_definition text;
    v_owner oid;
    v_acl aclitem[];
    v_config text[];
    v_security boolean;
BEGIN
    FOR v_spec IN
        SELECT * FROM (VALUES
            ('public.kdj_admin_publish_student_progress_document(uuid,uuid,boolean)', 'INSERT INTO public.kdj_student_progress_document_events', 'STUDENT_PROGRESS_DOCUMENT_ADMIN_REQUIRED'),
            ('public.kdj_admin_unpublish_student_progress_document(uuid,uuid,text)', 'INSERT INTO public.kdj_student_progress_document_events', 'STUDENT_PROGRESS_DOCUMENT_ADMIN_REQUIRED'),
            ('public.kdj_admin_create_refund_request(uuid,text,text,text,integer,text,text,text,uuid)', 'INSERT INTO public.kdj_departure_payment_events', 'REFUND_ADMIN_ROLE_REQUIRED'),
            ('public.kdj_admin_decide_refund_request(uuid,text,text,uuid)', 'INSERT INTO public.kdj_departure_payment_events', 'REFUND_ADMIN_ROLE_REQUIRED'),
            ('public.kdj_admin_complete_refund_transfer(uuid,uuid)', 'INSERT INTO public.kdj_departure_payment_events', 'REFUND_ADMIN_ROLE_REQUIRED')
        ) AS required(signature, event_anchor, role_anchor)
    LOOP
        v_oid := v_spec.signature::pg_catalog.regprocedure;
        SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
        INTO v_definition, v_owner, v_acl, v_config, v_security
        FROM pg_catalog.pg_proc p
        WHERE p.oid = v_oid;

        IF v_definition IS NULL
           OR v_security IS DISTINCT FROM true
           OR NOT ('search_path=""' = ANY(COALESCE(v_config, ARRAY[]::text[])))
           OR pg_catalog.strpos(v_definition, v_spec.event_anchor) = 0
           OR pg_catalog.strpos(v_definition, v_spec.role_anchor) = 0 THEN
            RAISE EXCEPTION 'D-05e guarded source RPC check failed: %', v_spec.signature;
        END IF;

        IF v_spec.signature LIKE '%refund%'
           AND pg_catalog.strpos(v_definition, 'FOR UPDATE') = 0 THEN
            RAISE EXCEPTION 'D-05e D-04 lock-order anchor missing: %', v_spec.signature;
        END IF;

        -- Capture/read the exact privilege metadata as an explicit guard. No source RPC is replaced.
        IF v_owner IS NULL THEN
            RAISE EXCEPTION 'D-05e source RPC owner metadata unavailable: %', v_spec.signature;
        END IF;
    END LOOP;
END;
$d05e_source_rpc_guard$;

CREATE TABLE public.kdj_business_event_notification_outbox (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    event_domain text NOT NULL
        CHECK (event_domain IN ('DEPARTURE_DOCUMENT', 'REFUND')),
    event_type text NOT NULL
        CHECK (
            (event_domain = 'DEPARTURE_DOCUMENT' AND event_type IN ('DOCUMENT_PUBLISHED', 'DOCUMENT_UNPUBLISHED'))
            OR
            (event_domain = 'REFUND' AND event_type IN (
                'REFUND_REQUESTED', 'REFUND_APPROVED', 'REFUND_REJECTED',
                'REFUND_CANCELLED', 'REFUND_TRANSFERRED'
            ))
        ),
    source_event_id uuid NOT NULL UNIQUE,
    idempotency_key text NOT NULL UNIQUE
        CHECK (pg_catalog.length(pg_catalog.btrim(idempotency_key)) BETWEEN 8 AND 240),
    pendaftar_id uuid NOT NULL
        REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    recipient_phone text NOT NULL DEFAULT '',
    message_text text NOT NULL
        CHECK (pg_catalog.length(message_text) BETWEEN 1 AND 700)
        CHECK (message_text !~* '(https?://|www[.]|[0-9a-f]{64}|(^|/)(progress|refund|storage|documents?)/)'),
    status text NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'PROCESSING', 'SEND_STARTED', 'SENT', 'FAILED', 'UNKNOWN', 'CANCELLED')),
    attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
    next_attempt_at timestamptz DEFAULT pg_catalog.now(),
    lease_token uuid,
    lease_expires_at timestamptz,
    send_started_at timestamptz,
    sent_at timestamptz,
    provider_message_id text UNIQUE,
    last_error_code text,
    last_error_message text,
    reconciled_by_admin_id uuid
        REFERENCES public.admins(id) ON DELETE RESTRICT,
    reconciled_at timestamptz,
    reconcile_note text,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT kdj_business_event_notification_source_unique
        UNIQUE (event_domain, source_event_id),
    CONSTRAINT kdj_business_event_notification_phone_check
        CHECK (recipient_phone <> '' OR status IN ('FAILED', 'CANCELLED')),
    CONSTRAINT kdj_business_event_notification_lease_check
        CHECK (
            (status IN ('PROCESSING', 'SEND_STARTED') AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
            OR status NOT IN ('PROCESSING', 'SEND_STARTED')
        ),
    CONSTRAINT kdj_business_event_notification_sent_check
        CHECK (status <> 'SENT' OR sent_at IS NOT NULL),
    CONSTRAINT kdj_business_event_notification_reconcile_check
        CHECK (
            (reconciled_by_admin_id IS NULL AND reconciled_at IS NULL AND reconcile_note IS NULL)
            OR
            (reconciled_by_admin_id IS NOT NULL AND reconciled_at IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(reconcile_note)) >= 3)
        )
);

CREATE INDEX kdj_business_event_notification_due_idx
    ON public.kdj_business_event_notification_outbox(next_attempt_at, created_at)
    WHERE status = 'PENDING';
CREATE INDEX kdj_business_event_notification_pendaftar_idx
    ON public.kdj_business_event_notification_outbox(pendaftar_id, event_domain, created_at DESC);
CREATE INDEX kdj_business_event_notification_unknown_idx
    ON public.kdj_business_event_notification_outbox(event_domain, created_at DESC)
    WHERE status = 'UNKNOWN';

ALTER TABLE public.kdj_business_event_notification_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_business_event_notification_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.kdj_business_event_notification_outbox TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_prevent_business_event_notification_hard_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'BUSINESS_EVENT_NOTIFICATION_OUTBOX_APPEND_ONLY';
END;
$function$;

CREATE TRIGGER trg_kdj_business_event_notification_no_hard_delete
BEFORE DELETE ON public.kdj_business_event_notification_outbox
FOR EACH ROW EXECUTE FUNCTION public.kdj_prevent_business_event_notification_hard_delete();

CREATE OR REPLACE FUNCTION public.kdj_enqueue_business_event_notification(
    p_event_domain text,
    p_event_type text,
    p_source_event_id uuid,
    p_pendaftar_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_phone text;
    v_message text;
    v_status text;
    v_id uuid;
    v_key text;
BEGIN
    IF p_event_domain NOT IN ('DEPARTURE_DOCUMENT', 'REFUND')
       OR p_source_event_id IS NULL OR p_pendaftar_id IS NULL
       OR (p_event_domain = 'DEPARTURE_DOCUMENT' AND p_event_type NOT IN ('DOCUMENT_PUBLISHED', 'DOCUMENT_UNPUBLISHED'))
       OR (p_event_domain = 'REFUND' AND p_event_type NOT IN (
            'REFUND_REQUESTED', 'REFUND_APPROVED', 'REFUND_REJECTED', 'REFUND_CANCELLED', 'REFUND_TRANSFERRED'
       )) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_BUSINESS_EVENT_NOTIFICATION';
    END IF;

    SELECT pg_catalog.btrim(COALESCE(p.no_wa, ''))
    INTO v_phone
    FROM public.pendaftar p
    WHERE p.id = p_pendaftar_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'BUSINESS_EVENT_PENDAFTAR_NOT_FOUND';
    END IF;

    v_message := CASE p_event_type
        WHEN 'DOCUMENT_PUBLISHED' THEN
            'Dokumen keberangkatan Anda telah dipublikasikan di Portal KDJ. Silakan masuk ke Portal untuk melihat dokumen terbaru.'
        WHEN 'DOCUMENT_UNPUBLISHED' THEN
            'Akses dokumen keberangkatan Anda telah diperbarui di Portal KDJ. Silakan masuk ke Portal atau hubungi Admin KDJ.'
        WHEN 'REFUND_REQUESTED' THEN
            'Pengajuan refund Anda telah diterima dan sedang diproses. Silakan cek Portal KDJ untuk melihat status terbaru.'
        WHEN 'REFUND_APPROVED' THEN
            'Status pengajuan refund Anda telah diperbarui. Silakan cek Portal KDJ untuk informasi terbaru.'
        WHEN 'REFUND_REJECTED' THEN
            'Status pengajuan refund Anda telah berubah. Silakan cek Portal KDJ atau hubungi Admin KDJ.'
        WHEN 'REFUND_CANCELLED' THEN
            'Pengajuan refund Anda telah diperbarui. Silakan cek Portal KDJ untuk melihat status terbaru.'
        WHEN 'REFUND_TRANSFERRED' THEN
            'Proses refund Anda telah diperbarui. Silakan cek Portal KDJ untuk informasi terbaru.'
        ELSE NULL
    END;

    IF v_message IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'UNSUPPORTED_BUSINESS_EVENT_NOTIFICATION';
    END IF;

    v_status := CASE
        WHEN v_phone ~ '^[+]?[0-9][0-9 -]{6,24}$' THEN 'PENDING'
        ELSE 'FAILED'
    END;
    v_key := pg_catalog.lower(p_event_domain) || ':' || pg_catalog.lower(p_event_type) || ':' || p_source_event_id::text;

    INSERT INTO public.kdj_business_event_notification_outbox (
        event_domain, event_type, source_event_id, idempotency_key,
        pendaftar_id, recipient_phone, message_text, status,
        next_attempt_at, last_error_code, last_error_message
    )
    VALUES (
        p_event_domain, p_event_type, p_source_event_id, v_key,
        p_pendaftar_id, v_phone, v_message, v_status,
        CASE WHEN v_status = 'PENDING' THEN pg_catalog.now() ELSE NULL END,
        CASE WHEN v_status = 'FAILED' THEN 'RECIPIENT_PHONE_MISSING_OR_INVALID' ELSE NULL END,
        CASE WHEN v_status = 'FAILED' THEN 'Nomor WhatsApp pendaftar tidak tersedia atau tidak valid.' ELSE NULL END
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
        SELECT id INTO v_id
        FROM public.kdj_business_event_notification_outbox
        WHERE (event_domain = p_event_domain AND source_event_id = p_source_event_id)
           OR idempotency_key = v_key
        LIMIT 1;
    END IF;
    RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_capture_business_event_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_domain text;
    v_type text;
BEGIN
    IF TG_TABLE_NAME = 'kdj_student_progress_document_events' THEN
        v_domain := 'DEPARTURE_DOCUMENT';
        v_type := CASE NEW.event_type
            WHEN 'PUBLISH' THEN 'DOCUMENT_PUBLISHED'
            WHEN 'UNPUBLISH' THEN 'DOCUMENT_UNPUBLISHED'
            ELSE NULL
        END;
    ELSIF TG_TABLE_NAME = 'kdj_departure_payment_events' THEN
        v_domain := 'REFUND';
        v_type := CASE NEW.event_type
            WHEN 'REFUND_REQUESTED' THEN 'REFUND_REQUESTED'
            WHEN 'REFUND_APPROVED' THEN 'REFUND_APPROVED'
            WHEN 'REFUND_REJECTED' THEN 'REFUND_REJECTED'
            WHEN 'REFUND_CANCELLED' THEN 'REFUND_CANCELLED'
            WHEN 'REFUND_TRANSFERRED' THEN 'REFUND_TRANSFERRED'
            ELSE NULL
        END;
    END IF;

    IF v_type IS NOT NULL THEN
        PERFORM public.kdj_enqueue_business_event_notification(v_domain, v_type, NEW.id, NEW.pendaftar_id);
    END IF;
    RETURN NEW;
END;
$function$;

-- These AFTER INSERT triggers execute inside the originating D-02b/D-04a transaction.
-- A rollback removes both the source ledger row and its outbox row.
CREATE TRIGGER trg_kdj_student_document_business_notification
AFTER INSERT ON public.kdj_student_progress_document_events
FOR EACH ROW WHEN (NEW.event_type IN ('PUBLISH', 'UNPUBLISH'))
EXECUTE FUNCTION public.kdj_capture_business_event_notification();

CREATE TRIGGER trg_kdj_departure_payment_business_notification
AFTER INSERT ON public.kdj_departure_payment_events
FOR EACH ROW WHEN (NEW.event_type IN (
    'REFUND_REQUESTED', 'REFUND_APPROVED', 'REFUND_REJECTED', 'REFUND_CANCELLED', 'REFUND_TRANSFERRED'
))
EXECUTE FUNCTION public.kdj_capture_business_event_notification();

CREATE OR REPLACE FUNCTION public.kdj_claim_business_event_notification(
    p_worker_id text,
    p_lease_seconds integer DEFAULT 180
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_controls public.kdj_system_controls%ROWTYPE;
    v_breaker public.kdj_followup_wweb_gate%ROWTYPE;
    v_job public.kdj_business_event_notification_outbox%ROWTYPE;
    v_token uuid := pg_catalog.gen_random_uuid();
    v_reserved jsonb;
    v_old_token uuid;
BEGIN
    IF p_worker_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_worker_id)) NOT BETWEEN 1 AND 120
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 600 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_BUSINESS_EVENT_CLAIM_ARGUMENT';
    END IF;

    SELECT * INTO v_controls FROM public.kdj_system_controls WHERE id = 1;
    IF NOT FOUND OR v_controls.global_safe_mode IS TRUE OR v_controls.safe_mode_outbound IS TRUE
       OR EXISTS (
           SELECT 1 FROM pg_catalog.unnest(COALESCE(v_controls.paused_modules, ARRAY[]::text[])) u(module_name)
           WHERE pg_catalog.lower(pg_catalog.btrim(u.module_name)) IN (
               'whatsapp_outbound', 'outbound', 'followup', 'followups', 'fu',
               'business_event_notifications', 'departure_document_notifications', 'refund_notifications', 'bot', 'whatsapp'
           )
       ) THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'claimed', false, 'reason', 'OUTBOUND_SAFE_MODE_OR_MODULE_PAUSED');
    END IF;

    SELECT * INTO v_breaker FROM public.kdj_followup_wweb_gate WHERE id = 1;
    IF NOT FOUND OR v_breaker.circuit_breaker_tripped_at IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'claimed', false, 'reason', 'WHATSAPP_CIRCUIT_BREAKER_OPEN');
    END IF;

    -- Pre-send lease expiry is safe to retry; a lease after SEND_STARTED is UNKNOWN.
    FOR v_old_token IN
        WITH expired AS (
            SELECT id, lease_token
            FROM public.kdj_business_event_notification_outbox
            WHERE status = 'PROCESSING' AND send_started_at IS NULL
              AND lease_expires_at <= pg_catalog.now()
            FOR UPDATE SKIP LOCKED
        ), reset_jobs AS (
            UPDATE public.kdj_business_event_notification_outbox AS target
            SET status = 'PENDING', lease_token = NULL, lease_expires_at = NULL,
                next_attempt_at = pg_catalog.now(), updated_at = pg_catalog.now(),
                last_error_code = 'LEASE_EXPIRED_BEFORE_SEND',
                last_error_message = 'Lease expired before SEND_STARTED; safe to retry.'
            FROM expired
            WHERE target.id = expired.id
            RETURNING expired.lease_token
        )
        SELECT lease_token FROM reset_jobs
    LOOP
        PERFORM public.kdj_finalize_scheduled_outbound(v_old_token, 'RELEASE');
    END LOOP;

    FOR v_old_token IN
        UPDATE public.kdj_business_event_notification_outbox
        SET status = 'UNKNOWN', lease_expires_at = NULL, updated_at = pg_catalog.now(),
            last_error_code = 'LEASE_EXPIRED_AFTER_SEND_START',
            last_error_message = 'Lease expired after SEND_STARTED; manual reconciliation required.'
        WHERE status = 'SEND_STARTED' AND send_started_at IS NOT NULL
          AND lease_expires_at <= pg_catalog.now()
        RETURNING lease_token
    LOOP
        PERFORM public.kdj_finalize_scheduled_outbound(v_old_token, 'UNKNOWN');
    END LOOP;

    SELECT * INTO v_job
    FROM public.kdj_business_event_notification_outbox
    WHERE status = 'PENDING' AND next_attempt_at <= pg_catalog.now()
      AND attempt_count < max_attempts
    ORDER BY next_attempt_at, created_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'claimed', false, 'reason', 'NO_DUE_BUSINESS_EVENT');
    END IF;

    v_reserved := public.kdj_reserve_scheduled_outbound(
        v_token,
        CASE v_job.event_domain WHEN 'DEPARTURE_DOCUMENT' THEN 'DOCUMENT' ELSE 'REFUND' END,
        v_job.idempotency_key,
        false,
        NULL,
        60,
        p_lease_seconds
    );
    IF COALESCE((v_reserved ->> 'reserved')::boolean, false) IS NOT TRUE THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'claimed', false,
            'reason', COALESCE(v_reserved ->> 'reason', 'DAILY_QUOTA_REACHED')
        );
    END IF;

    UPDATE public.kdj_business_event_notification_outbox
    SET status = 'PROCESSING', lease_token = v_token,
        lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
        attempt_count = attempt_count + 1, updated_at = pg_catalog.now()
    WHERE id = v_job.id
    RETURNING * INTO v_job;

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'claimed', true,
        'job', pg_catalog.jsonb_build_object(
            'notification_id', v_job.id,
            'event_domain', v_job.event_domain,
            'event_type', v_job.event_type,
            'recipient_phone', v_job.recipient_phone,
            'message_text', v_job.message_text,
            'claim_token', v_job.lease_token
        )
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_mark_send_started_business_event_notification(
    p_notification_id uuid,
    p_lease_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_job public.kdj_business_event_notification_outbox%ROWTYPE;
    v_controls public.kdj_system_controls%ROWTYPE;
    v_breaker public.kdj_followup_wweb_gate%ROWTYPE;
BEGIN
    IF p_notification_id IS NULL OR p_lease_token IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_BUSINESS_EVENT_SEND_START';
    END IF;

    SELECT * INTO v_job
    FROM public.kdj_business_event_notification_outbox
    WHERE id = p_notification_id
    FOR UPDATE;
    IF NOT FOUND OR v_job.status <> 'PROCESSING'
       OR v_job.lease_token IS DISTINCT FROM p_lease_token
       OR v_job.lease_expires_at <= pg_catalog.now()
       OR NOT EXISTS (
           SELECT 1 FROM public.kdj_outbound_daily_reservations r
           WHERE r.reservation_id = p_lease_token AND r.state = 'RESERVED'
             AND r.expires_at > pg_catalog.now()
       ) THEN
        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'CLAIM_NOT_ACTIVE');
    END IF;

    SELECT * INTO v_controls FROM public.kdj_system_controls WHERE id = 1;
    IF NOT FOUND OR v_controls.global_safe_mode IS TRUE OR v_controls.safe_mode_outbound IS TRUE
       OR EXISTS (
           SELECT 1 FROM pg_catalog.unnest(COALESCE(v_controls.paused_modules, ARRAY[]::text[])) u(module_name)
           WHERE pg_catalog.lower(pg_catalog.btrim(u.module_name)) IN (
               'whatsapp_outbound', 'outbound', 'followup', 'followups', 'fu',
               'business_event_notifications', 'departure_document_notifications', 'refund_notifications', 'bot', 'whatsapp'
           )
       ) THEN
        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'OUTBOUND_SAFE_MODE_OR_MODULE_PAUSED');
    END IF;

    SELECT * INTO v_breaker FROM public.kdj_followup_wweb_gate WHERE id = 1;
    IF NOT FOUND OR v_breaker.circuit_breaker_tripped_at IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'WHATSAPP_CIRCUIT_BREAKER_OPEN');
    END IF;

    UPDATE public.kdj_business_event_notification_outbox
    SET status = 'SEND_STARTED', send_started_at = pg_catalog.now(), updated_at = pg_catalog.now()
    WHERE id = p_notification_id;
    RETURN pg_catalog.jsonb_build_object('success', true, 'notification_id', p_notification_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_finish_business_event_notification(
    p_notification_id uuid,
    p_lease_token uuid,
    p_outcome text,
    p_provider_message_id text DEFAULT NULL,
    p_error_code text DEFAULT NULL,
    p_error_message text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_job public.kdj_business_event_notification_outbox%ROWTYPE;
    v_next_status text;
    v_retry_seconds integer;
BEGIN
    IF p_notification_id IS NULL OR p_lease_token IS NULL OR p_outcome IS NULL
       OR p_outcome NOT IN ('SENT', 'FAILED', 'UNKNOWN')
       OR (p_outcome = 'SENT' AND (p_provider_message_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_provider_message_id)) NOT BETWEEN 1 AND 240))
       OR (p_outcome IN ('FAILED', 'UNKNOWN') AND p_error_code IS NULL) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_BUSINESS_EVENT_FINISH_ARGUMENT';
    END IF;

    SELECT * INTO v_job
    FROM public.kdj_business_event_notification_outbox
    WHERE id = p_notification_id
    FOR UPDATE;
    IF NOT FOUND OR v_job.lease_token IS DISTINCT FROM p_lease_token THEN
        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'CLAIM_NOT_FOUND');
    END IF;

    IF p_outcome = 'FAILED' THEN
        IF v_job.status <> 'PROCESSING' OR v_job.send_started_at IS NOT NULL THEN
            RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'PRE_SEND_FAILURE_ONLY');
        END IF;
        PERFORM public.kdj_finalize_scheduled_outbound(p_lease_token, 'RELEASE');
        v_next_status := CASE WHEN v_job.attempt_count < v_job.max_attempts THEN 'PENDING' ELSE 'FAILED' END;
        v_retry_seconds := LEAST(3600, 60 * (2 ^ GREATEST(0, v_job.attempt_count - 1))::integer);
        UPDATE public.kdj_business_event_notification_outbox
        SET status = v_next_status,
            next_attempt_at = CASE WHEN v_next_status = 'PENDING' THEN pg_catalog.now() + pg_catalog.make_interval(secs => v_retry_seconds) ELSE NULL END,
            lease_token = NULL, lease_expires_at = NULL,
            last_error_code = pg_catalog.left(p_error_code, 120),
            last_error_message = pg_catalog.left(COALESCE(p_error_message, p_error_code), 1000),
            updated_at = pg_catalog.now()
        WHERE id = p_notification_id;
        IF p_error_code NOT IN ('WHATSAPP_NOT_READY_PRE_SEND', 'SAFE_MODE_OUTBOUND_PRE_SEND') THEN
        UPDATE public.kdj_followup_wweb_gate
        SET consecutive_failures = consecutive_failures + 1,
            circuit_breaker_tripped_at = CASE
                WHEN consecutive_failures + 1 >= circuit_breaker_threshold
                THEN COALESCE(circuit_breaker_tripped_at, pg_catalog.now())
                ELSE circuit_breaker_tripped_at
            END,
            circuit_breaker_reason = CASE
                WHEN consecutive_failures + 1 >= circuit_breaker_threshold
                THEN 'BUSINESS_EVENT_NOTIFICATION_PRE_SEND_FAILURES'
                ELSE circuit_breaker_reason
            END,
            delivery_enabled = CASE
                WHEN consecutive_failures + 1 >= circuit_breaker_threshold THEN false
                ELSE delivery_enabled
            END,
            updated_at = pg_catalog.now()
        WHERE id = 1;
        END IF;
        RETURN pg_catalog.jsonb_build_object('success', true, 'status', v_next_status);
    END IF;

    IF v_job.status <> 'SEND_STARTED' OR v_job.send_started_at IS NULL THEN
        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'SEND_NOT_STARTED');
    END IF;

    IF p_outcome = 'SENT' THEN
        PERFORM public.kdj_finalize_scheduled_outbound(p_lease_token, 'SENT');
        UPDATE public.kdj_business_event_notification_outbox
        SET status = 'SENT', sent_at = pg_catalog.now(),
            provider_message_id = p_provider_message_id,
            lease_token = NULL, lease_expires_at = NULL,
            last_error_code = NULL, last_error_message = NULL,
            updated_at = pg_catalog.now()
        WHERE id = p_notification_id;

        UPDATE public.kdj_followup_wweb_gate
        SET consecutive_failures = 0, updated_at = pg_catalog.now()
        WHERE id = 1;
        RETURN pg_catalog.jsonb_build_object('success', true, 'status', 'SENT');
    END IF;

    -- A transport/provider outcome after SEND_STARTED is never retried automatically.
    PERFORM public.kdj_finalize_scheduled_outbound(p_lease_token, 'UNKNOWN');
    UPDATE public.kdj_business_event_notification_outbox
    SET status = 'UNKNOWN', lease_token = NULL, lease_expires_at = NULL,
        last_error_code = pg_catalog.left(p_error_code, 120),
        last_error_message = pg_catalog.left(COALESCE(p_error_message, p_error_code), 1000),
        updated_at = pg_catalog.now()
    WHERE id = p_notification_id;

    UPDATE public.kdj_followup_wweb_gate
    SET consecutive_failures = consecutive_failures + 1,
        circuit_breaker_tripped_at = CASE
            WHEN consecutive_failures + 1 >= circuit_breaker_threshold
            THEN COALESCE(circuit_breaker_tripped_at, pg_catalog.now())
            ELSE circuit_breaker_tripped_at
        END,
        circuit_breaker_reason = CASE
            WHEN consecutive_failures + 1 >= circuit_breaker_threshold
            THEN 'BUSINESS_EVENT_NOTIFICATION_SEND_FAILURES'
            ELSE circuit_breaker_reason
        END,
        delivery_enabled = CASE
            WHEN consecutive_failures + 1 >= circuit_breaker_threshold THEN false
            ELSE delivery_enabled
        END,
        updated_at = pg_catalog.now()
    WHERE id = 1;

    RETURN pg_catalog.jsonb_build_object('success', true, 'status', 'UNKNOWN');
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_reconcile_business_event_notification(
    p_notification_id uuid,
    p_event_domain text,
    p_action text,
    p_reason text,
    p_actor_admin_id uuid,
    p_provider_message_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_job public.kdj_business_event_notification_outbox%ROWTYPE;
    v_status text;
BEGIN
    IF p_notification_id IS NULL OR p_actor_admin_id IS NULL
       OR p_event_domain IS NULL OR p_event_domain NOT IN ('DEPARTURE_DOCUMENT', 'REFUND')
       OR p_action IS NULL OR p_action NOT IN ('RETRY', 'MARK_SENT', 'MARK_FAILED_RETRYABLE', 'CANCEL')
       OR (p_action = 'MARK_SENT' AND (p_provider_message_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_provider_message_id)) NOT BETWEEN 1 AND 240))
       OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000
       OR (p_provider_message_id IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_provider_message_id)) NOT BETWEEN 1 AND 240) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_BUSINESS_EVENT_RECONCILIATION';
    END IF;

    SELECT * INTO v_admin FROM public.admins
    WHERE id = p_actor_admin_id AND is_active IS TRUE AND disabled_at IS NULL
    FOR SHARE;
    IF NOT FOUND
       OR (v_admin.role <> 'Super Admin'
           AND NOT (p_event_domain = 'DEPARTURE_DOCUMENT' AND v_admin.role = 'Admin Verifikator')
           AND NOT (p_event_domain = 'REFUND' AND v_admin.role = 'Admin Keuangan')) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'BUSINESS_EVENT_NOTIFICATION_DOMAIN_ROLE_REQUIRED';
    END IF;

    SELECT * INTO v_job
    FROM public.kdj_business_event_notification_outbox
    WHERE id = p_notification_id AND event_domain = p_event_domain
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'BUSINESS_EVENT_NOTIFICATION_NOT_FOUND';
    END IF;

    IF p_action = 'RETRY' THEN
        IF v_job.status <> 'FAILED' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'BUSINESS_EVENT_NOTIFICATION_NOT_FAILED';
        END IF;
        v_status := 'PENDING';
        UPDATE public.kdj_business_event_notification_outbox
        SET status = v_status, attempt_count = 0, next_attempt_at = pg_catalog.now(),
            lease_token = NULL, lease_expires_at = NULL, send_started_at = NULL,
            reconciled_by_admin_id = v_admin.id, reconciled_at = pg_catalog.now(),
            reconcile_note = pg_catalog.btrim(p_reason), updated_at = pg_catalog.now()
        WHERE id = v_job.id;
    ELSIF p_action = 'MARK_SENT' THEN
        IF v_job.status <> 'UNKNOWN' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'BUSINESS_EVENT_NOTIFICATION_NOT_UNKNOWN';
        END IF;
        v_status := 'SENT';
        UPDATE public.kdj_business_event_notification_outbox
        SET status = v_status, sent_at = COALESCE(sent_at, pg_catalog.now()),
            provider_message_id = COALESCE(p_provider_message_id, provider_message_id),
            lease_token = NULL, lease_expires_at = NULL,
            reconciled_by_admin_id = v_admin.id, reconciled_at = pg_catalog.now(),
            reconcile_note = pg_catalog.btrim(p_reason), updated_at = pg_catalog.now()
        WHERE id = v_job.id;
    ELSIF p_action = 'MARK_FAILED_RETRYABLE' THEN
        IF v_job.status <> 'UNKNOWN' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'BUSINESS_EVENT_NOTIFICATION_NOT_UNKNOWN';
        END IF;
        v_status := 'PENDING';
        UPDATE public.kdj_business_event_notification_outbox
        SET status = v_status, attempt_count = 0, next_attempt_at = pg_catalog.now(),
            lease_token = NULL, lease_expires_at = NULL, send_started_at = NULL,
            reconciled_by_admin_id = v_admin.id, reconciled_at = pg_catalog.now(),
            reconcile_note = pg_catalog.btrim(p_reason), updated_at = pg_catalog.now()
        WHERE id = v_job.id;
    ELSE
        IF v_job.status NOT IN ('FAILED', 'UNKNOWN') THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'BUSINESS_EVENT_NOTIFICATION_NOT_CANCELLABLE';
        END IF;
        v_status := 'CANCELLED';
        UPDATE public.kdj_business_event_notification_outbox
        SET status = v_status, next_attempt_at = NULL,
            lease_token = NULL, lease_expires_at = NULL,
            reconciled_by_admin_id = v_admin.id, reconciled_at = pg_catalog.now(),
            reconcile_note = pg_catalog.btrim(p_reason), updated_at = pg_catalog.now()
        WHERE id = v_job.id;
    END IF;

    RETURN pg_catalog.jsonb_build_object('success', true, 'id', v_job.id, 'status', v_status, 'event_domain', v_job.event_domain);
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_prevent_business_event_notification_hard_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_enqueue_business_event_notification(text, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_capture_business_event_notification() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_claim_business_event_notification(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_mark_send_started_business_event_notification(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_finish_business_event_notification(uuid, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_reconcile_business_event_notification(uuid, text, text, text, uuid, text) FROM PUBLIC, anon, authenticated;

ALTER FUNCTION public.kdj_prevent_business_event_notification_hard_delete() OWNER TO postgres;
ALTER FUNCTION public.kdj_enqueue_business_event_notification(text, text, uuid, uuid) OWNER TO postgres;
ALTER FUNCTION public.kdj_capture_business_event_notification() OWNER TO postgres;
ALTER FUNCTION public.kdj_claim_business_event_notification(text, integer) OWNER TO postgres;
ALTER FUNCTION public.kdj_mark_send_started_business_event_notification(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION public.kdj_finish_business_event_notification(uuid, uuid, text, text, text, text) OWNER TO postgres;
ALTER FUNCTION public.kdj_admin_reconcile_business_event_notification(uuid, text, text, text, uuid, text) OWNER TO postgres;

GRANT EXECUTE ON FUNCTION public.kdj_prevent_business_event_notification_hard_delete() TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_enqueue_business_event_notification(text, text, uuid, uuid) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_capture_business_event_notification() TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_claim_business_event_notification(text, integer) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_mark_send_started_business_event_notification(uuid, uuid) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_finish_business_event_notification(uuid, uuid, text, text, text, text) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_reconcile_business_event_notification(uuid, text, text, text, uuid, text) TO postgres, service_role;

COMMIT;
