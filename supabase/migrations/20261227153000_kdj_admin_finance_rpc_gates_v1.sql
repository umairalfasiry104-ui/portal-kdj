BEGIN;

-- Change only the role predicates in the latest installed definitions.
-- pg_get_functiondef ensures that function bodies from later additive
-- migrations (including the superseded-document guard) remain the source.
-- CREATE OR REPLACE preserves the existing function ACLs and ownership.
DO $migration$
DECLARE
    v_definition text;
    v_old_finance_gate constant text :=
        'AND role IN (''Super Admin'', ''Admin Verifikator'')';
    v_new_finance_gate constant text :=
        'AND role IN (''Super Admin'', ''Admin Keuangan'')';
    v_old_super_admin_gate constant text := 'AND role = ''Super Admin''';
    v_occurrences integer;
BEGIN
    -- Registration payment proof approval/rejection.
    v_definition := pg_catalog.pg_get_functiondef(
        'public.kdj_admin_review_registration_payment(uuid,uuid,text,text,uuid)'::pg_catalog.regprocedure
    );
    v_occurrences := (
        pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, v_old_finance_gate, ''))
    ) / pg_catalog.length(v_old_finance_gate);
    IF v_occurrences <> 1 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_ADMIN_REVIEW_REGISTRATION_PAYMENT_ROLE_GATE_SOURCE_MISMATCH';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_old_finance_gate, v_new_finance_gate);
    EXECUTE v_definition;

    -- Reopen/extend an expired registration payment.
    v_definition := pg_catalog.pg_get_functiondef(
        'public.kdj_admin_reopen_registration_payment(uuid,timestamp with time zone,text,uuid)'::pg_catalog.regprocedure
    );
    v_occurrences := (
        pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, v_old_finance_gate, ''))
    ) / pg_catalog.length(v_old_finance_gate);
    IF v_occurrences <> 1 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_ADMIN_REOPEN_REGISTRATION_PAYMENT_ROLE_GATE_SOURCE_MISMATCH';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_old_finance_gate, v_new_finance_gate);
    EXECUTE v_definition;

    -- Review departure-package installments.
    v_definition := pg_catalog.pg_get_functiondef(
        'public.kdj_admin_review_departure_installment(uuid,text,uuid,text)'::pg_catalog.regprocedure
    );
    v_occurrences := (
        pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, v_old_finance_gate, ''))
    ) / pg_catalog.length(v_old_finance_gate);
    IF v_occurrences <> 1 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_ADMIN_REVIEW_DEPARTURE_INSTALLMENT_ROLE_GATE_SOURCE_MISMATCH';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_old_finance_gate, v_new_finance_gate);
    EXECUTE v_definition;

    -- Resend a financial document. Keep its latest ISSUED/PAID status guard.
    v_definition := pg_catalog.pg_get_functiondef(
        'public.kdj_admin_resend_financial_document(uuid,uuid,text)'::pg_catalog.regprocedure
    );
    v_occurrences := (
        pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, v_old_super_admin_gate, ''))
    ) / pg_catalog.length(v_old_super_admin_gate);
    IF v_occurrences <> 1 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_ADMIN_RESEND_FINANCIAL_DOCUMENT_ROLE_GATE_SOURCE_MISMATCH';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_old_super_admin_gate, v_new_finance_gate);
    EXECUTE v_definition;
END;
$migration$;

-- kdj_admin_reconcile_financial_document_unknown intentionally remains
-- restricted to role = 'Super Admin'.

COMMIT;
