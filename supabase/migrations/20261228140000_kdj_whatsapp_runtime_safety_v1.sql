-- D-05a: WhatsApp inbound runtime safety, durable provider-event deduplication,
-- explicit conversation pause state, first-write lead source, and outbound safety control.
-- Additive only. Existing FU Cloud API dispatch functions and booking schemas are untouched.
BEGIN;

-- 1) Expand the existing chat-handler CHECK without changing existing rows/default.
DO $chat_handler_guard$
DECLARE
    v_constraint_name text;
    v_count integer;
BEGIN
    SELECT pg_catalog.count(*), pg_catalog.min(c.conname::text)
    INTO v_count, v_constraint_name
    FROM pg_catalog.pg_constraint c
    JOIN LATERAL pg_catalog.unnest(c.conkey) AS k(attnum) ON true
    JOIN pg_catalog.pg_attribute a
      ON a.attrelid = c.conrelid AND a.attnum = k.attnum
    WHERE c.conrelid = 'public.pendaftar'::pg_catalog.regclass
      AND c.contype = 'c'
      AND a.attname = 'chat_handler'
      AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%BOT%'
      AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%HUMAN%';

    IF v_count <> 1 OR v_constraint_name IS NULL THEN
        RAISE EXCEPTION 'D-05a guard: expected exactly one chat_handler CHECK containing BOT and HUMAN; found %', v_count;
    END IF;

    IF pg_catalog.pg_get_constraintdef(
        (SELECT oid FROM pg_catalog.pg_constraint
         WHERE conrelid = 'public.pendaftar'::pg_catalog.regclass
           AND conname = v_constraint_name)
    ) LIKE '%PAUSED%' THEN
        RAISE EXCEPTION 'D-05a guard: chat_handler CHECK already contains PAUSED; inspect migration history before proceeding.';
    END IF;

    EXECUTE pg_catalog.format('ALTER TABLE public.pendaftar DROP CONSTRAINT %I', v_constraint_name);
END;
$chat_handler_guard$;

ALTER TABLE public.pendaftar
    ADD CONSTRAINT pendaftar_chat_handler_d05a_check
    CHECK (chat_handler IN ('BOT', 'HUMAN', 'PAUSED'));

ALTER TABLE public.pendaftar
    ALTER COLUMN chat_handler SET DEFAULT 'BOT';

-- 2) First-touch attribution. Existing lead_source values are never overwritten.
ALTER TABLE public.pendaftar
    ADD COLUMN IF NOT EXISTS lead_source text;

-- 3) Add the separate outbound stop control while preserving legacy controls.
ALTER TABLE public.kdj_system_controls
    ADD COLUMN IF NOT EXISTS safe_mode_outbound boolean NOT NULL DEFAULT false;

UPDATE public.kdj_system_controls
SET safe_mode_outbound = false
WHERE safe_mode_outbound IS NULL;

-- 4) Durable provider-event ledger. One provider event can be claimed once per channel.
CREATE TABLE public.kdj_whatsapp_inbound_events (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    channel text NOT NULL CHECK (channel IN ('WWEB', 'CLOUD')),
    provider_message_id text NOT NULL
        CHECK (pg_catalog.length(pg_catalog.btrim(provider_message_id)) BETWEEN 1 AND 200),
    sender_key text NOT NULL
        CHECK (pg_catalog.length(pg_catalog.btrim(sender_key)) BETWEEN 1 AND 160),
    message_type text NOT NULL
        CHECK (pg_catalog.length(pg_catalog.btrim(message_type)) BETWEEN 1 AND 40),
    status text NOT NULL DEFAULT 'RECEIVED'
        CHECK (status IN ('RECEIVED', 'PROCESSING', 'COMPLETED', 'IGNORED', 'EXPIRED_STALE', 'FAILED', 'UNKNOWN')),
    received_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    processed_at timestamptz,
    correlation_id text NOT NULL DEFAULT pg_catalog.gen_random_uuid()::text
        CHECK (pg_catalog.length(correlation_id) BETWEEN 1 AND 200),
    error_code text
        CHECK (error_code IS NULL OR pg_catalog.length(error_code) <= 120),
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT kdj_whatsapp_inbound_provider_event_unique
        UNIQUE (channel, provider_message_id),
    CONSTRAINT kdj_whatsapp_inbound_processed_at_check
        CHECK (
            (status IN ('RECEIVED', 'PROCESSING') AND processed_at IS NULL)
            OR
            (status IN ('COMPLETED', 'IGNORED', 'EXPIRED_STALE', 'FAILED', 'UNKNOWN') AND processed_at IS NOT NULL)
        )
);

