-- Delta A: Finance may resend ISSUED/PAID financial documents.
-- UNKNOWN reconciliation remains Super Admin-only. Documentation/cutover SQL only;
-- deliberately stored outside supabase/migrations to prevent accidental replay.
BEGIN;

DO $delta_a_resend_gate$
DECLARE
    v_definition text;
    v_old_gate constant text := 'AND role = ''Super Admin''';
    v_new_gate constant text := 'AND role IN (''Super Admin'', ''Admin Keuangan'')';
    v_occurrences integer;
    v_before_owner oid;
    v_before_acl aclitem[];
    v_before_config text[];
    v_before_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
    v_reconcile_definition text;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
      INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.kdj_admin_resend_financial_document(uuid,uuid,text)'::pg_catalog.regprocedure;

    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    v_occurrences := (
        pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, v_old_gate, ''))
    ) / pg_catalog.length(v_old_gate);

    IF v_definition IS NULL OR v_occurrences <> 1
       OR v_before_security IS DISTINCT FROM true
       OR NOT EXISTS (
            SELECT 1
              FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
             WHERE cfg = 'search_path=""'
       ) THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_A_RESEND_GATE_SOURCE_MISMATCH';
    END IF;

    v_definition := pg_catalog.replace(v_definition, v_old_gate, v_new_gate);
    EXECUTE v_definition;

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
      INTO v_after_owner, v_after_acl, v_after_config, v_after_security
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.kdj_admin_resend_financial_document(uuid,uuid,text)'::pg_catalog.regprocedure;

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_A_RESEND_SECURITY_METADATA_CHANGED';
    END IF;

    SELECT pg_catalog.pg_get_functiondef(p.oid)
      INTO v_reconcile_definition
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.kdj_admin_reconcile_financial_document_unknown(uuid,text,text,text,uuid)'::pg_catalog.regprocedure;
    v_reconcile_definition := pg_catalog.replace(v_reconcile_definition, E'\r\n', E'\n');

    IF pg_catalog.strpos(v_reconcile_definition, 'AND role = ''Super Admin''') = 0
       OR pg_catalog.strpos(v_reconcile_definition, 'AND role IN (''Super Admin'', ''Admin Keuangan'')') > 0 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_A_RECONCILE_SUPER_ADMIN_ONLY_SOURCE_MISMATCH';
    END IF;
END;
$delta_a_resend_gate$;

REVOKE ALL ON FUNCTION public.kdj_admin_resend_financial_document(uuid,uuid,text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_resend_financial_document(uuid,uuid,text)
    TO service_role;

DO $delta_a_post_check$
DECLARE
    v_resend text;
    v_reconcile text;
    v_signature regprocedure := 'public.kdj_admin_resend_financial_document(uuid,uuid,text)'::pg_catalog.regprocedure;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid)
      INTO v_resend
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = v_signature;
    v_resend := pg_catalog.replace(v_resend, E'\r\n', E'\n');

    SELECT pg_catalog.pg_get_functiondef(p.oid)
      INTO v_reconcile
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.kdj_admin_reconcile_financial_document_unknown(uuid,text,text,text,uuid)'::pg_catalog.regprocedure;
    v_reconcile := pg_catalog.replace(v_reconcile, E'\r\n', E'\n');

    IF pg_catalog.strpos(v_resend, 'AND role IN (''Super Admin'', ''Admin Keuangan'')') = 0
       OR pg_catalog.strpos(v_resend, 'AND role = ''Super Admin''') > 0
       OR pg_catalog.strpos(v_reconcile, 'AND role = ''Super Admin''') = 0
       OR pg_catalog.strpos(v_reconcile, 'AND role IN (''Super Admin'', ''Admin Keuangan'')') > 0
       OR pg_catalog.has_function_privilege('anon', v_signature, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_signature, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE') THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_A_RESEND_GATE_POST_CHECK_FAILED';
    END IF;
END;
$delta_a_post_check$;

COMMIT;
