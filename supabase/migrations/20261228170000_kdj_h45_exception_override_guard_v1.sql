-- Delta C: enforce per-account H-45 permission denials in both exception RPCs.
-- Preserves the complete D-03a2 business logic and the installed function ACL/owner.
BEGIN;

DO $delta_c_patch$
DECLARE
    v_definition text;
    v_marker constant text := E'    IF NOT FOUND THEN\n        RAISE EXCEPTION USING ERRCODE = ''42501'', MESSAGE = ''H45_EXCEPTION_ADMIN_ROLE_REQUIRED'';\n    END IF;';
    v_replacement text := v_marker || E'\n\n    IF v_admin.role = ''Admin Keuangan''\n       AND EXISTS (\n           SELECT 1\n           FROM public.admin_permission_overrides\n           WHERE admin_id = v_admin.id\n             AND permission = ''pendaftar.finance.h45_exception.approve''\n             AND is_allowed IS FALSE\n       ) THEN\n        RAISE EXCEPTION USING ERRCODE = ''42501'', MESSAGE = ''H45_EXCEPTION_PERMISSION_DENIED'';\n    END IF;';
    v_occurrences integer;
    v_before_owner oid;
    v_before_acl aclitem[];
    v_before_config text[];
    v_before_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
      INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.kdj_admin_set_departure_h45_exception(uuid,date,text,uuid)'::pg_catalog.regprocedure;

    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    v_occurrences := (
        pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, v_marker, ''))
    ) / pg_catalog.length(v_marker);

    IF v_definition IS NULL OR v_occurrences <> 1
       OR v_before_security IS DISTINCT FROM true
       OR NOT EXISTS (
            SELECT 1
              FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
             WHERE cfg = 'search_path=""'
       ) THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_C_SET_H45_OVERRIDE_GUARD_SOURCE_MISMATCH';
    END IF;

    v_definition := pg_catalog.replace(v_definition, v_marker, v_replacement);
    EXECUTE v_definition;

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
      INTO v_after_owner, v_after_acl, v_after_config, v_after_security
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.kdj_admin_set_departure_h45_exception(uuid,date,text,uuid)'::pg_catalog.regprocedure;

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_C_SET_H45_SECURITY_METADATA_CHANGED';
    END IF;

    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
      INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.kdj_admin_revoke_departure_h45_exception(uuid,text,uuid)'::pg_catalog.regprocedure;

    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    v_occurrences := (
        pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, v_marker, ''))
    ) / pg_catalog.length(v_marker);

    IF v_definition IS NULL OR v_occurrences <> 1
       OR v_before_security IS DISTINCT FROM true
       OR NOT EXISTS (
            SELECT 1
              FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
             WHERE cfg = 'search_path=""'
       ) THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_C_REVOKE_H45_OVERRIDE_GUARD_SOURCE_MISMATCH';
    END IF;

    v_definition := pg_catalog.replace(v_definition, v_marker, v_replacement);
    EXECUTE v_definition;

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
      INTO v_after_owner, v_after_acl, v_after_config, v_after_security
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.kdj_admin_revoke_departure_h45_exception(uuid,text,uuid)'::pg_catalog.regprocedure;

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_C_REVOKE_H45_SECURITY_METADATA_CHANGED';
    END IF;
END;
$delta_c_patch$;

REVOKE ALL ON FUNCTION public.kdj_admin_set_departure_h45_exception(uuid,date,text,uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_revoke_departure_h45_exception(uuid,text,uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_set_departure_h45_exception(uuid,date,text,uuid)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_revoke_departure_h45_exception(uuid,text,uuid)
    TO service_role;

DO $delta_c_post_check$
DECLARE
    v_signature regprocedure;
    v_definition text;
    v_security boolean;
    v_config text[];
BEGIN
    FOREACH v_signature IN ARRAY ARRAY[
        'public.kdj_admin_set_departure_h45_exception(uuid,date,text,uuid)'::regprocedure,
        'public.kdj_admin_revoke_departure_h45_exception(uuid,text,uuid)'::regprocedure
    ] LOOP
        SELECT pg_catalog.pg_get_functiondef(p.oid), p.prosecdef, p.proconfig
          INTO v_definition, v_security, v_config
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = v_signature;

        v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

        IF v_security IS DISTINCT FROM true
           OR NOT EXISTS (
                SELECT 1
                  FROM pg_catalog.unnest(COALESCE(v_config, ARRAY[]::text[])) AS cfg
                 WHERE cfg = 'search_path=""'
           )
           OR pg_catalog.strpos(v_definition, 'public.admin_permission_overrides') = 0
           OR pg_catalog.strpos(v_definition, 'pendaftar.finance.h45_exception.approve') = 0
           OR pg_catalog.strpos(v_definition, 'is_allowed IS FALSE') = 0
           OR pg_catalog.strpos(v_definition, 'H45_EXCEPTION_PERMISSION_DENIED') = 0
           OR pg_catalog.strpos(v_definition, 'IF v_admin.role = ''Admin Keuangan''') = 0 THEN
            RAISE EXCEPTION USING
                ERRCODE = '55000',
                MESSAGE = 'KDJ_DELTA_C_H45_OVERRIDE_GUARD_POST_CHECK_FAILED';
        END IF;

        IF pg_catalog.has_function_privilege('anon', v_signature, 'EXECUTE')
           OR pg_catalog.has_function_privilege('authenticated', v_signature, 'EXECUTE')
           OR NOT pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE') THEN
            RAISE EXCEPTION USING
                ERRCODE = '55000',
                MESSAGE = 'KDJ_DELTA_C_H45_RPC_ACL_POST_CHECK_FAILED';
        END IF;
    END LOOP;
END;
$delta_c_post_check$;

COMMIT;
