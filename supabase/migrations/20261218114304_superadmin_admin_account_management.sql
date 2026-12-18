-- Super Admin account lifecycle and per-account permission overrides.
-- Existing admin rows are preserved. Account removal is soft-disable only.

DROP INDEX IF EXISTS public.admins_unique_active_role_idx;
CREATE INDEX IF NOT EXISTS admins_active_role_idx
  ON public.admins (is_active, role);

CREATE TABLE IF NOT EXISTS public.admin_permission_overrides (
  admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE CASCADE,
  permission text NOT NULL,
  is_allowed boolean NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
  updated_by uuid REFERENCES public.admins(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_permission_overrides_pkey PRIMARY KEY (admin_id, permission)
);

ALTER TABLE public.admin_permission_overrides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_permission_overrides FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_permission_overrides TO service_role;

-- Admin removal is soft-disable only; account creation is restricted to the
-- audited lifecycle RPC, and lifecycle audit rows are append-only for service_role.
REVOKE INSERT, DELETE, TRUNCATE ON TABLE public.admins FROM service_role;
REVOKE ALL ON TABLE public.admin_lifecycle_audit FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.admin_lifecycle_audit FROM service_role;
GRANT SELECT, INSERT ON TABLE public.admin_lifecycle_audit TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_lifecycle_manage(
  p_actor_admin_id uuid,
  p_actor_session_version integer,
  p_action text,
  p_target_admin_id uuid DEFAULT NULL,
  p_data jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor public.admins%ROWTYPE;
  v_target public.admins%ROWTYPE;
  v_action text := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_action, '')));
  v_reason text := pg_catalog.btrim(COALESCE(p_data->>'reason', ''));
  v_username text;
  v_email text;
  v_name text;
  v_no_wa text;
  v_role text;
  v_password_hash text;
  v_permissions text[];
  v_ceiling text[];
  v_permission text;
  v_before jsonb;
  v_after jsonb;
  v_active_super_admins integer;