CREATE INDEX kdj_whatsapp_inbound_status_received_idx
    ON public.kdj_whatsapp_inbound_events(status, received_at);

ALTER TABLE public.kdj_whatsapp_inbound_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_whatsapp_inbound_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.kdj_whatsapp_inbound_events TO service_role;

-- Admin control changes are append-only. The table contains no message body or customer text.
CREATE TABLE public.kdj_system_control_events (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    actor_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
    previous_snapshot jsonb NOT NULL,
    new_snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX kdj_system_control_events_created_idx
    ON public.kdj_system_control_events(created_at DESC);

ALTER TABLE public.kdj_system_control_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_system_control_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.kdj_system_control_events TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_prevent_system_control_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SYSTEM_CONTROL_EVENT_APPEND_ONLY';
END;
$function$;

CREATE TRIGGER trg_kdj_system_control_events_append_only
BEFORE UPDATE OR DELETE ON public.kdj_system_control_events
FOR EACH ROW EXECUTE FUNCTION public.kdj_prevent_system_control_event_mutation();

REVOKE ALL ON FUNCTION public.kdj_prevent_system_control_event_mutation() FROM PUBLIC, anon, authenticated, service_role;

-- 5) Atomically create a durable inbound event or return the existing provider event.
CREATE OR REPLACE FUNCTION public.kdj_claim_whatsapp_inbound_event(
    p_channel text,
    p_provider_message_id text,
    p_sender_key text,
    p_message_type text,
    p_correlation_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_row public.kdj_whatsapp_inbound_events%ROWTYPE;
BEGIN
    IF p_channel IS NULL OR p_channel NOT IN ('WWEB', 'CLOUD')
       OR p_provider_message_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_provider_message_id)) NOT BETWEEN 1 AND 200
       OR p_sender_key IS NULL OR pg_catalog.length(pg_catalog.btrim(p_sender_key)) NOT BETWEEN 1 AND 160
       OR p_message_type IS NULL OR pg_catalog.length(pg_catalog.btrim(p_message_type)) NOT BETWEEN 1 AND 40
       OR (p_correlation_id IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_correlation_id)) NOT BETWEEN 1 AND 200)
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_WHATSAPP_INBOUND_EVENT';
    END IF;

    INSERT INTO public.kdj_whatsapp_inbound_events(
        channel, provider_message_id, sender_key, message_type, correlation_id
    )
    VALUES (
        p_channel, pg_catalog.btrim(p_provider_message_id), pg_catalog.btrim(p_sender_key),
        pg_catalog.btrim(p_message_type),
        COALESCE(NULLIF(pg_catalog.btrim(p_correlation_id), ''), pg_catalog.gen_random_uuid()::text)
    )
    ON CONFLICT (channel, provider_message_id) DO NOTHING
    RETURNING * INTO v_row;

    IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'claimed', true, 'duplicate', false,
            'event_id', v_row.id, 'status', v_row.status, 'correlation_id', v_row.correlation_id
        );
    END IF;

    SELECT * INTO v_row
    FROM public.kdj_whatsapp_inbound_events
    WHERE channel = p_channel
      AND provider_message_id = pg_catalog.btrim(p_provider_message_id);

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'WHATSAPP_INBOUND_DEDUP_RECONCILIATION_REQUIRED';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'claimed', false, 'duplicate', true,
        'event_id', v_row.id, 'status', v_row.status, 'correlation_id', v_row.correlation_id
    );
END;
$function$;

