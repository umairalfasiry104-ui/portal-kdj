-- KDJ CR/CIR: Official WhatsApp Cloud API follow-up dispatch.
-- Additive only. The production release gate remains BLOCKED/OFF until Meta
-- credentials, approved templates, webhook, and Super Admin release approval exist.

BEGIN;

DO $followup_lead_status_compat$
DECLARE
    v_definition text;
    v_updated text;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(
        'public.kdj_evaluate_followup_eligibility(integer)'::regprocedure
    ) INTO v_definition;
    v_updated := pg_catalog.replace(
        v_definition,
        $old$NOT IN ('draft')$old$,
        $new$NOT IN ('draft', 'leads baru', 'lead baru')$new$
    );
    IF v_updated = v_definition THEN
        RAISE EXCEPTION 'Expected Draft-only status guard not found in kdj_evaluate_followup_eligibility.';
    END IF;
    EXECUTE v_updated;

    SELECT pg_catalog.pg_get_functiondef(
        'public.kdj_followup_stop_from_pendaftar()'::regprocedure
    ) INTO v_definition;
    v_updated := pg_catalog.replace(
        v_definition,
        $old$NOT IN ('draft')$old$,
        $new$NOT IN ('draft', 'leads baru', 'lead baru')$new$
    );
    IF v_updated = v_definition THEN
        RAISE EXCEPTION 'Expected Draft-only status guard not found in kdj_followup_stop_from_pendaftar.';
    END IF;
    EXECUTE v_updated;
END;
$followup_lead_status_compat$;

ALTER TABLE public.kdj_followup_profiles
    ADD COLUMN IF NOT EXISTS consent_prompt_claimed_at timestamptz,
    ADD COLUMN IF NOT EXISTS consent_prompted_at timestamptz,
    ADD COLUMN IF NOT EXISTS consent_prompt_version text,
    ADD COLUMN IF NOT EXISTS consent_prompt_message_id text;

CREATE OR REPLACE FUNCTION public.kdj_set_followup_consent(
    p_phone_local text,
    p_consented boolean,
    p_source text,
    p_text_version text,
    p_consent_text text,
    p_evidence jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_event_id uuid;
    v_status text;
BEGIN
    IF p_phone_local IS NULL
       OR p_phone_local !~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'
       OR p_consented IS NULL
       OR p_source IS NULL
       OR p_source NOT IN ('PORTAL', 'WHATSAPP')
       OR p_text_version IS NULL
       OR length(p_text_version) NOT BETWEEN 1 AND 80
       OR p_consent_text IS NULL
       OR length(p_consent_text) NOT BETWEEN 10 AND 1000
       OR pg_catalog.jsonb_typeof(COALESCE(p_evidence, '{}'::jsonb)) <> 'object'
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FOLLOWUP_CONSENT_PAYLOAD';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_phone_local, 0));

    IF p_consented IS TRUE AND (
        p_text_version IS DISTINCT FROM 'KDJ-WA-FU-2.0'
        OR p_consent_text IS DISTINCT FROM 'Saya setuju menerima maksimal 3 pesan tindak lanjut WhatsApp dari Kuliah di Jordan (KDJ) terkait pertanyaan saya sebelumnya, pada sekitar H+1, H+3, dan H+7 setelah percakapan. Saya dapat menghentikannya kapan saja dengan membalas STOP.'
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'FOLLOWUP_CONSENT_VERSION_MISMATCH';
    END IF;

    IF p_consented IS TRUE AND p_source = 'WHATSAPP' AND NOT EXISTS (
        SELECT 1
        FROM public.kdj_followup_profiles p
        WHERE p.phone_local = p_phone_local
          AND p.consent_prompt_version = 'KDJ-WA-FU-2.0'
          AND p.consent_prompted_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'FOLLOWUP_WHATSAPP_CONSENT_PROMPT_NOT_SENT';
    END IF;

    INSERT INTO public.kdj_followup_consent_events(
        phone_local, action, source, text_version, consent_text, evidence
    )
    VALUES(
        p_phone_local,
        CASE WHEN p_consented THEN 'GRANTED' ELSE 'WITHDRAWN' END,
        p_source,
        p_text_version,
        p_consent_text,
        pg_catalog.jsonb_strip_nulls(COALESCE(p_evidence, '{}'::jsonb))
    )
    RETURNING id INTO v_event_id;

    INSERT INTO public.kdj_followup_profiles(
        phone_local, consent_granted, consent_source, consent_text_version, consented_at,
        consent_evidence, opted_out_at, sequence_status, stop_reason, updated_at
    )
    VALUES(
        p_phone_local,
        p_consented,
        CASE WHEN p_consented THEN p_source ELSE NULL END,
        CASE WHEN p_consented THEN p_text_version ELSE NULL END,
        CASE WHEN p_consented THEN pg_catalog.now() ELSE NULL END,
        CASE WHEN p_consented THEN COALESCE(p_evidence, '{}'::jsonb) ELSE '{}'::jsonb END,
        CASE WHEN p_consented THEN NULL ELSE pg_catalog.now() END,
        CASE WHEN p_consented THEN 'AWAITING_INBOUND' ELSE 'STOPPED' END,
        CASE WHEN p_consented THEN NULL ELSE 'CONSENT_WITHDRAWN' END,
        pg_catalog.now()
    )
    ON CONFLICT(phone_local) DO UPDATE SET
        consent_granted = EXCLUDED.consent_granted,
        consent_source = EXCLUDED.consent_source,
        consent_text_version = EXCLUDED.consent_text_version,
        consented_at = EXCLUDED.consented_at,
        consent_evidence = EXCLUDED.consent_evidence,
        opted_out_at = EXCLUDED.opted_out_at,
        sequence_status = CASE
            WHEN public.kdj_followup_profiles.admin_stopped_at IS NOT NULL THEN 'STOPPED'
            WHEN NOT EXCLUDED.consent_granted THEN 'STOPPED'
            WHEN public.kdj_followup_profiles.last_inbound_at IS NOT NULL THEN 'AWAITING_IDLE'
            ELSE 'AWAITING_INBOUND'
        END,
        stop_reason = CASE
            WHEN public.kdj_followup_profiles.admin_stopped_at IS NOT NULL THEN 'ADMIN_STOP'
            WHEN NOT EXCLUDED.consent_granted THEN 'CONSENT_WITHDRAWN'
            ELSE NULL
        END,
        updated_at = pg_catalog.now();

    IF NOT p_consented THEN
        UPDATE public.kdj_followup_jobs
        SET status = 'CANCELLED',
            stop_reason = 'CONSENT_WITHDRAWN',
            updated_at = pg_catalog.now()
        WHERE phone_local = p_phone_local
          AND status IN ('HELD_COMPLIANCE', 'SCHEDULED', 'PROCESSING');

        UPDATE public.kdj_followup_conversation_state
        SET conversation_status = 'CLOSED',
            updated_at = pg_catalog.now()
        WHERE phone_local = p_phone_local;
    END IF;

    SELECT sequence_status INTO v_status
    FROM public.kdj_followup_profiles
    WHERE phone_local = p_phone_local;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'consent_granted', p_consented,
        'consent_event_id', v_event_id,
        'sequence_status', v_status
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_stop_followup(
    p_profile_id uuid,
    p_actor_admin_id uuid,
    p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_profile public.kdj_followup_profiles%ROWTYPE;
BEGIN
    IF p_profile_id IS NULL OR p_actor_admin_id IS NULL
       OR p_reason IS NULL OR length(pg_catalog.btrim(p_reason)) NOT BETWEEN 5 AND 1000
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_FOLLOWUP_STOP';
    END IF;

    SELECT * INTO v_profile
    FROM public.kdj_followup_profiles
    WHERE profile_id = p_profile_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'FOLLOWUP_PROFILE_NOT_FOUND';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_profile.phone_local, 0));

    SELECT * INTO v_profile
    FROM public.kdj_followup_profiles
    WHERE profile_id = p_profile_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'FOLLOWUP_PROFILE_NOT_FOUND';
    END IF;

    UPDATE public.kdj_followup_profiles
    SET sequence_status = 'STOPPED',
        stop_reason = 'ADMIN_STOP',
        admin_stopped_at = pg_catalog.now(),
        admin_stopped_by = p_actor_admin_id,
        admin_stop_reason = pg_catalog.btrim(p_reason),
        updated_at = pg_catalog.now()
    WHERE profile_id = p_profile_id;

    UPDATE public.kdj_followup_jobs
    SET status = 'CANCELLED', stop_reason = 'ADMIN_STOP', updated_at = pg_catalog.now()
    WHERE phone_local = v_profile.phone_local
      AND status IN ('HELD_COMPLIANCE', 'SCHEDULED', 'PROCESSING');

    INSERT INTO public.kdj_followup_control_events (profile_id, phone_local, action, actor_admin_id, reason)
    VALUES (p_profile_id, v_profile.phone_local, 'ADMIN_STOP', p_actor_admin_id, pg_catalog.btrim(p_reason));

    RETURN pg_catalog.jsonb_build_object('success', true, 'profile_id', p_profile_id, 'sequence_status', 'STOPPED');
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_cancel_followups_for_lifecycle_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_phone_local text;
    v_reason text;
BEGIN
    IF TG_TABLE_NAME = 'pendaftar' THEN
        IF NEW.chat_handler IS DISTINCT FROM 'HUMAN' THEN
            RETURN NEW;
        END IF;
        v_reason := 'HUMAN_HANDOVER';
    ELSIF TG_TABLE_NAME = 'jadwal_konsultasi' THEN
        IF NEW.status IS DISTINCT FROM 'Terjadwal'
           OR NEW.jadwal_pilihan IS NULL
           OR NEW.jadwal_pilihan < pg_catalog.now()
        THEN
            RETURN NEW;
        END IF;
        v_reason := 'ACTIVE_BOOKING';
    ELSE
        RETURN NEW;
    END IF;

    v_phone_local := private.kdj_normalize_supported_phone(NEW.no_wa);
    IF v_phone_local IS NULL
       OR v_phone_local !~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'
    THEN
        RETURN NEW;
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_phone_local, 0));

    UPDATE public.kdj_followup_jobs
    SET status = 'CANCELLED', stop_reason = v_reason, updated_at = pg_catalog.now()
    WHERE phone_local = v_phone_local
      AND status IN ('HELD_COMPLIANCE', 'SCHEDULED', 'PROCESSING');

    UPDATE public.kdj_followup_profiles
    SET sequence_status = 'STOPPED', stop_reason = v_reason, updated_at = pg_catalog.now()
    WHERE phone_local = v_phone_local
      AND sequence_status <> 'STOPPED';

    RETURN NEW;