BEGIN
  IF p_actor_admin_id IS NULL
     OR p_actor_session_version IS NULL
     OR p_actor_session_version < 1
     OR v_action NOT IN (
       'CREATE', 'UPDATE', 'DISABLE', 'ENABLE',
       'RESET_PASSWORD', 'REVOKE_SESSIONS', 'SET_PERMISSIONS'
     )
     OR v_reason IS NULL
     OR pg_catalog.length(v_reason) NOT BETWEEN 3 AND 1000
     OR p_data IS NULL
     OR pg_catalog.jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_LIFECYCLE_PAYLOAD';
  END IF;

  SELECT * INTO v_actor
  FROM public.admins
  WHERE id = p_actor_admin_id
    AND is_active IS TRUE
    AND disabled_at IS NULL
    AND role = 'Super Admin'
    AND session_version = p_actor_session_version
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_LIFECYCLE_SUPER_ADMIN_REQUIRED';
  END IF;

  -- Serialize lifecycle operations so concurrent requests cannot disable or
  -- demote the last active Super Admin.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('kdj_admin_super_admin_guard', 0)
  );

  IF v_action = 'CREATE' THEN
    v_username := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_data->>'username', '')));
    v_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_data->>'email', ''))), '');
    v_name := pg_catalog.btrim(COALESCE(p_data->>'nama_admin', ''));
    v_no_wa := NULLIF(pg_catalog.btrim(COALESCE(p_data->>'no_wa', '')), '');
    v_role := pg_catalog.btrim(COALESCE(p_data->>'role', ''));
    v_password_hash := COALESCE(p_data->>'password_hash', '');

    IF v_username !~ '^[a-z0-9._-]{3,64}$'
       OR pg_catalog.length(v_name) NOT BETWEEN 2 AND 120
       OR v_role NOT IN ('Super Admin', 'Admin Verifikator', 'Admin Konsultan', 'Admin Keuangan', 'Admin Viewer')
       OR v_password_hash !~ '^kdj\$scrypt\$131072\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$'
       OR (v_email IS NOT NULL AND (pg_catalog.length(v_email) > 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'))
       OR (v_no_wa IS NOT NULL AND pg_catalog.length(v_no_wa) > 32) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_CREATE_DATA';
    END IF;

    INSERT INTO public.admins (
      username, email, password_hash, nama_admin, no_wa, role,
      is_active, disabled_at, disabled_by, session_version, must_change_password
    )
    VALUES (
      v_username, v_email, v_password_hash, v_name, v_no_wa, v_role,
      true, NULL, NULL, 1, true
    )
    RETURNING * INTO v_target;

    v_after := pg_catalog.jsonb_build_object(
      'id', v_target.id, 'username', v_target.username, 'email', v_target.email,
      'nama_admin', v_target.nama_admin, 'no_wa', v_target.no_wa,
      'role', v_target.role, 'is_active', v_target.is_active,
      'must_change_password', true,
      'reason', v_reason
    );

    INSERT INTO public.admin_lifecycle_audit (
      target_admin_id, actor_admin_id, action, before_data, after_data
    ) VALUES (
      v_target.id, v_actor.id, 'ACCOUNT_CREATED', NULL, v_after
    );

  ELSE
    IF p_target_admin_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ADMIN_TARGET_REQUIRED';
    END IF;

    SELECT * INTO v_target
    FROM public.admins
    WHERE id = p_target_admin_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'ADMIN_TARGET_NOT_FOUND';
    END IF;

    v_before := pg_catalog.jsonb_build_object(
      'id', v_target.id, 'username', v_target.username, 'email', v_target.email,
      'nama_admin', v_target.nama_admin, 'no_wa', v_target.no_wa,
      'role', v_target.role, 'is_active', v_target.is_active,
      'session_version', v_target.session_version,
      'must_change_password', v_target.must_change_password
    );

    IF v_action = 'UPDATE' THEN
      v_username := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_data->>'username', v_target.username)));
      v_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_data->>'email', COALESCE(v_target.email, '')))), '');
      v_name := pg_catalog.btrim(COALESCE(p_data->>'nama_admin', v_target.nama_admin));
      v_no_wa := NULLIF(pg_catalog.btrim(COALESCE(p_data->>'no_wa', COALESCE(v_target.no_wa, ''))), '');
      v_role := pg_catalog.btrim(COALESCE(p_data->>'role', v_target.role));

      IF v_username !~ '^[a-z0-9._-]{3,64}$'
         OR pg_catalog.length(v_name) NOT BETWEEN 2 AND 120
         OR v_role NOT IN ('Super Admin', 'Admin Verifikator', 'Admin Konsultan', 'Admin Keuangan', 'Admin Viewer')
         OR (v_email IS NOT NULL AND (pg_catalog.length(v_email) > 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'))
         OR (v_no_wa IS NOT NULL AND pg_catalog.length(v_no_wa) > 32) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_UPDATE_DATA';
      END IF;

      IF v_target.id = v_actor.id AND v_role <> 'Super Admin' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CANNOT_CHANGE_CURRENT_SUPER_ADMIN_ROLE';
      END IF;

      IF v_target.role = 'Super Admin' AND v_role <> 'Super Admin' THEN
        SELECT pg_catalog.count(*)::integer INTO v_active_super_admins
        FROM public.admins
        WHERE role = 'Super Admin' AND is_active IS TRUE AND disabled_at IS NULL;
        IF v_active_super_admins <= 1 THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'LAST_ACTIVE_SUPER_ADMIN_PROTECTED';
        END IF;
      END IF;

      UPDATE public.admins
      SET username = v_username,
          email = v_email,
          nama_admin = v_name,
          no_wa = v_no_wa,
          role = v_role,
          session_version = CASE WHEN
            v_username IS DISTINCT FROM v_target.username OR
            v_email IS DISTINCT FROM v_target.email OR
            v_no_wa IS DISTINCT FROM v_target.no_wa OR
            v_role IS DISTINCT FROM v_target.role
            THEN session_version + 1 ELSE session_version END,
          updated_at = pg_catalog.now()
      WHERE id = v_target.id
      RETURNING * INTO v_target;

      IF v_before->>'role' IS DISTINCT FROM v_target.role THEN
        DELETE FROM public.admin_permission_overrides WHERE admin_id = v_target.id;
      END IF;

      v_action := 'ACCOUNT_UPDATED';

    ELSIF v_action = 'DISABLE' THEN
      IF v_target.id = v_actor.id THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CANNOT_DISABLE_CURRENT_SUPER_ADMIN';
      END IF;
      IF v_target.is_active IS TRUE AND v_target.role = 'Super Admin' THEN
        SELECT pg_catalog.count(*)::integer INTO v_active_super_admins
        FROM public.admins
        WHERE role = 'Super Admin' AND is_active IS TRUE AND disabled_at IS NULL;
        IF v_active_super_admins <= 1 THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'LAST_ACTIVE_SUPER_ADMIN_PROTECTED';
        END IF;
      END IF;
      UPDATE public.admins
      SET is_active = false, disabled_at = pg_catalog.now(),
          disabled_by = v_actor.id, session_version = session_version + 1,
          updated_at = pg_catalog.now()
      WHERE id = v_target.id
      RETURNING * INTO v_target;
      v_action := 'ACCOUNT_DISABLED';

    ELSIF v_action IN ('ENABLE', 'RESET_PASSWORD') THEN
      v_password_hash := COALESCE(p_data->>'password_hash', '');
      IF v_password_hash !~ '^kdj\$scrypt\$131072\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_PASSWORD_HASH';
      END IF;
      UPDATE public.admins
      SET password_hash = v_password_hash,
          must_change_password = true,
          is_active = CASE WHEN v_action = 'ENABLE' THEN true ELSE v_target.is_active END,
          disabled_at = CASE WHEN v_action = 'ENABLE' THEN NULL ELSE v_target.disabled_at END,
          disabled_by = CASE WHEN v_action = 'ENABLE' THEN NULL ELSE v_target.disabled_by END,
          session_version = session_version + 1,
          updated_at = pg_catalog.now()
      WHERE id = v_target.id
      RETURNING * INTO v_target;
      v_action := CASE WHEN v_action = 'ENABLE' THEN 'ACCOUNT_ENABLED' ELSE 'PASSWORD_RESET' END;

    ELSIF v_action = 'REVOKE_SESSIONS' THEN
      UPDATE public.admins
      SET session_version = session_version + 1, updated_at = pg_catalog.now()
      WHERE id = v_target.id
      RETURNING * INTO v_target;
      v_action := 'SESSIONS_REVOKED';

    ELSIF v_action = 'SET_PERMISSIONS' THEN
      IF v_target.role = 'Super Admin' THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SUPER_ADMIN_PERMISSIONS_IMMUTABLE';
      END IF;
      IF pg_catalog.jsonb_typeof(p_data->'permissions') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ADMIN_PERMISSION_LIST';
      END IF;

      v_ceiling := CASE v_target.role
        WHEN 'Admin Verifikator' THEN ARRAY[
          'pendaftar.verification.read', 'pendaftar.verification.write',
          'pendaftar.catatan_admin.write', 'dokumen.academic.read', 'dokumen.academic.review'
        ]::text[]
        WHEN 'Admin Keuangan' THEN ARRAY[
          'pendaftar.finance.read', 'pendaftar.finance.write',
          'pendaftar.registration_payment.review', 'pendaftar.registration_payment.reopen',
          'pendaftar.catatan_pembayaran.write', 'dokumen.payment_proof.read'
        ]::text[]
        WHEN 'Admin Konsultan' THEN ARRAY[
          'booking.read', 'booking.manage', 'booking.create',
          'booking.outbox.retry_failed', 'booking.outbox.triage_unknown',
          'consultation.manage', 'lead.qualification.read', 'lead.qualification.manage',
          'reports.daily.read', 'dokumen.academic.read'
        ]::text[]
        WHEN 'Admin Viewer' THEN ARRAY[
          'pendaftar.verification.read', 'dokumen.academic.read',
          'booking.read', 'lead.qualification.read', 'reports.daily.read'
        ]::text[]
        ELSE ARRAY[]::text[]
      END;

      SELECT COALESCE(pg_catalog.array_agg(DISTINCT value), ARRAY[]::text[])
      INTO v_permissions
      FROM pg_catalog.jsonb_array_elements_text(p_data->'permissions') AS items(value);

      IF EXISTS (
        SELECT 1 FROM pg_catalog.unnest(v_permissions) AS requested(permission)
        WHERE NOT (requested.permission = ANY(v_ceiling))
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ADMIN_PERMISSION_OUTSIDE_ROLE_SCOPE';
      END IF;

      SELECT pg_catalog.jsonb_build_object(
        'overrides', COALESCE(
          pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object('permission', permission, 'is_allowed', is_allowed)
            ORDER BY permission
          ),
          '[]'::jsonb
        )
      ) INTO v_before
      FROM public.admin_permission_overrides
      WHERE admin_id = v_target.id;

      DELETE FROM public.admin_permission_overrides WHERE admin_id = v_target.id;
      FOREACH v_permission IN ARRAY v_ceiling LOOP
        INSERT INTO public.admin_permission_overrides (
          admin_id, permission, is_allowed, reason, updated_by, updated_at
        )
        VALUES (
          v_target.id, v_permission, v_permission = ANY(v_permissions),
          v_reason, v_actor.id, pg_catalog.now()
        );
      END LOOP;

      UPDATE public.admins
      SET session_version = session_version + 1,
          updated_at = pg_catalog.now()
      WHERE id = v_target.id
      RETURNING * INTO v_target;

      v_after := pg_catalog.jsonb_build_object(
        'permissions', to_jsonb(v_permissions),
        'reason', v_reason,
        'session_version', v_target.session_version
      );
      v_action := 'PERMISSIONS_UPDATED';
    ELSE
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'UNSUPPORTED_ADMIN_LIFECYCLE_ACTION';
    END IF;

    IF v_action <> 'PERMISSIONS_UPDATED' THEN
      v_after := pg_catalog.jsonb_build_object(
        'id', v_target.id, 'username', v_target.username, 'email', v_target.email,
        'nama_admin', v_target.nama_admin, 'no_wa', v_target.no_wa,
        'role', v_target.role, 'is_active', v_target.is_active,
        'session_version', v_target.session_version,
        'must_change_password', v_target.must_change_password,
        'reason', v_reason
      );
    END IF;

    INSERT INTO public.admin_lifecycle_audit (
      target_admin_id, actor_admin_id, action, before_data, after_data
    ) VALUES (
      v_target.id, v_actor.id, v_action, v_before, v_after
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'action', v_action,
    'admin', pg_catalog.jsonb_build_object(
      'id', v_target.id,
      'username', v_target.username,
      'email', v_target.email,
      'no_wa', v_target.no_wa,
      'nama_admin', v_target.nama_admin,
      'role', v_target.role,
      'is_active', v_target.is_active,
      'created_at', v_target.created_at,
      'disabled_at', v_target.disabled_at,
      'must_change_password', v_target.must_change_password,
      'session_version', v_target.session_version
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_lifecycle_manage(uuid, integer, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_lifecycle_manage(uuid, integer, text, uuid, jsonb) TO service_role;

\n