-- 6) Only forward state transitions are accepted. Terminal events cannot be replayed.
CREATE OR REPLACE FUNCTION public.kdj_update_whatsapp_inbound_event(
    p_event_id uuid,
    p_status text,
    p_error_code text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_row public.kdj_whatsapp_inbound_events%ROWTYPE;
BEGIN
    IF p_event_id IS NULL
       OR p_status IS NULL
       OR p_status NOT IN ('PROCESSING', 'COMPLETED', 'IGNORED', 'EXPIRED_STALE', 'FAILED', 'UNKNOWN')
       OR (p_error_code IS NOT NULL AND pg_catalog.length(p_error_code) > 120)
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_WHATSAPP_INBOUND_EVENT_TRANSITION';
    END IF;

    UPDATE public.kdj_whatsapp_inbound_events
    SET status = p_status,
        error_code = NULLIF(pg_catalog.btrim(p_error_code), ''),
        processed_at = CASE
            WHEN p_status IN ('COMPLETED', 'IGNORED', 'EXPIRED_STALE', 'FAILED', 'UNKNOWN')
                THEN pg_catalog.now()
            ELSE NULL
        END,
        updated_at = pg_catalog.now()
    WHERE id = p_event_id
      AND status IN ('RECEIVED', 'PROCESSING')
      AND (
          (status = 'RECEIVED' AND p_status IN ('PROCESSING', 'COMPLETED', 'IGNORED', 'EXPIRED_STALE', 'FAILED', 'UNKNOWN'))
          OR
          (status = 'PROCESSING' AND p_status IN ('COMPLETED', 'IGNORED', 'EXPIRED_STALE', 'FAILED', 'UNKNOWN'))
      )
    RETURNING * INTO v_row;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('success', false, 'updated', false, 'reason', 'EVENT_NOT_FOUND_OR_TERMINAL');
    END IF;

    RETURN pg_catalog.jsonb_build_object('success', true, 'updated', true, 'status', v_row.status);
END;
$function$;

-- 7) Startup recovery never replays. RECEIVED becomes EXPIRED_STALE; PROCESSING becomes UNKNOWN.
CREATE OR REPLACE FUNCTION public.kdj_mark_stale_whatsapp_inbound_events(
    p_ttl_seconds integer DEFAULT 300
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_expired integer := 0;
    v_unknown integer := 0;
BEGIN
    IF p_ttl_seconds IS NULL OR p_ttl_seconds < 60 OR p_ttl_seconds > 86400 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_WHATSAPP_INBOUND_STALE_TTL';
    END IF;

    WITH changed AS (
        UPDATE public.kdj_whatsapp_inbound_events
        SET status = CASE WHEN status = 'RECEIVED' THEN 'EXPIRED_STALE' ELSE 'UNKNOWN' END,
            error_code = CASE WHEN status = 'RECEIVED' THEN 'STARTUP_STALE_RECEIVED' ELSE 'STARTUP_STALE_PROCESSING' END,
            processed_at = pg_catalog.now(),
            updated_at = pg_catalog.now()
        WHERE status IN ('RECEIVED', 'PROCESSING')
          AND received_at < pg_catalog.now() - pg_catalog.make_interval(secs => p_ttl_seconds)
        RETURNING status
    )
    SELECT
        pg_catalog.count(*) FILTER (WHERE status = 'EXPIRED_STALE')::integer,
        pg_catalog.count(*) FILTER (WHERE status = 'UNKNOWN')::integer
    INTO v_expired, v_unknown
    FROM changed;

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'expired_stale', COALESCE(v_expired, 0),
        'unknown', COALESCE(v_unknown, 0), 'replayed', 0
    );
END;
$function$;

-- 8) First-write attribution helper. On conflict it never changes chat_handler.
CREATE OR REPLACE FUNCTION public.kdj_set_pendaftar_lead_source_if_null(
    p_no_wa text,
    p_lead_source text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_row public.pendaftar%ROWTYPE;
BEGIN
    IF p_no_wa IS NULL OR p_no_wa !~ '^([0-9]{8,15})$'
       OR p_lead_source IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_lead_source)) NOT BETWEEN 1 AND 80
       OR p_lead_source !~ '^[A-Za-z0-9:_-]+$'
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PENDAFTAR_LEAD_SOURCE';
    END IF;

    INSERT INTO public.pendaftar(no_wa, lead_source)
    VALUES (p_no_wa, pg_catalog.btrim(p_lead_source))
    ON CONFLICT (no_wa) DO UPDATE
    SET lead_source = COALESCE(public.pendaftar.lead_source, EXCLUDED.lead_source),
        updated_at = CASE
            WHEN public.pendaftar.lead_source IS NULL THEN pg_catalog.now()
            ELSE public.pendaftar.updated_at
        END
    RETURNING * INTO v_row;

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'lead_source', v_row.lead_source, 'chat_handler', v_row.chat_handler
    );
END;
$function$;

-- 9) Runtime reads use one small RPC so the Bot can cache a single authoritative snapshot.
CREATE OR REPLACE FUNCTION public.kdj_get_whatsapp_runtime_controls()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT pg_catalog.jsonb_build_object(
        'global_safe_mode', c.global_safe_mode,
        'safe_mode_outbound', c.safe_mode_outbound,
        'paused_modules', COALESCE(c.paused_modules, ARRAY[]::text[]),
        'updated_at', c.updated_at
    )
    FROM public.kdj_system_controls c
    WHERE c.id = 1