END;
$function$;

ALTER TABLE public.kdj_followup_jobs
    ADD COLUMN IF NOT EXISTS claim_token uuid,
    ADD COLUMN IF NOT EXISTS claimed_by text,
    ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
    ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
    ADD COLUMN IF NOT EXISTS send_started_at timestamptz,
    ADD COLUMN IF NOT EXISTS sent_at timestamptz,
    ADD COLUMN IF NOT EXISTS provider_message_id text,
    ADD COLUMN IF NOT EXISTS template_name text,
    ADD COLUMN IF NOT EXISTS template_language text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_kdj_followup_jobs_provider_message
    ON public.kdj_followup_jobs(provider_message_id)
    WHERE provider_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_kdj_followup_jobs_processing_lease
    ON public.kdj_followup_jobs(lease_expires_at)
    WHERE status = 'PROCESSING';

ALTER TABLE public.kdj_followup_delivery_gate
    ADD COLUMN IF NOT EXISTS approved_templates jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS approved_template_language text,
    ADD COLUMN IF NOT EXISTS approved_phone_number_id text;

ALTER TABLE public.kdj_followup_delivery_gate
    DROP CONSTRAINT IF EXISTS kdj_followup_delivery_gate_check;

ALTER TABLE public.kdj_followup_delivery_gate
    ADD CONSTRAINT kdj_followup_delivery_gate_cloud_api_approval_check
    CHECK (
        delivery_enabled = false
        OR (
            compliance_status = 'APPROVED'
            AND approved_channel = 'WHATSAPP_CLOUD_API'
            AND approved_phone_number_id ~ '^[0-9]{5,30}$'
            AND approved_by IS NOT NULL
            AND approved_at IS NOT NULL
            AND length(pg_catalog.btrim(COALESCE(review_reference, ''))) >= 8
            AND pg_catalog.jsonb_typeof(approved_templates) = 'object'
            AND length(pg_catalog.btrim(COALESCE(approved_templates ->> 'H1', ''))) BETWEEN 1 AND 120
            AND length(pg_catalog.btrim(COALESCE(approved_templates ->> 'H3', ''))) BETWEEN 1 AND 120
            AND length(pg_catalog.btrim(COALESCE(approved_templates ->> 'H7', ''))) BETWEEN 1 AND 120
            AND length(pg_catalog.btrim(COALESCE(approved_template_language, ''))) BETWEEN 2 AND 20
        )
    );

