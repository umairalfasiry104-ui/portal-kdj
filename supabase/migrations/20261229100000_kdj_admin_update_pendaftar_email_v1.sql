-- KDJ admin-managed applicant email binding and immutable audit history.
-- Email values stay only on pendaftar / OTP auth; the audit stores SHA-256 hashes.
BEGIN;

CREATE TABLE public.kdj_pendaftar_email_change_events (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    pendaftar_id uuid NOT NULL
        REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    changed_by_admin_id uuid NOT NULL
        REFERENCES public.admins(id) ON DELETE RESTRICT,
    old_email_hash text
        CONSTRAINT kdj_pendaftar_email_change_old_hash_check
        CHECK (old_email_hash IS NULL OR old_email_hash ~ '^[0-9a-f]{64}$'),
    new_email_hash text NOT NULL
        CONSTRAINT kdj_pendaftar_email_change_new_hash_check
        CHECK (new_email_hash ~ '^[0-9a-f]{64}$'),
    had_previous_email boolean NOT NULL,
    reason text NOT NULL
        CONSTRAINT kdj_pendaftar_email_change_reason_check
        CHECK (pg_catalog.length(pg_catalog.btrim(reason)) BETWEEN 5 AND 500),
    invalidated_otp_count integer NOT NULL DEFAULT 0
        CONSTRAINT kdj_pendaftar_email_change_otp_count_check
        CHECK (invalidated_otp_count >= 0),
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.kdj_pendaftar_email_change_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_pendaftar_email_change_events
    FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.kdj_reject_pendaftar_email_change_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '55000',
        MESSAGE = 'PENDAFTAR_EMAIL_CHANGE_AUDIT_APPEND_ONLY';
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_reject_pendaftar_email_change_event_mutation()
    FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS kdj_pendaftar_email_change_events_immutable
    ON public.kdj_pendaftar_email_change_events;

CREATE TRIGGER kdj_pendaftar_email_change_events_immutable
BEFORE UPDATE OR DELETE ON public.kdj_pendaftar_email_change_events
FOR EACH ROW
EXECUTE FUNCTION public.kdj_reject_pendaftar_email_change_event_mutation();

CREATE OR REPLACE FUNCTION public.kdj_admin_update_pendaftar_email(
    p_pendaftar_id uuid,
    p_new_email text,
    p_reason text,
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_pendaftar public.pendaftar%ROWTYPE;
    v_new_email text;
    v_old_email text;
    v_new_email_hash text;
    v_old_email_hash text;
    v_invalidated_otp_count integer := 0;
BEGIN
    IF p_pendaftar_id IS NULL
       OR p_actor_admin_id IS NULL
       OR p_reason IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 5 AND 500 THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'INVALID_ADMIN_EMAIL_CHANGE';
    END IF;

    v_new_email := pg_catalog.lower(pg_catalog.btrim(p_new_email));
    IF v_new_email IS NULL
       OR pg_catalog.length(v_new_email) NOT BETWEEN 3 AND 254
       OR v_new_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'INVALID_ADMIN_EMAIL_ADDRESS';
    END IF;

    SELECT *
    INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role = 'Super Admin'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501',
            MESSAGE = 'ADMIN_EMAIL_CHANGE_SUPER_ADMIN_REQUIRED';
    END IF;

    SELECT *
    INTO v_pendaftar
    FROM public.pendaftar
    WHERE id = p_pendaftar_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;

    v_old_email := v_pendaftar.email;
    IF v_old_email IS NOT DISTINCT FROM v_new_email THEN
        RETURN pg_catalog.jsonb_build_object(
            'status', 'NOOP',
            'invalidated_otp_count', 0
        );
    END IF;

    v_new_email_hash := pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_new_email, 'UTF8')),
        'hex'
    );
    IF v_old_email IS NOT NULL THEN
        v_old_email_hash := pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(v_old_email, 'UTF8')),
            'hex'
        );
    END IF;

    UPDATE public.pendaftar
    SET email = v_new_email,
        updated_at = pg_catalog.now()
    WHERE id = p_pendaftar_id;

    IF v_old_email IS NOT NULL THEN
        UPDATE public.kdj_email_otp_auth
        SET is_used = true,
            invalidated_at = pg_catalog.now(),
            updated_at = pg_catalog.now()
        WHERE email = v_old_email
          AND is_used IS FALSE;

        GET DIAGNOSTICS v_invalidated_otp_count = ROW_COUNT;
    END IF;

    INSERT INTO public.kdj_pendaftar_email_change_events (
        pendaftar_id,
        changed_by_admin_id,
        old_email_hash,
        new_email_hash,
        had_previous_email,
        reason,
        invalidated_otp_count
    )
    VALUES (
        p_pendaftar_id,
        p_actor_admin_id,
        v_old_email_hash,
        v_new_email_hash,
        v_old_email IS NOT NULL,
        pg_catalog.btrim(p_reason),
        v_invalidated_otp_count
    );

    RETURN pg_catalog.jsonb_build_object(
        'status', 'UPDATED',
        'invalidated_otp_count', v_invalidated_otp_count
    );
