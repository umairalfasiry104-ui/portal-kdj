-- Delta B: retire the obsolete thin H-45 trigger and preserve only general
-- departure-installment integrity checks. Documentation/cutover SQL only;
-- deliberately stored outside supabase/migrations to prevent accidental replay.
BEGIN;

DO $delta_b_empty_h45_tables$
DECLARE
    v_exception_rows bigint;
    v_event_rows bigint;
BEGIN
    SELECT pg_catalog.count(*) INTO v_exception_rows
      FROM public.kdj_departure_h45_exceptions;
    SELECT pg_catalog.count(*) INTO v_event_rows
      FROM public.kdj_departure_h45_exception_events;

    IF v_exception_rows <> 0 OR v_event_rows <> 0 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_B_OLD_H45_TABLES_NOT_EMPTY';
    END IF;
END;
$delta_b_empty_h45_tables$;

DROP TRIGGER IF EXISTS trg_kdj_enforce_departure_h45_payment_policy
    ON public.kdj_departure_installments;

DROP FUNCTION public.kdj_enforce_departure_h45_payment_policy();
DROP FUNCTION public.kdj_get_departure_payment_policy(uuid);
DROP FUNCTION public.kdj_admin_manage_departure_h45_exception(uuid,uuid,integer,text,date,text,text);

DROP TABLE public.kdj_departure_h45_exception_events;
DROP TABLE public.kdj_departure_h45_exceptions;

CREATE OR REPLACE FUNCTION public.kdj_enforce_departure_installment_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_order public.kdj_departure_orders%ROWTYPE;
BEGIN
    SELECT *
      INTO v_order
      FROM public.kdj_departure_orders
     WHERE id = NEW.order_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;

    IF NEW.pendaftar_id IS DISTINCT FROM v_order.pendaftar_id THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'INSTALLMENT_APPLICANT_ORDER_MISMATCH';
    END IF;

    IF NEW.amount_idr IS NULL
       OR NEW.amount_idr <= 0
       OR v_order.remaining_amount_idr <= 0
       OR NEW.amount_idr > v_order.remaining_amount_idr THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INSTALLMENT_EXCEEDS_REMAINING_AMOUNT';
    END IF;

    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_enforce_departure_installment_integrity()
    FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_kdj_enforce_departure_installment_integrity
    ON public.kdj_departure_installments;
CREATE TRIGGER trg_kdj_enforce_departure_installment_integrity
    BEFORE INSERT OR UPDATE OF order_id, pendaftar_id, amount_idr
    ON public.kdj_departure_installments
    FOR EACH ROW
    EXECUTE FUNCTION public.kdj_enforce_departure_installment_integrity();

DO $delta_b_post_check$
DECLARE
    v_definition text;
    v_trigger_count integer;
    v_security boolean;
    v_config text[];
BEGIN
    IF pg_catalog.to_regclass('public.kdj_departure_h45_exceptions') IS NOT NULL
       OR pg_catalog.to_regclass('public.kdj_departure_h45_exception_events') IS NOT NULL
       OR pg_catalog.to_regprocedure('public.kdj_enforce_departure_h45_payment_policy()') IS NOT NULL
       OR pg_catalog.to_regprocedure('public.kdj_get_departure_payment_policy(uuid)') IS NOT NULL
       OR pg_catalog.to_regprocedure('public.kdj_admin_manage_departure_h45_exception(uuid,uuid,integer,text,date,text,text)') IS NOT NULL
       OR EXISTS (
            SELECT 1
              FROM pg_catalog.pg_trigger AS t
             WHERE NOT t.tgisinternal
               AND t.tgrelid = 'public.kdj_departure_installments'::pg_catalog.regclass
               AND t.tgname = 'trg_kdj_enforce_departure_h45_payment_policy'
       ) THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_B_OLD_H45_OBJECTS_REMAIN';
    END IF;

    SELECT pg_catalog.pg_get_functiondef(p.oid), p.prosecdef, p.proconfig
      INTO v_definition, v_security, v_config
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.kdj_enforce_departure_installment_integrity()'::pg_catalog.regprocedure;

    SELECT pg_catalog.count(*)::integer
      INTO v_trigger_count
      FROM pg_catalog.pg_trigger AS t
     WHERE NOT t.tgisinternal
       AND t.tgrelid = 'public.kdj_departure_installments'::pg_catalog.regclass
       AND t.tgname = 'trg_kdj_enforce_departure_installment_integrity';

    IF v_definition IS NULL
       OR v_security IS DISTINCT FROM true
       OR NOT EXISTS (
            SELECT 1
              FROM pg_catalog.unnest(COALESCE(v_config, ARRAY[]::text[])) AS cfg
             WHERE cfg = 'search_path=""'
       )
       OR pg_catalog.strpos(v_definition, 'DEPARTURE_ORDER_NOT_FOUND') = 0
       OR pg_catalog.strpos(v_definition, 'INSTALLMENT_APPLICANT_ORDER_MISMATCH') = 0
       OR pg_catalog.strpos(v_definition, 'INSTALLMENT_EXCEEDS_REMAINING_AMOUNT') = 0
       OR pg_catalog.lower(v_definition) LIKE '%h45%'
       OR pg_catalog.lower(v_definition) LIKE '%confirmed_departure_date%'
       OR pg_catalog.lower(v_definition) LIKE '%exception_due_date%'
       OR pg_catalog.lower(v_definition) LIKE '%payment_restriction%'
       OR v_trigger_count <> 1 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_B_GENERAL_INTEGRITY_POST_CHECK_FAILED';
    END IF;

    IF pg_catalog.has_function_privilege('anon', 'public.kdj_enforce_departure_installment_integrity()', 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', 'public.kdj_enforce_departure_installment_integrity()', 'EXECUTE')
       OR pg_catalog.has_function_privilege('service_role', 'public.kdj_enforce_departure_installment_integrity()', 'EXECUTE') THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_DELTA_B_TRIGGER_FUNCTION_ACL_POST_CHECK_FAILED';
    END IF;
END;
$delta_b_post_check$;

COMMIT;