CREATE TABLE IF NOT EXISTS public.kdj_followup_delivery_gate_events (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    actor_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
    action text NOT NULL CHECK (action IN ('APPROVE', 'BLOCK')),
    reason text NOT NULL CHECK (length(pg_catalog.btrim(reason)) BETWEEN 5 AND 500),
    previous_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    new_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_kdj_followup_gate_events_created
    ON public.kdj_followup_delivery_gate_events(created_at DESC);

ALTER TABLE public.kdj_followup_delivery_gate_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_followup_delivery_gate_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.kdj_followup_delivery_gate_events TO service_role;

CREATE TABLE IF NOT EXISTS public.kdj_followup_cloud_reply_events (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    provider_message_id text NOT NULL UNIQUE,
    phone_local text NOT NULL CHECK (phone_local ~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'),
    message_preview text NOT NULL DEFAULT '',
    is_opt_out boolean NOT NULL DEFAULT false,
    received_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    CHECK (length(message_preview) <= 500)
);

CREATE INDEX IF NOT EXISTS idx_kdj_followup_cloud_reply_events_received
    ON public.kdj_followup_cloud_reply_events(received_at DESC);

ALTER TABLE public.kdj_followup_cloud_reply_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_followup_cloud_reply_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.kdj_followup_cloud_reply_events TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_claim_followup_cloud_jobs(
    p_worker_id text,
    p_limit integer DEFAULT 3,
    p_lease_seconds integer DEFAULT 120,
    p_daily_limit integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gate public.kdj_followup_delivery_gate%ROWTYPE;
    v_control public.kdj_system_controls%ROWTYPE;
    v_job record;
    v_deliveries jsonb := '[]'::jsonb;
    v_day_start timestamptz;
    v_sent_today integer := 0;
    v_claimed integer := 0;
    v_now_local timestamp;
BEGIN
    IF p_worker_id IS NULL OR length(pg_catalog.btrim(p_worker_id)) NOT BETWEEN 1 AND 120
       OR p_limit IS NULL OR p_limit < 1 OR p_limit > 3
       OR p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 300
       OR p_daily_limit IS NULL OR p_daily_limit < 1 OR p_daily_limit > 10
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FOLLOWUP_CLOUD_CLAIM_ARGUMENTS';
    END IF;

    SELECT * INTO v_gate
    FROM public.kdj_followup_delivery_gate
    WHERE id = 1;

    IF NOT FOUND
       OR v_gate.delivery_enabled IS NOT TRUE
       OR v_gate.compliance_status <> 'APPROVED'
       OR v_gate.approved_channel <> 'WHATSAPP_CLOUD_API'
       OR v_gate.approved_at IS NULL
       OR v_gate.approved_phone_number_id !~ '^[0-9]{5,30}$'
       OR length(pg_catalog.btrim(COALESCE(v_gate.review_reference, ''))) < 8
       OR v_gate.approved_template_language IS NULL
       OR pg_catalog.jsonb_typeof(v_gate.approved_templates) <> 'object'
       OR NULLIF(pg_catalog.btrim(v_gate.approved_templates ->> 'H1'), '') IS NULL
       OR NULLIF(pg_catalog.btrim(v_gate.approved_templates ->> 'H3'), '') IS NULL
       OR NULLIF(pg_catalog.btrim(v_gate.approved_templates ->> 'H7'), '') IS NULL
       OR NOT EXISTS (
            SELECT 1 FROM public.admins a
            WHERE a.id = v_gate.approved_by
              AND a.is_active IS TRUE
              AND a.role = 'Super Admin'
       )
    THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'skipped', true, 'reason', 'FOLLOWUP_RELEASE_GATE_CLOSED',
            'claimed', 0, 'deliveries', '[]'::jsonb
        );
    END IF;

    SELECT * INTO v_control
    FROM public.kdj_system_controls
    WHERE id = 1;

    IF NOT FOUND
       OR v_control.global_safe_mode IS TRUE
       OR EXISTS (
            SELECT 1
            FROM pg_catalog.unnest(COALESCE(v_control.paused_modules, ARRAY[]::text[])) AS u(module_name)
            WHERE pg_catalog.lower(pg_catalog.btrim(u.module_name))
                IN ('followup', 'followups', 'fu', 'bot', 'whatsapp')
       )
    THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'skipped', true, 'reason', 'GLOBAL_SAFE_MODE_OR_FOLLOWUP_PAUSED',
            'claimed', 0, 'deliveries', '[]'::jsonb
        );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.kdj_system_heartbeats h
        WHERE h.component = 'followup_cloud_api'
          AND h.status = 'OK'
          AND h.details ->> 'provider' = 'WHATSAPP_CLOUD_API'
          AND h.details ->> 'templates_configured' = 'true'
          AND h.details ->> 'webhook_configured' = 'true'
          AND h.details ->> 'phone_number_id' = v_gate.approved_phone_number_id
          AND h.details ->> 'template_h1' = v_gate.approved_templates ->> 'H1'
          AND h.details ->> 'template_h3' = v_gate.approved_templates ->> 'H3'
          AND h.details ->> 'template_h7' = v_gate.approved_templates ->> 'H7'
          AND h.details ->> 'template_language' = v_gate.approved_template_language
          AND h.observed_at >= pg_catalog.now() - interval '90 seconds'
    ) THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'skipped', true, 'reason', 'FOLLOWUP_CLOUD_WORKER_HEARTBEAT_STALE',
            'claimed', 0, 'deliveries', '[]'::jsonb
        );
    END IF;

    v_now_local := pg_catalog.now() AT TIME ZONE 'Asia/Jakarta';
    IF EXTRACT(ISODOW FROM v_now_local) NOT BETWEEN 1 AND 5
       OR v_now_local::time < time '09:00'
       OR v_now_local::time >= time '17:00'
    THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'skipped', true, 'reason', 'OUTSIDE_FOLLOWUP_SEND_WINDOW',
            'claimed', 0, 'deliveries', '[]'::jsonb
        );
    END IF;

    -- Serialize daily quota accounting so parallel workers cannot exceed the pilot cap.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'kdj_followup_cloud_daily_limit:' || (v_now_local::date)::text,
            0
        )
    );

    v_day_start := (pg_catalog.date_trunc('day', v_now_local) AT TIME ZONE 'Asia/Jakarta');
    SELECT pg_catalog.count(*)::integer INTO v_sent_today
    FROM public.kdj_followup_jobs
    WHERE (
        send_started_at >= v_day_start
        AND send_started_at < v_day_start + interval '1 day'
    ) OR (
        status = 'PROCESSING'
        AND send_started_at IS NULL
        AND claimed_at >= v_day_start
        AND claimed_at < v_day_start + interval '1 day'
        AND lease_expires_at > pg_catalog.now()
    );

    IF v_sent_today >= p_daily_limit THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'skipped', true, 'reason', 'DAILY_PILOT_LIMIT_REACHED',
            'sent_today', v_sent_today, 'daily_limit', p_daily_limit,
            'claimed', 0, 'deliveries', '[]'::jsonb
        );
    END IF;

    -- A claim that expired before the network call began is safe to re-queue.
    UPDATE public.kdj_followup_jobs
    SET status = 'SCHEDULED',
        claim_token = NULL, claimed_by = NULL, claimed_at = NULL,
        lease_expires_at = NULL, updated_at = pg_catalog.now(),
        last_error = 'WORKER_LEASE_EXPIRED_BEFORE_SEND; safely re-queued.'
    WHERE status = 'PROCESSING'
      AND lease_expires_at <= pg_catalog.now()
      AND send_started_at IS NULL
      AND attempt_count < 3;

    WITH expired_failed AS (
        UPDATE public.kdj_followup_jobs
        SET status = 'FAILED',
            claim_token = NULL, lease_expires_at = NULL, updated_at = pg_catalog.now(),
            last_error = 'WORKER_LEASE_EXPIRED_BEFORE_SEND; retry limit reached.',
            stop_reason = 'DELIVERY_FAILED'
        WHERE status = 'PROCESSING'
          AND lease_expires_at <= pg_catalog.now()
          AND send_started_at IS NULL
          AND attempt_count >= 3
        RETURNING phone_local, sequence_id
    )
    UPDATE public.kdj_followup_profiles p
    SET sequence_status = 'STOPPED',
        stop_reason = 'DELIVERY_FAILED',
        updated_at = pg_catalog.now()
    WHERE EXISTS (
        SELECT 1 FROM expired_failed e
        WHERE e.phone_local = p.phone_local
          AND e.sequence_id = p.sequence_id
    );

    UPDATE public.kdj_followup_jobs j
    SET status = 'CANCELLED', stop_reason = 'DELIVERY_FAILED', updated_at = pg_catalog.now()
    WHERE j.status IN ('HELD_COMPLIANCE', 'SCHEDULED', 'PROCESSING')
      AND EXISTS (
          SELECT 1 FROM public.kdj_followup_profiles p
          WHERE p.phone_local = j.phone_local
            AND p.sequence_id = j.sequence_id
            AND p.sequence_status = 'STOPPED'
            AND p.stop_reason = 'DELIVERY_FAILED'
      );

    -- A lease that expires after send started has an ambiguous provider outcome.
    -- Never auto-retry it; stop the sequence and require manual reconciliation.
    WITH expired AS (
        UPDATE public.kdj_followup_jobs
        SET status = 'UNKNOWN',
            lease_expires_at = NULL,
            last_error = 'WORKER_LEASE_EXPIRED_AFTER_SEND_START; provider outcome is unknown.',
            stop_reason = 'DELIVERY_UNKNOWN',
            updated_at = pg_catalog.now()
        WHERE status = 'PROCESSING'
          AND lease_expires_at <= pg_catalog.now()
          AND send_started_at IS NOT NULL
        RETURNING phone_local, sequence_id
    )
    UPDATE public.kdj_followup_profiles p
    SET sequence_status = 'STOPPED',
        stop_reason = 'DELIVERY_UNKNOWN',
        updated_at = pg_catalog.now()
    WHERE EXISTS (
        SELECT 1 FROM expired e
        WHERE e.phone_local = p.phone_local
          AND e.sequence_id = p.sequence_id
    );

    UPDATE public.kdj_followup_jobs j
    SET status = 'CANCELLED',
        stop_reason = 'DELIVERY_UNKNOWN',
        updated_at = pg_catalog.now()
    WHERE j.status IN ('HELD_COMPLIANCE', 'SCHEDULED')
      AND EXISTS (
          SELECT 1
          FROM public.kdj_followup_profiles p
          WHERE p.phone_local = j.phone_local
            AND p.sequence_id = j.sequence_id
            AND p.sequence_status = 'STOPPED'
            AND p.stop_reason = 'DELIVERY_UNKNOWN'
      );

    -- Held jobs become claimable only after the database release gate is approved.
    UPDATE public.kdj_followup_jobs j
    SET status = 'SCHEDULED',
        held_reason = NULL,
        updated_at = pg_catalog.now()
    WHERE j.status = 'HELD_COMPLIANCE'
      AND EXISTS (
          SELECT 1 FROM public.kdj_followup_profiles p
          WHERE p.phone_local = j.phone_local
            AND p.sequence_id = j.sequence_id
            AND p.sequence_status = 'ACTIVE'
      );

    UPDATE public.kdj_followup_jobs j
    SET status = 'CANCELLED',
        stop_reason = 'SEQUENCE_NOT_ACTIVE',
        updated_at = pg_catalog.now()
    WHERE j.status IN ('HELD_COMPLIANCE', 'SCHEDULED')
      AND NOT EXISTS (
          SELECT 1 FROM public.kdj_followup_profiles p
          WHERE p.phone_local = j.phone_local
            AND p.sequence_id = j.sequence_id
            AND p.sequence_status = 'ACTIVE'
      );

    FOR v_job IN
        SELECT j.id, j.phone_local, j.sequence_id, j.step, j.due_at
        FROM public.kdj_followup_jobs j
        WHERE j.status = 'SCHEDULED'
          AND j.due_at <= pg_catalog.now()
          AND j.attempt_count < 3
          AND (
              j.step = 1
              OR NOT EXISTS (
                  SELECT 1
                  FROM public.kdj_followup_jobs earlier
                  WHERE earlier.sequence_id = j.sequence_id
                    AND earlier.step < j.step
                    AND earlier.status <> 'SENT'
              )
          )
          AND EXISTS (
              SELECT 1
              FROM public.kdj_followup_profiles p
              JOIN public.kdj_lead_qualifications q
                ON q.phone_local = p.phone_local
              JOIN public.kdj_followup_conversation_state c
                ON c.phone_local = p.phone_local
              WHERE p.phone_local = j.phone_local
                AND p.sequence_id = j.sequence_id
                AND p.sequence_status = 'ACTIVE'
                AND p.consent_granted IS TRUE
                AND p.consent_text_version = 'KDJ-WA-FU-2.0'
                AND p.consented_at IS NOT NULL
                AND p.opted_out_at IS NULL
                AND p.admin_stopped_at IS NULL
                AND p.last_inbound_at IS NOT NULL
                AND p.last_inbound_at <= pg_catalog.now() - interval '30 minutes'
                AND q.qualification_status = 'CONFIRMED'
                AND q.confirmed_category = 'DINGIN'
                AND q.confirmed_operational_status = 'NORMAL'
                AND c.conversation_status = 'IDLE'
                AND c.session_snapshot ->> 'state' = 'ai_mode'
                AND c.last_inbound_at >= p.last_inbound_at
                AND c.last_activity_at <= pg_catalog.now() - interval '30 minutes'
          )
          AND NOT EXISTS (
              SELECT 1
              FROM public.pendaftar p
              WHERE p.no_wa = ANY(private.kdj_supported_phone_aliases(j.phone_local))
                AND (
                    p.chat_handler = 'HUMAN'
                    OR (COALESCE(pg_catalog.btrim(p.status_pendaftaran), '') <> ''
                        AND pg_catalog.lower(pg_catalog.btrim(p.status_pendaftaran)) NOT IN ('draft', 'leads baru', 'lead baru'))
                    OR COALESCE(pg_catalog.btrim(p.nama_lengkap), '') <> ''
                    OR COALESCE(pg_catalog.btrim(p.pilihan_kampus), '') <> ''
                    OR COALESCE(pg_catalog.btrim(p.pilihan_jurusan), '') <> ''
                    OR COALESCE(pg_catalog.btrim(p.no_paspor), '') <> ''
                    OR COALESCE(pg_catalog.btrim(p.tempat_lahir), '') <> ''
                    OR p.tanggal_lahir IS NOT NULL
                    OR COALESCE(pg_catalog.btrim(p.alamat_lengkap), '') <> ''
                    OR COALESCE(pg_catalog.btrim(p.asal_sekolah), '') <> ''
                    OR p.tahun_lulus IS NOT NULL
                    OR EXISTS (SELECT 1 FROM public.dokumen_pendaftar d WHERE d.pendaftar_id = p.id)
                )
          )
          AND NOT EXISTS (
              SELECT 1
              FROM public.jadwal_konsultasi b
              WHERE b.no_wa IN (j.phone_local, '62' || pg_catalog.substr(j.phone_local, 2))
                AND b.status = 'Terjadwal'
                AND b.jadwal_pilihan >= pg_catalog.now()
          )
        ORDER BY j.due_at ASC, j.created_at ASC
        LIMIT LEAST(p_limit, GREATEST(p_daily_limit - v_sent_today, 0))
        FOR UPDATE OF j SKIP LOCKED
    LOOP
        UPDATE public.kdj_followup_jobs
        SET status = 'PROCESSING',
            claim_token = pg_catalog.gen_random_uuid(),
            claimed_by = p_worker_id,
            claimed_at = pg_catalog.now(),
            lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
            send_started_at = NULL,
            attempt_count = attempt_count + 1,
            updated_at = pg_catalog.now()
        WHERE id = v_job.id
        RETURNING * INTO v_job;

        v_deliveries := v_deliveries || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
                'job_id', v_job.id,
                'phone_local', v_job.phone_local,
                'sequence_id', v_job.sequence_id,
                'step', v_job.step,
                'due_at', v_job.due_at,
                'claim_token', v_job.claim_token
            )
        );
        v_claimed := v_claimed + 1;
    END LOOP;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'claimed', v_claimed,
        'sent_today', v_sent_today,
        'daily_limit', p_daily_limit,
        'deliveries', v_deliveries
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_mark_followup_cloud_send_started(
    p_job_id uuid,
    p_claim_token uuid,
    p_template_name text,
    p_phone_number_id text,
    p_template_language text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_job public.kdj_followup_jobs%ROWTYPE;
    v_gate public.kdj_followup_delivery_gate%ROWTYPE;
    v_control public.kdj_system_controls%ROWTYPE;
    v_expected_template text;
BEGIN
    IF p_job_id IS NULL OR p_claim_token IS NULL
       OR p_phone_number_id IS NULL OR p_phone_number_id !~ '^[0-9]{5,30}$'
       OR p_template_language IS NULL OR p_template_language !~ '^[a-z]{2}(_[A-Z]{2})?$'
       OR p_template_name IS NULL
       OR length(pg_catalog.btrim(p_template_name)) NOT BETWEEN 1 AND 120
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FOLLOWUP_CLOUD_SEND_START';
    END IF;

    SELECT * INTO v_job
    FROM public.kdj_followup_jobs
    WHERE id = p_job_id;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'CLAIM_NOT_ACTIVE');
    END IF;

    -- Keep lock order consistent with inbound/consent and reply handlers: phone lock first, then row lock.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_job.phone_local, 0));

    SELECT * INTO v_job
    FROM public.kdj_followup_jobs
    WHERE id = p_job_id
    FOR UPDATE;

    IF NOT FOUND OR v_job.status <> 'PROCESSING'
       OR v_job.claim_token IS DISTINCT FROM p_claim_token
       OR v_job.lease_expires_at <= pg_catalog.now()
       OR v_job.send_started_at IS NOT NULL
    THEN
        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'CLAIM_NOT_ACTIVE');
    END IF;

    SELECT * INTO v_gate
    FROM public.kdj_followup_delivery_gate
    WHERE id = 1;

    v_expected_template := CASE v_job.step
        WHEN 1 THEN v_gate.approved_templates ->> 'H1'
        WHEN 2 THEN v_gate.approved_templates ->> 'H3'
        WHEN 3 THEN v_gate.approved_templates ->> 'H7'
        ELSE NULL
    END;

    IF NOT FOUND OR v_gate.delivery_enabled IS NOT TRUE
       OR v_gate.compliance_status <> 'APPROVED'
       OR v_gate.approved_channel <> 'WHATSAPP_CLOUD_API'
       OR p_phone_number_id IS DISTINCT FROM v_gate.approved_phone_number_id
       OR p_template_name IS DISTINCT FROM v_expected_template
       OR p_template_language IS DISTINCT FROM v_gate.approved_template_language
       OR v_gate.approved_template_language IS NULL
    THEN
        UPDATE public.kdj_followup_jobs
        SET status = 'CANCELLED',
            stop_reason = 'RELEASE_GATE_CHANGED',
            lease_expires_at = NULL,
            updated_at = pg_catalog.now()
        WHERE id = p_job_id;

        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'RELEASE_GATE_CHANGED');
    END IF;

    SELECT * INTO v_control
    FROM public.kdj_system_controls
    WHERE id = 1;

    IF NOT FOUND OR v_control.global_safe_mode IS TRUE
       OR EXISTS (
            SELECT 1
            FROM pg_catalog.unnest(COALESCE(v_control.paused_modules, ARRAY[]::text[])) AS u(module_name)
            WHERE pg_catalog.lower(pg_catalog.btrim(u.module_name))
                IN ('followup', 'followups', 'fu', 'bot', 'whatsapp')
       )
    THEN
        UPDATE public.kdj_followup_jobs
        SET status = 'CANCELLED',
            stop_reason = 'SYSTEM_SAFETY_PAUSED',
            lease_expires_at = NULL,
            updated_at = pg_catalog.now()
        WHERE id = p_job_id;

        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'SYSTEM_SAFETY_PAUSED');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.kdj_system_heartbeats h
        WHERE h.component = 'followup_cloud_api'
          AND h.status = 'OK'
          AND h.details ->> 'provider' = 'WHATSAPP_CLOUD_API'
          AND h.details ->> 'templates_configured' = 'true'
          AND h.details ->> 'webhook_configured' = 'true'
          AND h.details ->> 'phone_number_id' = v_gate.approved_phone_number_id
          AND h.details ->> 'template_h1' = v_gate.approved_templates ->> 'H1'
          AND h.details ->> 'template_h3' = v_gate.approved_templates ->> 'H3'
          AND h.details ->> 'template_h7' = v_gate.approved_templates ->> 'H7'
          AND h.details ->> 'template_language' = v_gate.approved_template_language
          AND h.observed_at >= pg_catalog.now() - interval '90 seconds'
    ) THEN
        UPDATE public.kdj_followup_jobs
        SET status = 'CANCELLED', stop_reason = 'FOLLOWUP_WORKER_HEARTBEAT_STALE',
            lease_expires_at = NULL, updated_at = pg_catalog.now()
        WHERE id = p_job_id;
        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'FOLLOWUP_CLOUD_WORKER_HEARTBEAT_STALE');
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.kdj_followup_profiles p
        JOIN public.kdj_lead_qualifications q ON q.phone_local = p.phone_local
        JOIN public.kdj_followup_conversation_state c ON c.phone_local = p.phone_local
        WHERE p.phone_local = v_job.phone_local
          AND p.sequence_id = v_job.sequence_id
          AND p.sequence_status = 'ACTIVE'
          AND p.consent_granted IS TRUE
          AND p.consent_text_version = 'KDJ-WA-FU-2.0'
          AND p.consented_at IS NOT NULL
          AND p.opted_out_at IS NULL
          AND p.admin_stopped_at IS NULL
          AND p.last_inbound_at <= pg_catalog.now() - interval '30 minutes'
          AND q.qualification_status = 'CONFIRMED'
          AND q.confirmed_category = 'DINGIN'
          AND q.confirmed_operational_status = 'NORMAL'
          AND c.conversation_status = 'IDLE'
          AND c.session_snapshot ->> 'state' = 'ai_mode'
          AND c.last_inbound_at >= p.last_inbound_at
          AND c.last_activity_at <= pg_catalog.now() - interval '30 minutes'
    )
    OR EXISTS (
        SELECT 1
        FROM public.pendaftar p
        WHERE p.no_wa = ANY(private.kdj_supported_phone_aliases(v_job.phone_local))
          AND (
              p.chat_handler = 'HUMAN'
              OR (COALESCE(pg_catalog.btrim(p.status_pendaftaran), '') <> ''
                  AND pg_catalog.lower(pg_catalog.btrim(p.status_pendaftaran)) NOT IN ('draft', 'leads baru', 'lead baru'))
              OR COALESCE(pg_catalog.btrim(p.nama_lengkap), '') <> ''
              OR COALESCE(pg_catalog.btrim(p.pilihan_kampus), '') <> ''
              OR COALESCE(pg_catalog.btrim(p.pilihan_jurusan), '') <> ''
              OR COALESCE(pg_catalog.btrim(p.no_paspor), '') <> ''
              OR COALESCE(pg_catalog.btrim(p.tempat_lahir), '') <> ''
              OR p.tanggal_lahir IS NOT NULL
              OR COALESCE(pg_catalog.btrim(p.alamat_lengkap), '') <> ''
              OR COALESCE(pg_catalog.btrim(p.asal_sekolah), '') <> ''
              OR p.tahun_lulus IS NOT NULL
              OR EXISTS (SELECT 1 FROM public.dokumen_pendaftar d WHERE d.pendaftar_id = p.id)
          )
    )
    OR EXISTS (
        SELECT 1
        FROM public.jadwal_konsultasi b
        WHERE b.no_wa IN (v_job.phone_local, '62' || pg_catalog.substr(v_job.phone_local, 2))
          AND b.status = 'Terjadwal'
          AND b.jadwal_pilihan >= pg_catalog.now()
    )
    THEN
        UPDATE public.kdj_followup_jobs
        SET status = 'CANCELLED',
            stop_reason = 'ELIGIBILITY_REVOKED_BEFORE_SEND',
            lease_expires_at = NULL,
            updated_at = pg_catalog.now()
        WHERE id = p_job_id;

        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'ELIGIBILITY_REVOKED_BEFORE_SEND');
    END IF;

    UPDATE public.kdj_followup_jobs
    SET send_started_at = pg_catalog.now(),
        template_name = p_template_name,
        template_language = v_gate.approved_template_language,
        updated_at = pg_catalog.now()
    WHERE id = p_job_id
    RETURNING * INTO v_job;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'job_id', v_job.id,
        'template_name', v_job.template_name,
        'template_language', v_job.template_language
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_finish_followup_cloud_job(
    p_job_id uuid,
    p_claim_token uuid,
    p_outcome text,
    p_error text DEFAULT NULL,
    p_provider_message_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_job public.kdj_followup_jobs%ROWTYPE;
    v_status text;
BEGIN
    IF p_job_id IS NULL OR p_claim_token IS NULL
       OR p_outcome IS NULL OR p_outcome NOT IN ('SENT', 'FAILED', 'UNKNOWN')
       OR (p_outcome = 'SENT' AND (p_provider_message_id IS NULL OR length(p_provider_message_id) NOT BETWEEN 1 AND 240))
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FOLLOWUP_CLOUD_FINISH';
    END IF;

    SELECT * INTO v_job
    FROM public.kdj_followup_jobs
    WHERE id = p_job_id;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'CLAIM_NOT_FOUND_OR_ALREADY_FINAL');
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_job.phone_local, 0));

    UPDATE public.kdj_followup_jobs
    SET status = p_outcome,
        sent_at = CASE WHEN p_outcome = 'SENT' THEN pg_catalog.now() ELSE NULL END,
        provider_message_id = CASE WHEN p_outcome = 'SENT' THEN p_provider_message_id ELSE NULL END,
        last_error = CASE WHEN p_error IS NULL THEN NULL ELSE pg_catalog.left(p_error, 1000) END,
        lease_expires_at = NULL,
        updated_at = pg_catalog.now()
    WHERE id = p_job_id
      AND claim_token = p_claim_token
      AND (
          status = 'PROCESSING'
          OR (status = 'CANCELLED' AND send_started_at IS NOT NULL)
          OR (status = 'UNKNOWN' AND send_started_at IS NOT NULL)
      )
    RETURNING * INTO v_job;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('success', false, 'reason', 'CLAIM_NOT_FOUND_OR_ALREADY_FINAL');
    END IF;

    IF p_outcome IN ('FAILED', 'UNKNOWN') THEN
        v_status := CASE WHEN p_outcome = 'FAILED' THEN 'DELIVERY_FAILED' ELSE 'DELIVERY_UNKNOWN' END;

        UPDATE public.kdj_followup_profiles
        SET sequence_status = 'STOPPED',
            stop_reason = v_status,
            updated_at = pg_catalog.now()
        WHERE phone_local = v_job.phone_local
          AND sequence_id = v_job.sequence_id;

        UPDATE public.kdj_followup_jobs
        SET status = 'CANCELLED',
            stop_reason = v_status,
            updated_at = pg_catalog.now()
        WHERE phone_local = v_job.phone_local
          AND sequence_id = v_job.sequence_id
          AND id <> v_job.id
          AND status IN ('HELD_COMPLIANCE', 'SCHEDULED', 'PROCESSING');
    ELSIF v_job.step = 3 THEN
        UPDATE public.kdj_followup_profiles
        SET sequence_status = 'COMPLETED',
            stop_reason = NULL,
            updated_at = pg_catalog.now()
        WHERE phone_local = v_job.phone_local
          AND sequence_id = v_job.sequence_id
          AND sequence_status = 'ACTIVE';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'job_id', v_job.id,
        'status', p_outcome,
        'provider_message_id', CASE WHEN p_outcome = 'SENT' THEN p_provider_message_id ELSE NULL END
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_record_followup_cloud_reply(
    p_phone_local text,
    p_provider_message_id text,
    p_message_preview text,
    p_is_opt_out boolean,
    p_received_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_event_id uuid;
    v_lead_rows integer := 0;
    v_received_at timestamptz := COALESCE(p_received_at, pg_catalog.now());
BEGIN
    IF p_phone_local IS NULL OR p_phone_local !~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'
       OR p_provider_message_id IS NULL OR length(pg_catalog.btrim(p_provider_message_id)) NOT BETWEEN 1 AND 240
       OR p_message_preview IS NULL OR length(p_message_preview) > 500
       OR p_is_opt_out IS NULL
       OR v_received_at > pg_catalog.now() + interval '5 minutes'
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FOLLOWUP_CLOUD_REPLY';
    END IF;

    -- Serialize inbound replies against the final pre-send eligibility check.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_phone_local, 0));

    IF NOT EXISTS (
        SELECT 1 FROM public.kdj_followup_profiles p
        WHERE p.phone_local = p_phone_local
    ) THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'ignored', true, 'reason', 'FOLLOWUP_PROFILE_NOT_FOUND');
    END IF;

    INSERT INTO public.kdj_followup_cloud_reply_events(
        provider_message_id, phone_local, message_preview, is_opt_out, received_at
    ) VALUES (
        p_provider_message_id, p_phone_local, pg_catalog.left(pg_catalog.btrim(p_message_preview), 500), p_is_opt_out, v_received_at
    )
    ON CONFLICT (provider_message_id) DO NOTHING
    RETURNING id INTO v_event_id;

    IF v_event_id IS NULL THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'duplicate', true, 'notified', false);
    END IF;

    IF p_is_opt_out THEN
        PERFORM public.kdj_set_followup_consent(
            p_phone_local,
            false,
            'WHATSAPP',
            'KDJ-WA-OPT-OUT-2.0',
            'Penerima meminta penghentian pesan tindak lanjut melalui WhatsApp.',
            pg_catalog.jsonb_build_object(
                'channel', 'WHATSAPP_CLOUD_API',
                'provider_message_id', p_provider_message_id,
                'received_at', v_received_at
            )
        );
    ELSE
        UPDATE public.kdj_followup_profiles
        SET sequence_status = 'STOPPED',
            stop_reason = 'CUSTOMER_REPLIED',
            updated_at = pg_catalog.now()
        WHERE phone_local = p_phone_local
          AND admin_stopped_at IS NULL
          AND opted_out_at IS NULL;

        UPDATE public.kdj_followup_jobs
        SET status = 'CANCELLED',
            stop_reason = 'CUSTOMER_REPLIED',
            updated_at = pg_catalog.now()
        WHERE phone_local = p_phone_local
          AND status IN ('HELD_COMPLIANCE', 'SCHEDULED', 'PROCESSING');

        INSERT INTO public.kdj_followup_conversation_state(
            phone_local, conversation_status, session_snapshot,
            last_inbound_at, last_inbound_message_id, last_activity_at, updated_at
        ) VALUES (
            p_phone_local, 'HUMAN',
            pg_catalog.jsonb_build_object('state', 'human_handover', 'channel', 'WHATSAPP_CLOUD_API'),
            v_received_at, p_provider_message_id, v_received_at, pg_catalog.now()
        )
        ON CONFLICT (phone_local) DO UPDATE SET
            conversation_status = 'HUMAN',
            session_snapshot = EXCLUDED.session_snapshot,
            last_inbound_at = EXCLUDED.last_inbound_at,
            last_inbound_message_id = EXCLUDED.last_inbound_message_id,
            last_activity_at = EXCLUDED.last_activity_at,
            updated_at = pg_catalog.now();

        UPDATE public.pendaftar
        SET chat_handler = 'HUMAN',
            last_message = pg_catalog.left(pg_catalog.btrim(p_message_preview), 500),
            last_reply = '(Follow Up Cloud API - menunggu Admin Human)',
            updated_at = pg_catalog.now()
        WHERE no_wa = ANY(private.kdj_supported_phone_aliases(p_phone_local));
        GET DIAGNOSTICS v_lead_rows = ROW_COUNT;

        IF v_lead_rows = 0 THEN
            INSERT INTO public.pendaftar(
                no_wa, last_message, last_reply, chat_handler, updated_at
            ) VALUES (
                p_phone_local,
                pg_catalog.left(pg_catalog.btrim(p_message_preview), 500),
                '(Follow Up Cloud API - menunggu Admin Human)',
                'HUMAN',
                pg_catalog.now()
            ) ON CONFLICT (no_wa) DO UPDATE SET
                last_message = EXCLUDED.last_message,
                last_reply = EXCLUDED.last_reply,
                chat_handler = 'HUMAN',
                updated_at = pg_catalog.now();
        END IF;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'duplicate', false,
        'event_id', v_event_id,
        'opted_out', p_is_opt_out,
        'action', CASE WHEN p_is_opt_out THEN 'CONSENT_WITHDRAWN' ELSE 'CUSTOMER_REPLIED_HUMAN_HANDOVER' END
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_set_followup_delivery_gate(
    p_actor_admin_id uuid,
    p_enable boolean,
    p_phone_number_id text DEFAULT NULL,
    p_templates jsonb DEFAULT '{}'::jsonb,
    p_template_language text DEFAULT NULL,
    p_review_reference text DEFAULT NULL,
    p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_gate public.kdj_followup_delivery_gate%ROWTYPE;
    v_action text;
    v_new_snapshot jsonb;
BEGIN
    IF p_actor_admin_id IS NULL OR p_enable IS NULL
       OR p_reason IS NULL OR length(pg_catalog.btrim(p_reason)) NOT BETWEEN 5 AND 500
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FOLLOWUP_GATE_CHANGE';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND role = 'Super Admin'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'FOLLOWUP_GATE_SUPER_ADMIN_REQUIRED';
    END IF;

    SELECT * INTO v_gate
    FROM public.kdj_followup_delivery_gate
    WHERE id = 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'FOLLOWUP_GATE_ROW_MISSING';
    END IF;

    v_action := CASE WHEN p_enable THEN 'APPROVE' ELSE 'BLOCK' END;

    IF p_enable THEN
        IF p_phone_number_id IS NULL OR p_phone_number_id !~ '^[0-9]{5,30}$'
           OR pg_catalog.jsonb_typeof(COALESCE(p_templates, '{}'::jsonb)) <> 'object'
           OR length(pg_catalog.btrim(COALESCE(p_templates ->> 'H1', ''))) NOT BETWEEN 1 AND 120
           OR length(pg_catalog.btrim(COALESCE(p_templates ->> 'H3', ''))) NOT BETWEEN 1 AND 120
           OR length(pg_catalog.btrim(COALESCE(p_templates ->> 'H7', ''))) NOT BETWEEN 1 AND 120
           OR p_template_language IS NULL OR p_template_language !~ '^[a-z]{2}(_[A-Z]{2})?$'
           OR p_templates ->> 'H1' !~ '^[a-z0-9_]{1,120}$'
           OR p_templates ->> 'H3' !~ '^[a-z0-9_]{1,120}$'
           OR p_templates ->> 'H7' !~ '^[a-z0-9_]{1,120}$'
           OR p_review_reference IS NULL OR length(pg_catalog.btrim(p_review_reference)) NOT BETWEEN 8 AND 300
           OR NOT EXISTS (
                SELECT 1 FROM public.kdj_system_heartbeats h
                WHERE h.component = 'followup_cloud_api'
                  AND h.status = 'OK'
                  AND h.details ->> 'provider' = 'WHATSAPP_CLOUD_API'
                  AND h.details ->> 'templates_configured' = 'true'
                  AND h.details ->> 'webhook_configured' = 'true'
                  AND h.details ->> 'phone_number_id' = p_phone_number_id
                  AND h.details ->> 'template_h1' = p_templates ->> 'H1'
                  AND h.details ->> 'template_h3' = p_templates ->> 'H3'
                  AND h.details ->> 'template_h7' = p_templates ->> 'H7'
                  AND h.details ->> 'template_language' = p_template_language
                  AND h.observed_at >= pg_catalog.now() - interval '90 seconds'
           )
        THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'FOLLOWUP_GATE_APPROVAL_DETAILS_REQUIRED';
        END IF;

        UPDATE public.kdj_followup_delivery_gate
        SET delivery_enabled = true,
            compliance_status = 'APPROVED',
            approved_channel = 'WHATSAPP_CLOUD_API',
            approved_phone_number_id = p_phone_number_id,
            approved_templates = p_templates,
            approved_template_language = p_template_language,
            approved_by = p_actor_admin_id,
            approved_at = pg_catalog.now(),
            review_reference = pg_catalog.btrim(p_review_reference),
            updated_at = pg_catalog.now()
        WHERE id = 1;
    ELSE
        UPDATE public.kdj_followup_delivery_gate
        SET delivery_enabled = false,
            compliance_status = 'BLOCKED',
            approved_channel = NULL,
            approved_phone_number_id = NULL,
            approved_templates = '{}'::jsonb,
            approved_template_language = NULL,
            approved_by = NULL,
            approved_at = NULL,
            review_reference = NULL,
            updated_at = pg_catalog.now()
        WHERE id = 1;

        UPDATE public.kdj_followup_jobs
        SET status = 'CANCELLED',
            stop_reason = 'DELIVERY_GATE_BLOCKED',
            lease_expires_at = NULL,
            updated_at = pg_catalog.now()
        WHERE status IN ('HELD_COMPLIANCE', 'SCHEDULED', 'PROCESSING');

        UPDATE public.kdj_followup_profiles
        SET sequence_status = 'STOPPED',
            stop_reason = 'DELIVERY_GATE_BLOCKED',
            updated_at = pg_catalog.now()
        WHERE sequence_status = 'ACTIVE';
    END IF;

    SELECT pg_catalog.jsonb_build_object(
        'delivery_enabled', delivery_enabled,
        'compliance_status', compliance_status,
        'approved_channel', approved_channel,
        'approved_phone_number_id', approved_phone_number_id,
        'approved_templates', approved_templates,
        'approved_template_language', approved_template_language,
        'approved_by', approved_by,
        'approved_at', approved_at,
        'review_reference', review_reference
    ) INTO v_new_snapshot
    FROM public.kdj_followup_delivery_gate
    WHERE id = 1;

    INSERT INTO public.kdj_followup_delivery_gate_events(
        actor_admin_id, action, reason, previous_snapshot, new_snapshot
    ) VALUES (
        p_actor_admin_id,
        v_action,
        pg_catalog.btrim(p_reason),
        pg_catalog.jsonb_build_object(
            'delivery_enabled', v_gate.delivery_enabled,
            'compliance_status', v_gate.compliance_status,
            'approved_channel', v_gate.approved_channel,
            'approved_phone_number_id', v_gate.approved_phone_number_id,
            'approved_templates', v_gate.approved_templates,
            'approved_template_language', v_gate.approved_template_language,
            'approved_by', v_gate.approved_by,
            'approved_at', v_gate.approved_at,
            'review_reference', v_gate.review_reference
        ),
        v_new_snapshot
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'action', v_action,
        'delivery_enabled', p_enable,
        'gate', v_new_snapshot
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_claim_followup_consent_prompt(
    p_phone_local text,
    p_lease_seconds integer DEFAULT 300
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_profile public.kdj_followup_profiles%ROWTYPE;
BEGIN
    IF p_phone_local IS NULL
       OR p_phone_local !~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'
       OR p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 900
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FOLLOWUP_CONSENT_PROMPT_CLAIM';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_phone_local, 0));

    SELECT * INTO v_profile
    FROM public.kdj_followup_profiles
    WHERE phone_local = p_phone_local
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'claimed', false, 'reason', 'PROFILE_NOT_FOUND');
    END IF;

    IF v_profile.sequence_status <> 'AWAITING_CONSENT'
       OR v_profile.consent_granted IS TRUE
       OR v_profile.opted_out_at IS NOT NULL
       OR v_profile.admin_stopped_at IS NOT NULL
       OR v_profile.consent_prompted_at IS NOT NULL
       OR (
            v_profile.consent_prompt_claimed_at IS NOT NULL
            AND v_profile.consent_prompt_claimed_at > pg_catalog.now() - pg_catalog.make_interval(secs => p_lease_seconds)
       )
    THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'claimed', false, 'reason', 'PROMPT_NOT_ELIGIBLE');
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.pendaftar p
        WHERE p.no_wa = ANY(private.kdj_supported_phone_aliases(p_phone_local))
          AND (
              p.chat_handler = 'HUMAN'
              OR (COALESCE(pg_catalog.btrim(p.status_pendaftaran), '') <> ''
                  AND pg_catalog.lower(pg_catalog.btrim(p.status_pendaftaran)) NOT IN ('draft', 'leads baru', 'lead baru'))
              OR COALESCE(pg_catalog.btrim(p.nama_lengkap), '') <> ''
              OR COALESCE(pg_catalog.btrim(p.pilihan_kampus), '') <> ''
              OR COALESCE(pg_catalog.btrim(p.pilihan_jurusan), '') <> ''
              OR COALESCE(pg_catalog.btrim(p.no_paspor), '') <> ''
              OR COALESCE(pg_catalog.btrim(p.tempat_lahir), '') <> ''
              OR p.tanggal_lahir IS NOT NULL
              OR COALESCE(pg_catalog.btrim(p.alamat_lengkap), '') <> ''
              OR COALESCE(pg_catalog.btrim(p.asal_sekolah), '') <> ''
              OR p.tahun_lulus IS NOT NULL
              OR EXISTS (SELECT 1 FROM public.dokumen_pendaftar d WHERE d.pendaftar_id = p.id)
          )
    ) OR EXISTS (
        SELECT 1
        FROM public.jadwal_konsultasi b
        WHERE b.no_wa IN (p_phone_local, '62' || pg_catalog.substr(p_phone_local, 2))
          AND b.status = 'Terjadwal'
          AND b.jadwal_pilihan >= pg_catalog.now()
    ) THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'claimed', false, 'reason', 'HUMAN_REGISTRATION_OR_BOOKING');
    END IF;

    UPDATE public.kdj_followup_profiles
    SET consent_prompt_claimed_at = pg_catalog.now(),
        consent_prompt_version = 'KDJ-WA-FU-2.0',
        updated_at = pg_catalog.now()
    WHERE phone_local = p_phone_local;

    RETURN pg_catalog.jsonb_build_object('success', true, 'claimed', true, 'text_version', 'KDJ-WA-FU-2.0');
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_finish_followup_consent_prompt(
    p_phone_local text,
    p_sent boolean,
    p_message_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_rows integer;
BEGIN
    IF p_phone_local IS NULL
       OR p_phone_local !~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'
       OR p_sent IS NULL
       OR (p_message_id IS NOT NULL AND length(p_message_id) > 200)
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FOLLOWUP_CONSENT_PROMPT_FINISH';
    END IF;

    UPDATE public.kdj_followup_profiles
    SET consent_prompted_at = CASE WHEN p_sent THEN pg_catalog.now() ELSE consent_prompted_at END,
        consent_prompt_message_id = CASE WHEN p_sent THEN p_message_id ELSE consent_prompt_message_id END,
        consent_prompt_claimed_at = NULL,
        updated_at = pg_catalog.now()
    WHERE phone_local = p_phone_local
      AND consent_prompt_version = 'KDJ-WA-FU-2.0'
      AND consent_prompt_claimed_at IS NOT NULL
      AND consent_prompted_at IS NULL;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    RETURN pg_catalog.jsonb_build_object('success', true, 'updated', v_rows = 1, 'sent', p_sent);
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_claim_followup_cloud_jobs(text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_mark_followup_cloud_send_started(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_finish_followup_cloud_job(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_claim_followup_consent_prompt(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_finish_followup_consent_prompt(text, boolean, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_record_followup_cloud_reply(text, text, text, boolean, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_set_followup_delivery_gate(uuid, boolean, text, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_claim_followup_cloud_jobs(text, integer, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_mark_followup_cloud_send_started(uuid, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_finish_followup_cloud_job(uuid, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_claim_followup_consent_prompt(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_finish_followup_consent_prompt(text, boolean, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_record_followup_cloud_reply(text, text, text, boolean, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_set_followup_delivery_gate(uuid, boolean, text, jsonb, text, text, text) TO service_role;

-- Explicitly preserve the closed release gate during this change.
UPDATE public.kdj_followup_delivery_gate
SET delivery_enabled = false,
    compliance_status = 'BLOCKED',
    approved_channel = NULL,
    approved_by = NULL,
    approved_at = NULL,
    review_reference = NULL,
    approved_templates = '{}'::jsonb,
    approved_template_language = NULL,
    approved_phone_number_id = NULL,
    updated_at = pg_catalog.now()
WHERE id = 1;

COMMIT;