EXCEPTION
    WHEN unique_violation THEN
        RETURN pg_catalog.jsonb_build_object(
            'status', 'EMAIL_ALREADY_IN_USE'
        );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_update_pendaftar_email(uuid, text, text, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_update_pendaftar_email(uuid, text, text, uuid)
    TO service_role;

-- Fail the migration rather than leave a partially secured audit surface.
DO $assert_email_change_security$
DECLARE
    v_table_oid oid := 'public.kdj_pendaftar_email_change_events'::regclass;
    v_rpc_oid oid := 'public.kdj_admin_update_pendaftar_email(uuid,text,text,uuid)'::regprocedure;
    v_rpc pg_catalog.pg_proc%ROWTYPE;
BEGIN
    IF NOT (
        SELECT c.relrowsecurity
        FROM pg_catalog.pg_class c
        WHERE c.oid = v_table_oid
    ) THEN
        RAISE EXCEPTION 'EMAIL_CHANGE_AUDIT_RLS_NOT_ENABLED';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'kdj_pendaftar_email_change_events'
    ) THEN
        RAISE EXCEPTION 'EMAIL_CHANGE_AUDIT_MUST_HAVE_ZERO_POLICIES';
    END IF;

    IF pg_catalog.has_table_privilege('anon', v_table_oid, 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', v_table_oid, 'SELECT')
       OR pg_catalog.has_table_privilege('service_role', v_table_oid, 'SELECT')
       OR pg_catalog.has_table_privilege('service_role', v_table_oid, 'INSERT')
       OR pg_catalog.has_table_privilege('service_role', v_table_oid, 'UPDATE')
       OR pg_catalog.has_table_privilege('service_role', v_table_oid, 'DELETE') THEN
        RAISE EXCEPTION 'EMAIL_CHANGE_AUDIT_TABLE_ACL_TOO_BROAD';
    END IF;

    SELECT * INTO v_rpc
    FROM pg_catalog.pg_proc
    WHERE oid = v_rpc_oid;

    IF v_rpc.prosecdef IS NOT TRUE
       OR NOT ('search_path=""' = ANY(COALESCE(v_rpc.proconfig, ARRAY[]::text[]))) THEN
        RAISE EXCEPTION 'EMAIL_CHANGE_RPC_SECURITY_DEFINITION_INVALID';
    END IF;

    IF pg_catalog.has_function_privilege('anon', v_rpc_oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_rpc_oid, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', v_rpc_oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'EMAIL_CHANGE_RPC_ACL_INVALID';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger
        WHERE tgrelid = v_table_oid
          AND tgname = 'kdj_pendaftar_email_change_events_immutable'
          AND NOT tgisinternal
    ) THEN
        RAISE EXCEPTION 'EMAIL_CHANGE_AUDIT_IMMUTABILITY_TRIGGER_MISSING';
    END IF;
END;
$assert_email_change_security$;

COMMIT;
