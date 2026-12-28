-- D-01b1: Admin lifecycle security hardening.
-- Additive only: do not edit/replay historical migrations.
-- Lockout source of truth remains kdj_auth_throttle_state.
BEGIN;

ALTER TABLE public.admins
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz;

-- The repository foundation defines action as TEXT NOT NULL, with nullable
-- actor_admin_id/target_admin_id and no FK or CHECK on action. Keep that shape:
-- lifecycle events can include system-originated actions (NULL actor) and
-- deleted targets without creating a second audit schema.

COMMENT ON COLUMN public.admins.last_login_at IS
  'Timestamp of the most recent successful Admin password login.';

COMMENT ON TABLE public.admin_lifecycle_audit IS
  'Append-only Admin lifecycle ledger. Never store credentials, session tokens, or signed URLs.';

CREATE OR REPLACE FUNCTION public.kdj_admin_login_lock_check(
  p_admin_key_hash text,
  p_legacy_key_hashes text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_locked_until timestamptz;
  v_retry_after integer;
BEGIN
  IF p_admin_key_hash IS NULL
     OR p_admin_key_hash !~ '^[0-9a-f]{64}$'
     OR p_legacy_key_hashes IS NULL
     OR pg_catalog.cardinality(p_legacy_key_hashes) < 1
     OR pg_catalog.cardinality(p_legacy_key_hashes) > 8
     OR pg_catalog.array_position(p_legacy_key_hashes, NULL) IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.unnest(p_legacy_key_hashes) AS legacy(key_hash)
       WHERE legacy.key_hash !~ '^[0-9a-f]{64}$'
     )
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_LOGIN_LOCK_KEY';
  END IF;

  SELECT pg_catalog.max(state.locked_until)
    INTO v_locked_until
  FROM public.kdj_auth_throttle_state AS state
  WHERE state.key_hash = p_admin_key_hash
     OR state.key_hash = ANY(p_legacy_key_hashes);

  IF v_locked_until IS NOT NULL AND v_locked_until > pg_catalog.now() THEN
    v_retry_after := GREATEST(
      1,
      pg_catalog.ceil(EXTRACT(epoch FROM (v_locked_until - pg_catalog.now())))::integer
    );
    RETURN pg_catalog.jsonb_build_object(
      'locked', true,
      'retry_after_sec', v_retry_after
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'locked', false,
    'retry_after_sec', 0
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_login_failure_record(
  p_admin_id uuid,
  p_admin_key_hash text,
  p_legacy_key_hashes text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_state public.kdj_auth_throttle_state%ROWTYPE;
  v_failure_count integer;
  v_lock_seconds integer;
  v_locked_until timestamptz;
  v_legacy_locked_until timestamptz;
  v_retry_after integer;
  v_lock_id bigint;
BEGIN
  IF p_admin_id IS NULL
     OR p_admin_key_hash IS NULL
     OR p_admin_key_hash !~ '^[0-9a-f]{64}$'
     OR p_legacy_key_hashes IS NULL
     OR pg_catalog.cardinality(p_legacy_key_hashes) < 1
     OR pg_catalog.cardinality(p_legacy_key_hashes) > 8
     OR pg_catalog.array_position(p_legacy_key_hashes, NULL) IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.unnest(p_legacy_key_hashes) AS legacy(key_hash)
       WHERE legacy.key_hash !~ '^[0-9a-f]{64}$'
     )
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_LOGIN_FAILURE_ARGUMENT';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.admins AS admin WHERE admin.id = p_admin_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'ADMIN_NOT_FOUND';
  END IF;

  -- Coordinate with the new canonical bucket and the old generic identifier
  -- lock RPC during a rolling deployment. Acquire locks in deterministic order.
  FOR v_lock_id IN
    SELECT lock_ids.lock_id
    FROM (
      SELECT pg_catalog.hashtextextended(
        'kdj-admin-login-failure:' || p_admin_key_hash, 0
      ) AS lock_id
      UNION
      SELECT pg_catalog.hashtextextended(
        'kdj-auth-failure:' || legacy.key_hash, 0
      ) AS lock_id
      FROM pg_catalog.unnest(p_legacy_key_hashes) AS legacy(key_hash)
    ) AS lock_ids
    ORDER BY lock_ids.lock_id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(v_lock_id);
  END LOOP;

  -- A legacy lock created by an old app instance must remain effective until
  -- it expires. Do not increment the canonical counter while that lock is live.
  SELECT pg_catalog.max(state.locked_until)
    INTO v_legacy_locked_until
  FROM public.kdj_auth_throttle_state AS state
  WHERE state.key_hash = ANY(p_legacy_key_hashes)
    AND state.locked_until > pg_catalog.now();

  IF v_legacy_locked_until IS NOT NULL THEN
    v_retry_after := GREATEST(
      1,
      pg_catalog.ceil(EXTRACT(epoch FROM (v_legacy_locked_until - pg_catalog.now())))::integer
    );
    RETURN pg_catalog.jsonb_build_object(
      'failures', 0,
      'locked', true,
      'retry_after_sec', v_retry_after
    );
  END IF;

  INSERT INTO public.kdj_auth_throttle_state(key_hash)
  VALUES (p_admin_key_hash)
  ON CONFLICT (key_hash) DO NOTHING;

  SELECT *
    INTO v_state
  FROM public.kdj_auth_throttle_state
  WHERE key_hash = p_admin_key_hash
  FOR UPDATE;

  IF v_state.locked_until IS NOT NULL AND v_state.locked_until > pg_catalog.now() THEN
    v_retry_after := GREATEST(
      1,
      pg_catalog.ceil(EXTRACT(epoch FROM (v_state.locked_until - pg_catalog.now())))::integer
    );
    RETURN pg_catalog.jsonb_build_object(
      'failures', v_state.failure_count,
      'locked', true,
      'retry_after_sec', v_retry_after
    );
  END IF;

  -- Count is deliberately persistent until successful login or Super Admin
  -- unlock. It is capped at 15, so every later failure relocks for two hours.
  v_failure_count := LEAST(15, COALESCE(v_state.failure_count, 0) + 1);
  v_lock_seconds := CASE
    WHEN v_failure_count = 5 THEN 600
    WHEN v_failure_count = 10 THEN 1800
    WHEN v_failure_count = 15 THEN 7200
    ELSE NULL
  END;
  v_locked_until := CASE
    WHEN v_lock_seconds IS NULL THEN NULL
    ELSE pg_catalog.now() + pg_catalog.make_interval(secs => v_lock_seconds)
  END;

  UPDATE public.kdj_auth_throttle_state
  SET failure_window_started_at = COALESCE(failure_window_started_at, pg_catalog.now()),
      failure_count = v_failure_count,
      locked_until = v_locked_until,
      updated_at = pg_catalog.now()
  WHERE key_hash = p_admin_key_hash;

  v_retry_after := CASE
    WHEN v_locked_until IS NULL THEN 0
    ELSE GREATEST(
      1,
      pg_catalog.ceil(EXTRACT(epoch FROM (v_locked_until - pg_catalog.now())))::integer
    )
  END;

  IF v_lock_seconds IS NOT NULL THEN
    -- Best-effort audit: the state update above must survive an audit insert
    -- failure. The exception block is a subtransaction limited to this insert.
    BEGIN
      INSERT INTO public.admin_lifecycle_audit(
        target_admin_id,
        actor_admin_id,
        action,
        before_data,
        after_data
      )
      SELECT
        admin.id,
        NULL,
        'admin_login_lockout',
        pg_catalog.jsonb_build_object(
          'failure_count', COALESCE(v_state.failure_count, 0),
          'locked_until', v_state.locked_until
        ),
        pg_catalog.jsonb_build_object(
          'failure_count', v_failure_count,
          'locked_until', v_locked_until,
          'lockout_seconds', v_lock_seconds
        )
      FROM public.admins AS admin
      WHERE admin.id = p_admin_id;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'failures', v_failure_count,
    'locked', v_locked_until IS NOT NULL,
    'retry_after_sec', v_retry_after
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_login_success(
  p_admin_id uuid,
  p_admin_key_hash text,
  p_legacy_key_hashes text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_admin public.admins%ROWTYPE;
  v_last_login_at timestamptz;
  v_lock_id bigint;
BEGIN
  IF p_admin_id IS NULL
     OR p_admin_key_hash IS NULL
     OR p_admin_key_hash !~ '^[0-9a-f]{64}$'
     OR p_legacy_key_hashes IS NULL
     OR pg_catalog.cardinality(p_legacy_key_hashes) < 1
     OR pg_catalog.cardinality(p_legacy_key_hashes) > 8
     OR pg_catalog.array_position(p_legacy_key_hashes, NULL) IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.unnest(p_legacy_key_hashes) AS legacy(key_hash)
       WHERE legacy.key_hash !~ '^[0-9a-f]{64}$'
     )
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_LOGIN_SUCCESS_ARGUMENT';
  END IF;

  FOR v_lock_id IN
    SELECT lock_ids.lock_id
    FROM (
      SELECT pg_catalog.hashtextextended(
        'kdj-admin-login-failure:' || p_admin_key_hash, 0
      ) AS lock_id
      UNION
      SELECT pg_catalog.hashtextextended(
        'kdj-auth-failure:' || legacy.key_hash, 0
      ) AS lock_id
      FROM pg_catalog.unnest(p_legacy_key_hashes) AS legacy(key_hash)
    ) AS lock_ids
    ORDER BY lock_ids.lock_id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(v_lock_id);
  END LOOP;

  SELECT *
    INTO v_admin
  FROM public.admins
  WHERE id = p_admin_id
  FOR UPDATE;

  IF NOT FOUND OR v_admin.is_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'ACTIVE_ADMIN_NOT_FOUND';
  END IF;

  UPDATE public.admins
  SET last_login_at = pg_catalog.now()
  WHERE id = p_admin_id
  RETURNING last_login_at INTO v_last_login_at;

  -- Reset the canonical account bucket and all current/legacy username/email
  -- aliases in the same transaction as the login audit and last_login_at.
  UPDATE public.kdj_auth_throttle_state
  SET failure_window_started_at = NULL,
      failure_count = 0,
      locked_until = NULL,
      updated_at = pg_catalog.now()
  WHERE key_hash = p_admin_key_hash
     OR key_hash = ANY(p_legacy_key_hashes);

  INSERT INTO public.admin_lifecycle_audit(
    target_admin_id,
    actor_admin_id,
    action,
    before_data,
    after_data
  )
  VALUES (
    p_admin_id,
    p_admin_id,
    'admin_login_success',
    NULL,
    pg_catalog.jsonb_build_object('last_login_at', v_last_login_at)
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'last_login_at', v_last_login_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_logout_audit(
  p_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_admin_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_LOGOUT_ARGUMENT';
  END IF;

  INSERT INTO public.admin_lifecycle_audit(
    target_admin_id,
    actor_admin_id,
    action,
    before_data,
    after_data
  )
  VALUES (
    p_admin_id,
    p_admin_id,
    'admin_logout',
    NULL,
    pg_catalog.jsonb_build_object('logged_out_at', pg_catalog.now())
  );

  RETURN pg_catalog.jsonb_build_object('success', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_login_unlock(
  p_actor_admin_id uuid,
  p_target_admin_id uuid,
  p_admin_key_hash text,
  p_legacy_key_hashes text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor public.admins%ROWTYPE;
  v_target public.admins%ROWTYPE;
  v_before jsonb;
  v_lock_id bigint;
BEGIN
  IF p_actor_admin_id IS NULL
     OR p_target_admin_id IS NULL
     OR p_admin_key_hash IS NULL
     OR p_admin_key_hash !~ '^[0-9a-f]{64}$'
     OR p_legacy_key_hashes IS NULL
     OR pg_catalog.cardinality(p_legacy_key_hashes) < 1
     OR pg_catalog.cardinality(p_legacy_key_hashes) > 8
     OR pg_catalog.array_position(p_legacy_key_hashes, NULL) IS NOT NULL
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.unnest(p_legacy_key_hashes) AS legacy(key_hash)
       WHERE legacy.key_hash !~ '^[0-9a-f]{64}$'
     )
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_UNLOCK_ARGUMENT';
  END IF;

  SELECT * INTO v_actor
  FROM public.admins
  WHERE id = p_actor_admin_id
  FOR SHARE;

  IF NOT FOUND OR v_actor.is_active IS DISTINCT FROM true OR v_actor.role <> 'Super Admin' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SUPER_ADMIN_REQUIRED';
  END IF;

  SELECT * INTO v_target
  FROM public.admins
  WHERE id = p_target_admin_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'ADMIN_NOT_FOUND';
  END IF;

  FOR v_lock_id IN
    SELECT lock_ids.lock_id
    FROM (
      SELECT pg_catalog.hashtextextended(
        'kdj-admin-login-failure:' || p_admin_key_hash, 0
      ) AS lock_id
      UNION
      SELECT pg_catalog.hashtextextended(
        'kdj-auth-failure:' || legacy.key_hash, 0
      ) AS lock_id
      FROM pg_catalog.unnest(p_legacy_key_hashes) AS legacy(key_hash)
    ) AS lock_ids
    ORDER BY lock_ids.lock_id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(v_lock_id);
  END LOOP;

  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'failure_count', state.failure_count,
      'locked_until', state.locked_until
    )
  )
  INTO v_before
  FROM public.kdj_auth_throttle_state AS state
  WHERE state.key_hash = p_admin_key_hash
     OR state.key_hash = ANY(p_legacy_key_hashes);

  UPDATE public.kdj_auth_throttle_state
  SET failure_window_started_at = NULL,
      failure_count = 0,
      locked_until = NULL,
      updated_at = pg_catalog.now()
  WHERE key_hash = p_admin_key_hash
     OR key_hash = ANY(p_legacy_key_hashes);

  INSERT INTO public.admin_lifecycle_audit(
    target_admin_id,
    actor_admin_id,
    action,
    before_data,
    after_data
  )
  VALUES (
    p_target_admin_id,
    p_actor_admin_id,
    'admin_login_unlocked',
    COALESCE(v_before, '[]'::jsonb),
    pg_catalog.jsonb_build_object('failure_count', 0, 'locked_until', NULL)
  );

  RETURN pg_catalog.jsonb_build_object('success', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_revoke_sessions(
  p_actor_admin_id uuid,
  p_target_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor public.admins%ROWTYPE;
  v_target public.admins%ROWTYPE;
  v_next_session_version integer;
BEGIN
  IF p_actor_admin_id IS NULL OR p_target_admin_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_REVOKE_ARGUMENT';
  END IF;

  SELECT * INTO v_actor
  FROM public.admins
  WHERE id = p_actor_admin_id
  FOR SHARE;

  IF NOT FOUND OR v_actor.is_active IS DISTINCT FROM true OR v_actor.role <> 'Super Admin' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SUPER_ADMIN_REQUIRED';
  END IF;

  SELECT * INTO v_target
  FROM public.admins
  WHERE id = p_target_admin_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'ADMIN_NOT_FOUND';
  END IF;

  IF v_target.session_version IS NULL OR v_target.session_version < 1
     OR v_target.session_version >= 2147483647 THEN
    RAISE EXCEPTION USING ERRCODE = '22003', MESSAGE = 'INVALID_ADMIN_SESSION_VERSION';
  END IF;

  v_next_session_version := v_target.session_version + 1;

  UPDATE public.admins
  SET session_version = v_next_session_version,
      updated_at = pg_catalog.now()
  WHERE id = p_target_admin_id;

  INSERT INTO public.admin_lifecycle_audit(
    target_admin_id,
    actor_admin_id,
    action,
    before_data,
    after_data
  )
  VALUES (
    p_target_admin_id,
    p_actor_admin_id,
    'admin_sessions_revoked',
    pg_catalog.jsonb_build_object('session_version', v_target.session_version),
    pg_catalog.jsonb_build_object('session_version', v_next_session_version)
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'session_version', v_next_session_version
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_change_password_audited(
  p_admin_id uuid,
  p_expected_session_version integer,
  p_expected_password_hash text,
  p_expected_must_change_password boolean,
  p_new_password_hash text,
  p_password_change_key_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_admin public.admins%ROWTYPE;
  v_updated public.admins%ROWTYPE;
BEGIN
  IF p_admin_id IS NULL
     OR p_expected_session_version IS NULL
     OR p_expected_session_version < 1
     OR p_expected_password_hash IS NULL
     OR p_expected_must_change_password IS NULL
     OR p_new_password_hash IS NULL
     OR p_new_password_hash !~ '^kdj\$scrypt\$131072\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$'
     OR p_password_change_key_hash IS NULL
     OR p_password_change_key_hash !~ '^[0-9a-f]{64}$'
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_PASSWORD_CHANGE_ARGUMENT';
  END IF;

  SELECT * INTO v_admin
  FROM public.admins
  WHERE id = p_admin_id
  FOR UPDATE;

  IF NOT FOUND OR v_admin.is_active IS DISTINCT FROM true
     OR v_admin.role NOT IN (
       'Super Admin','Admin Verifikator','Admin Konsultan','Admin Viewer','Admin Keuangan'
     )
  THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'ACTIVE_ADMIN_NOT_FOUND';
  END IF;

  IF v_admin.session_version IS DISTINCT FROM p_expected_session_version
     OR v_admin.password_hash IS DISTINCT FROM p_expected_password_hash
     OR v_admin.must_change_password IS DISTINCT FROM p_expected_must_change_password
  THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false,
      'code', 'ADMIN_PASSWORD_CONFLICT'
    );
  END IF;

  IF v_admin.session_version >= 2147483647 THEN
    RAISE EXCEPTION USING ERRCODE = '22003', MESSAGE = 'INVALID_ADMIN_SESSION_VERSION';
  END IF;

  -- Set the new version explicitly. The existing BEFORE UPDATE trigger only
  -- increments automatically when this value remains unchanged, so this is +1.
  UPDATE public.admins
  SET password_hash = p_new_password_hash,
      must_change_password = false,
      session_version = v_admin.session_version + 1,
      updated_at = pg_catalog.now()
  WHERE id = p_admin_id
  RETURNING * INTO v_updated;

  UPDATE public.kdj_auth_throttle_state
  SET failure_window_started_at = NULL,
      failure_count = 0,
      locked_until = NULL,
      updated_at = pg_catalog.now()
  WHERE key_hash = p_password_change_key_hash;

  INSERT INTO public.admin_lifecycle_audit(
    target_admin_id,
    actor_admin_id,
    action,
    before_data,
    after_data
  )
  VALUES (
    p_admin_id,
    p_admin_id,
    'admin_password_changed',
    pg_catalog.jsonb_build_object(
      'session_version', v_admin.session_version,
      'must_change_password', v_admin.must_change_password
    ),
    pg_catalog.jsonb_build_object(
      'session_version', v_updated.session_version,
      'must_change_password', v_updated.must_change_password
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'admin', pg_catalog.jsonb_build_object(
      'id', v_updated.id,
      'username', v_updated.username,
      'email', v_updated.email,
      'no_wa', v_updated.no_wa,
      'nama_admin', v_updated.nama_admin,
      'role', v_updated.role,
      'is_active', v_updated.is_active,
      'session_version', v_updated.session_version,
      'must_change_password', v_updated.must_change_password
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_login_lock_check(text,text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_login_failure_record(uuid,text,text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_login_success(uuid,text,text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_logout_audit(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_login_unlock(uuid,uuid,text,text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_revoke_sessions(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_change_password_audited(uuid,integer,text,boolean,text,text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_admin_login_lock_check(text,text[]) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_login_failure_record(uuid,text,text[]) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_login_success(uuid,text,text[]) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_logout_audit(uuid) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_login_unlock(uuid,uuid,text,text[]) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_revoke_sessions(uuid,uuid) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_change_password_audited(uuid,integer,text,boolean,text,text) TO postgres, service_role;

COMMENT ON FUNCTION public.kdj_admin_login_lock_check(text,text[]) IS
  'Checks canonical Admin-ID lockout and legacy username/email alias lockouts.';
COMMENT ON FUNCTION public.kdj_admin_login_failure_record(uuid,text,text[]) IS
  'Records persistent 5/10/15 Admin login failure tiers in kdj_auth_throttle_state; lockout audit is best-effort.';
COMMENT ON FUNCTION public.kdj_admin_login_success(uuid,text,text[]) IS
  'Atomically records Admin login, updates last_login_at, and resets canonical plus legacy lockout keys.';
COMMENT ON FUNCTION public.kdj_admin_login_unlock(uuid,uuid,text,text[]) IS
  'Super Admin-only atomic unlock and lifecycle audit for an Admin account.';
COMMENT ON FUNCTION public.kdj_admin_revoke_sessions(uuid,uuid) IS
  'Super Admin-only atomic session_version increment and lifecycle audit.';
COMMENT ON FUNCTION public.kdj_admin_change_password_audited(uuid,integer,text,boolean,text,text) IS
  'Atomically changes Admin password, preserves first-login state transition, increments session_version once, clears password-change lock, and audits without storing hashes.';

COMMIT;