$function$;

-- 10) Super Admin-only atomic update with an append-only before/after audit event.
CREATE OR REPLACE FUNCTION public.kdj_admin_update_system_controls(
    p_global_safe_mode boolean,
    p_safe_mode_outbound boolean,
    p_paused_modules text[],
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_before public.kdj_system_controls%ROWTYPE;
    v_after public.kdj_system_controls%ROWTYPE;
BEGIN
    IF p_actor_admin_id IS NULL OR p_global_safe_mode IS NULL OR p_safe_mode_outbound IS NULL
       OR p_paused_modules IS NULL
       OR pg_catalog.cardinality(p_paused_modules) > 40
       OR EXISTS (
            SELECT 1 FROM pg_catalog.unnest(p_paused_modules) AS m(value)
            WHERE value IS NULL OR pg_catalog.length(pg_catalog.btrim(value)) NOT BETWEEN 1 AND 80
       )
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_SYSTEM_CONTROL_PAYLOAD';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND role = 'Super Admin'
      AND is_active IS TRUE
      AND COALESCE(disabled_at, 'infinity'::timestamptz) = 'infinity'::timestamptz
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SYSTEM_CONTROL_SUPER_ADMIN_REQUIRED';
    END IF;

    SELECT * INTO v_before
    FROM public.kdj_system_controls
    WHERE id = 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'SYSTEM_CONTROL_ROW_NOT_FOUND';
    END IF;

    UPDATE public.kdj_system_controls
    SET global_safe_mode = p_global_safe_mode,
        safe_mode_outbound = p_safe_mode_outbound,
        paused_modules = ARRAY(
            SELECT DISTINCT pg_catalog.btrim(m.value)
            FROM pg_catalog.unnest(p_paused_modules) AS m(value)
            ORDER BY pg_catalog.btrim(m.value)
        ),
        updated_by = p_actor_admin_id,
        updated_at = pg_catalog.now()
    WHERE id = 1
    RETURNING * INTO v_after;

    INSERT INTO public.kdj_system_control_events(actor_admin_id, previous_snapshot, new_snapshot)
    VALUES (
        p_actor_admin_id,
        pg_catalog.jsonb_build_object(
            'global_safe_mode', v_before.global_safe_mode,
            'safe_mode_outbound', v_before.safe_mode_outbound,
            'paused_modules', v_before.paused_modules
        ),
        pg_catalog.jsonb_build_object(
            'global_safe_mode', v_after.global_safe_mode,
            'safe_mode_outbound', v_after.safe_mode_outbound,
            'paused_modules', v_after.paused_modules
        )
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'global_safe_mode', v_after.global_safe_mode,
        'safe_mode_outbound', v_after.safe_mode_outbound,
        'paused_modules', v_after.paused_modules, 'updated_at', v_after.updated_at
    );
END;
$function$;

-- Explicit owner and strict execution ACLs for every SECURITY DEFINER RPC.
ALTER FUNCTION public.kdj_prevent_system_control_event_mutation() OWNER TO postgres;
ALTER FUNCTION public.kdj_claim_whatsapp_inbound_event(text, text, text, text, text) OWNER TO postgres;
ALTER FUNCTION public.kdj_update_whatsapp_inbound_event(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION public.kdj_mark_stale_whatsapp_inbound_events(integer) OWNER TO postgres;
ALTER FUNCTION public.kdj_set_pendaftar_lead_source_if_null(text, text) OWNER TO postgres;
ALTER FUNCTION public.kdj_get_whatsapp_runtime_controls() OWNER TO postgres;
ALTER FUNCTION public.kdj_admin_update_system_controls(boolean, boolean, text[], uuid) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.kdj_claim_whatsapp_inbound_event(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_update_whatsapp_inbound_event(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_mark_stale_whatsapp_inbound_events(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_set_pendaftar_lead_source_if_null(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_get_whatsapp_runtime_controls() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_update_system_controls(boolean, boolean, text[], uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_claim_whatsapp_inbound_event(text, text, text, text, text) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_update_whatsapp_inbound_event(uuid, text, text) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_mark_stale_whatsapp_inbound_events(integer) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_set_pendaftar_lead_source_if_null(text, text) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_get_whatsapp_runtime_controls() TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_update_system_controls(boolean, boolean, text[], uuid) TO service_role;

COMMIT;
