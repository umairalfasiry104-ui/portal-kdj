-- PRD v1.0 (2026-12-18): separate Finance from document verification.
-- CR/CIR required before application to any hosted database.
-- This migration changes role authorization only; it does not create Admin accounts
-- and does not alter applicant, payment, invoice, receipt, or outbox records.

BEGIN;

ALTER TABLE public.admins
    DROP CONSTRAINT IF EXISTS admins_role_check;

ALTER TABLE public.admins
    ADD CONSTRAINT admins_role_check
    CHECK (role IN (
        'Super Admin',
        'Admin Verifikator',
        'Admin Konsultan',
        'Admin Keuangan',
        'Admin Viewer'
    ));

-- Preserve SECURITY DEFINER function bodies and ACLs. Financial permissions
-- are transferred from Verifikator to Finance. Status-notification retry is
-- restricted to Super Admin because the PRD role matrix does not grant it to Finance.
-- Fail closed if any audited predicate differs; do not apply a partial migration.
DO $role_boundary$
DECLARE
    v_signature regprocedure;
    v_definition text;
    v_old_predicate constant text := 'IN (''Super Admin'', ''Admin Verifikator'')';
    v_finance_predicate constant text := 'IN (''Super Admin'', ''Admin Keuangan'')';
    v_super_admin_predicate constant text := 'IN (''Super Admin'')';
    v_finance_signatures constant regprocedure[] := ARRAY[
        'public.kdj_admin_review_registration_payment(uuid,uuid,text,text,uuid)'::regprocedure,
        'public.kdj_admin_reopen_registration_payment(uuid,timestamp with time zone,text,uuid)'::regprocedure,
        'public.kdj_admin_review_departure_installment(uuid,text,uuid,text)'::regprocedure
    ];
    v_retry_signature constant regprocedure :=
        'public.kdj_retry_registration_status_notification(uuid,boolean,uuid,text)'::regprocedure;
BEGIN
    FOREACH v_signature IN ARRAY v_finance_signatures LOOP
        v_definition := pg_catalog.pg_get_functiondef(v_signature);

        IF pg_catalog.strpos(v_definition, v_old_predicate) = 0 THEN
            RAISE EXCEPTION
                'Expected Finance role predicate not found in %. Migration aborted.',
                v_signature;
        END IF;

        v_definition := pg_catalog.replace(
            v_definition,
            v_old_predicate,
            v_finance_predicate
        );

        EXECUTE v_definition;
    END LOOP;

    v_definition := pg_catalog.pg_get_functiondef(v_retry_signature);

    IF pg_catalog.strpos(v_definition, v_old_predicate) = 0 THEN
        RAISE EXCEPTION
            'Expected Super Admin-only notification retry predicate not found in %. Migration aborted.',
            v_retry_signature;
    END IF;

    v_definition := pg_catalog.replace(
        v_definition,
        v_old_predicate,
        v_super_admin_predicate
    );

    EXECUTE v_definition;
END;
$role_boundary$;

COMMENT ON CONSTRAINT admins_role_check ON public.admins IS
    'Canonical KDJ Admin roles per PRD v1.0, including separate Admin Keuangan.';

COMMIT;
