-- KDJ Email OTP v1
-- Durable, hash-only email authentication. Existing WA OTP objects are untouched.
BEGIN;

CREATE TABLE public.kdj_email_otp_auth (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  email text NOT NULL
    CONSTRAINT kdj_email_otp_auth_email_check CHECK (
      email = pg_catalog.lower(pg_catalog.btrim(email))
      AND pg_catalog.length(email) BETWEEN 3 AND 254
      AND email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    ),
  email_hash text NOT NULL
    CONSTRAINT kdj_email_otp_auth_email_hash_check CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  otp_hash text NOT NULL
    CONSTRAINT kdj_email_otp_auth_otp_hash_check CHECK (otp_hash ~ '^[0-9a-f]{64}$'),
  purpose text NOT NULL DEFAULT 'login'
    CONSTRAINT kdj_email_otp_auth_purpose_check CHECK (purpose IN ('login')),
  expires_at timestamptz NOT NULL,
  is_used boolean NOT NULL DEFAULT false,
  used_at timestamptz,
  invalidated_at timestamptz,
  attempts integer NOT NULL DEFAULT 0
    CONSTRAINT kdj_email_otp_auth_attempts_check CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_kdj_email_otp_auth_active_lookup
  ON public.kdj_email_otp_auth (email_hash, expires_at DESC)
  WHERE is_used = false;

CREATE INDEX idx_kdj_email_otp_auth_cleanup
  ON public.kdj_email_otp_auth (expires_at);

ALTER TABLE public.kdj_email_otp_auth ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_email_otp_auth FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.kdj_constant_time_eq_text(a text, b text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = ''
AS $function$
DECLARE
  v_a bytea := pg_catalog.convert_to(a, 'UTF8');
  v_b bytea := pg_catalog.convert_to(b, 'UTF8');
  v_a_length integer := pg_catalog.octet_length(v_a);
  v_b_length integer := pg_catalog.octet_length(v_b);
  v_length integer := GREATEST(v_a_length, v_b_length);
  v_difference integer := v_a_length # v_b_length;
  v_index integer;
  v_a_byte integer;
  v_b_byte integer;
BEGIN
  -- Iterate over every byte in the longer input. Length differences are folded
  -- into the accumulator; there is no content-dependent early return.
  FOR v_index IN 0..(v_length - 1) LOOP
    v_a_byte := CASE
      WHEN v_index < v_a_length THEN pg_catalog.get_byte(v_a, v_index)
      ELSE 0
    END;
    v_b_byte := CASE
      WHEN v_index < v_b_length THEN pg_catalog.get_byte(v_b, v_index)
      ELSE 0
    END;
    v_difference := v_difference | (v_a_byte # v_b_byte);
  END LOOP;

  RETURN v_difference = 0;
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_email_otp_request_atomic(
  p_email text,
  p_email_hash text,
  p_otp_hash text,
  p_expires_at timestamptz,
  p_throttle_key_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_state public.kdj_auth_throttle_state%ROWTYPE;
  v_window_started_at timestamptz;
  v_request_count integer;
  v_retry_after integer;
  v_otp_id uuid;
BEGIN
  IF p_email IS NULL
     OR p_email <> pg_catalog.lower(pg_catalog.btrim(p_email))
     OR pg_catalog.length(p_email) NOT BETWEEN 3 AND 254
     OR p_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
     OR p_email_hash IS NULL OR p_email_hash !~ '^[0-9a-f]{64}$'
     OR p_otp_hash IS NULL OR p_otp_hash !~ '^[0-9a-f]{64}$'
     OR p_throttle_key_hash IS NULL OR p_throttle_key_hash !~ '^[0-9a-f]{64}$'
     OR p_expires_at IS NULL OR p_expires_at <= now()
     OR p_expires_at > now() + interval '6 minutes'
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_EMAIL_OTP_REQUEST';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('kdj_email_otp:' || p_email_hash, 0)
  );

  INSERT INTO public.kdj_auth_throttle_state (key_hash)
  VALUES (p_throttle_key_hash)
  ON CONFLICT (key_hash) DO NOTHING;

  SELECT * INTO v_state
  FROM public.kdj_auth_throttle_state
  WHERE key_hash = p_throttle_key_hash
  FOR UPDATE;

  IF (v_state.locked_until IS NOT NULL AND v_state.locked_until <= now())
     OR (v_state.failure_window_started_at IS NOT NULL
         AND v_state.failure_window_started_at <= now() - interval '10 minutes')
  THEN
    UPDATE public.kdj_auth_throttle_state
    SET failure_window_started_at = NULL,
        failure_count = 0,
        locked_until = NULL,
        updated_at = now()
    WHERE key_hash = p_throttle_key_hash;

    SELECT * INTO v_state
    FROM public.kdj_auth_throttle_state
    WHERE key_hash = p_throttle_key_hash
    FOR UPDATE;
  END IF;

  IF v_state.locked_until IS NOT NULL AND v_state.locked_until > now() THEN
    v_retry_after := GREATEST(
      1,
      pg_catalog.ceil(EXTRACT(epoch FROM (v_state.locked_until - now())))::integer
    );
    RETURN pg_catalog.jsonb_build_object(
      'allowed', false, 'status', 429, 'reason', 'LOCKED',
      'retry_after_seconds', v_retry_after
    );
  END IF;

  IF v_state.last_otp_requested_at IS NOT NULL
     AND v_state.last_otp_requested_at > now() - interval '60 seconds'
  THEN
    v_retry_after := GREATEST(
      1,
      pg_catalog.ceil(EXTRACT(epoch FROM (
        v_state.last_otp_requested_at + interval '60 seconds' - now()
      )))::integer
    );
    RETURN pg_catalog.jsonb_build_object(
      'allowed', false, 'status', 429, 'reason', 'COOLDOWN',
      'retry_after_seconds', v_retry_after
    );
  END IF;

  IF v_state.request_window_started_at IS NULL
     OR v_state.request_window_started_at <= now() - interval '10 minutes'
  THEN
    v_window_started_at := now();
    v_request_count := 0;
  ELSE
    v_window_started_at := v_state.request_window_started_at;
    v_request_count := v_state.request_count;
  END IF;

  IF v_request_count >= 4 THEN
    v_retry_after := GREATEST(
      1,
      pg_catalog.ceil(EXTRACT(epoch FROM (
        v_window_started_at + interval '10 minutes' - now()
      )))::integer
    );
    RETURN pg_catalog.jsonb_build_object(
      'allowed', false, 'status', 429, 'reason', 'RATE_LIMITED',
      'retry_after_seconds', v_retry_after
    );
  END IF;

  UPDATE public.kdj_auth_throttle_state
  SET request_window_started_at = v_window_started_at,
      request_count = v_request_count + 1,
      last_otp_requested_at = now(),
      updated_at = now()
  WHERE key_hash = p_throttle_key_hash;

  UPDATE public.kdj_email_otp_auth
  SET is_used = true,
      invalidated_at = COALESCE(invalidated_at, now()),
      updated_at = now()
  WHERE email_hash = p_email_hash
    AND is_used = false;

  INSERT INTO public.kdj_email_otp_auth (
    email, email_hash, otp_hash, purpose, expires_at, is_used, attempts
  ) VALUES (
    p_email, p_email_hash, p_otp_hash, 'login', p_expires_at, false, 0
  )
  RETURNING id INTO v_otp_id;

  RETURN pg_catalog.jsonb_build_object(
    'allowed', true,
    'otp_id', v_otp_id,
    'retry_after_seconds', 0
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_email_otp_invalidate(p_otp_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_invalidated_id uuid;
BEGIN
  IF p_otp_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('invalidated', false);
  END IF;

  UPDATE public.kdj_email_otp_auth
  SET is_used = true,
      invalidated_at = now(),
      updated_at = now()
  WHERE id = p_otp_id
    AND is_used = false
  RETURNING id INTO v_invalidated_id;

  RETURN pg_catalog.jsonb_build_object('invalidated', v_invalidated_id IS NOT NULL);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_email_otp_verify_atomic(
  p_email_hash text,
  p_otp_hash text,
  p_throttle_key_hash text,
  p_max_attempts integer DEFAULT 5,
  p_lock_minutes integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_state public.kdj_auth_throttle_state%ROWTYPE;
  v_target public.kdj_email_otp_auth%ROWTYPE;
  v_failure_window_started_at timestamptz;
  v_failure_count integer;
  v_locked_until timestamptz;
  v_retry_after integer;
  v_next_attempts integer;
  v_rows integer;
BEGIN
  IF p_email_hash IS NULL OR p_email_hash !~ '^[0-9a-f]{64}$'
     OR p_otp_hash IS NULL OR p_otp_hash !~ '^[0-9a-f]{64}$'
     OR p_throttle_key_hash IS NULL OR p_throttle_key_hash !~ '^[0-9a-f]{64}$'
     OR p_max_attempts IS NULL OR p_max_attempts < 1 OR p_max_attempts > 20
     OR p_lock_minutes IS NULL OR p_lock_minutes < 1 OR p_lock_minutes > 60
  THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'ok', false, 'status', 400, 'reason', 'INVALID_ARGUMENT'
    );
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('kdj_email_otp:' || p_email_hash, 0)
  );

  INSERT INTO public.kdj_auth_throttle_state (key_hash)
  VALUES (p_throttle_key_hash)
  ON CONFLICT (key_hash) DO NOTHING;

  SELECT * INTO v_state
  FROM public.kdj_auth_throttle_state
  WHERE key_hash = p_throttle_key_hash
  FOR UPDATE;

  v_failure_window_started_at := v_state.failure_window_started_at;
  v_failure_count := v_state.failure_count;
  v_locked_until := v_state.locked_until;

  IF (v_locked_until IS NOT NULL AND v_locked_until <= now())
     OR (v_failure_window_started_at IS NOT NULL
         AND v_failure_window_started_at <= now() - pg_catalog.make_interval(mins => p_lock_minutes))
  THEN
    v_failure_window_started_at := NULL;
    v_failure_count := 0;
    v_locked_until := NULL;

    UPDATE public.kdj_auth_throttle_state
    SET failure_window_started_at = NULL,
        failure_count = 0,
        locked_until = NULL,
        updated_at = now()
    WHERE key_hash = p_throttle_key_hash;
  END IF;

  IF v_locked_until IS NOT NULL AND v_locked_until > now() THEN
    v_retry_after := GREATEST(
      1,
      pg_catalog.ceil(EXTRACT(epoch FROM (v_locked_until - now())))::integer
    );
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'ok', false, 'status', 429, 'reason', 'LOCKED',
      'retry_after_seconds', v_retry_after
    );
  END IF;

  SELECT * INTO v_target
  FROM public.kdj_email_otp_auth
  WHERE email_hash = p_email_hash
  ORDER BY created_at DESC, id DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND
     OR v_target.is_used
     OR v_target.expires_at <= now()
     OR v_target.attempts >= p_max_attempts
  THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'ok', false, 'status', 400, 'reason', 'INVALID_OR_EXPIRED'
    );
  END IF;

  IF public.kdj_constant_time_eq_text(v_target.otp_hash, p_otp_hash) IS DISTINCT FROM true THEN
    v_next_attempts := v_target.attempts + 1;

    UPDATE public.kdj_email_otp_auth
    SET attempts = v_next_attempts,
        is_used = (v_next_attempts >= p_max_attempts),
        invalidated_at = CASE
          WHEN v_next_attempts >= p_max_attempts THEN now()
          ELSE invalidated_at
        END,
        updated_at = now()
    WHERE id = v_target.id
      AND is_used = false;

    IF v_failure_window_started_at IS NULL THEN
      v_failure_window_started_at := now();
      v_failure_count := 0;
    END IF;
    v_failure_count := v_failure_count + 1;

    IF v_failure_count >= p_max_attempts THEN
      v_locked_until := now() + pg_catalog.make_interval(mins => p_lock_minutes);
    ELSE
      v_locked_until := NULL;
    END IF;

    UPDATE public.kdj_auth_throttle_state
    SET failure_window_started_at = v_failure_window_started_at,
        failure_count = v_failure_count,
        locked_until = v_locked_until,
        updated_at = now()
    WHERE key_hash = p_throttle_key_hash;

    IF v_locked_until IS NOT NULL THEN
      UPDATE public.kdj_email_otp_auth
      SET is_used = true,
          invalidated_at = COALESCE(invalidated_at, now()),
          updated_at = now()
      WHERE email_hash = p_email_hash
        AND is_used = false;

      v_retry_after := GREATEST(
        1,
        pg_catalog.ceil(EXTRACT(epoch FROM (v_locked_until - now())))::integer
      );
      RETURN pg_catalog.jsonb_build_object(
        'success', false, 'ok', false, 'status', 429, 'reason', 'LOCKED',
        'attempts', v_next_attempts,
        'retry_after_seconds', v_retry_after
      );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'ok', false, 'status', 400, 'reason', 'INVALID_CODE',
      'attempts', v_next_attempts,
      'remaining_attempts', GREATEST(0, p_max_attempts - v_next_attempts),
      'retry_after_seconds', 0
    );
  END IF;

  UPDATE public.kdj_email_otp_auth
  SET is_used = true,
      used_at = now(),
      updated_at = now()
  WHERE id = v_target.id
    AND is_used = false
    AND expires_at > now();

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'ok', false, 'status', 400, 'reason', 'ALREADY_USED'
    );
  END IF;

  UPDATE public.kdj_auth_throttle_state
  SET failure_window_started_at = NULL,
      failure_count = 0,
      locked_until = NULL,
      updated_at = now()
  WHERE key_hash = p_throttle_key_hash;

  RETURN pg_catalog.jsonb_build_object(
    'success', true, 'ok', true, 'status', 200, 'reason', 'VERIFIED',
    'retry_after_seconds', 0
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_constant_time_eq_text(text,text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kdj_email_otp_request_atomic(text,text,text,timestamptz,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_email_otp_invalidate(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_email_otp_verify_atomic(text,text,text,integer,integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_email_otp_request_atomic(text,text,text,timestamptz,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_email_otp_invalidate(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_email_otp_verify_atomic(text,text,text,integer,integer) TO service_role;

DO $post_check$
DECLARE
  v_table_oid oid := 'public.kdj_email_otp_auth'::regclass;
  v_function_oids oid[] := ARRAY[
    'public.kdj_constant_time_eq_text(text,text)'::regprocedure::oid,
    'public.kdj_email_otp_request_atomic(text,text,text,timestamptz,text)'::regprocedure::oid,
    'public.kdj_email_otp_invalidate(uuid)'::regprocedure::oid,
    'public.kdj_email_otp_verify_atomic(text,text,text,integer,integer)'::regprocedure::oid
  ];
  v_function_oid oid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    WHERE c.oid = v_table_oid AND c.relrowsecurity = true
  ) THEN
    RAISE EXCEPTION 'KDJ_EMAIL_OTP_RLS_NOT_ENABLED';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))
    ) acl
    LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid = acl.grantee
    WHERE c.oid = v_table_oid
      AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated', 'service_role'))
      AND acl.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
  ) THEN
    RAISE EXCEPTION 'KDJ_EMAIL_OTP_TABLE_ACL_NOT_REVOKED';
  END IF;

  FOREACH v_function_oid IN ARRAY v_function_oids LOOP
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc p
      CROSS JOIN LATERAL pg_catalog.aclexplode(
        COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
      ) acl
      LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid = acl.grantee
      WHERE p.oid = v_function_oid
        AND (acl.grantee = 0 OR grantee.rolname IN ('anon', 'authenticated'))
        AND acl.privilege_type = 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'KDJ_EMAIL_OTP_FUNCTION_ACL_NOT_REVOKED: %', v_function_oid::regprocedure;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc p
      WHERE p.oid = v_function_oid
        AND p.proconfig @> ARRAY['search_path=""']::text[]
        AND CASE
          WHEN p.oid = 'public.kdj_constant_time_eq_text(text,text)'::regprocedure::oid
            THEN p.prosecdef = false
          ELSE p.prosecdef = true
        END
    ) THEN
      RAISE EXCEPTION 'KDJ_EMAIL_OTP_FUNCTION_SECURITY_CONFIG_INVALID: %', v_function_oid::regprocedure;
    END IF;
  END LOOP;
END;
$post_check$;

COMMIT;
