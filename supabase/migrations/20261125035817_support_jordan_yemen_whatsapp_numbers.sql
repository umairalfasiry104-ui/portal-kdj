-- KDJ international WhatsApp phone scope: Indonesia, Jordan, and Yemen.
-- Canonical keys: Indonesia 08..., Jordan 9627..., Yemen 967(70|71|72|73|77)... .
-- Existing Indonesian keys are preserved; no other country code is accepted.

BEGIN;

CREATE OR REPLACE FUNCTION private.kdj_normalize_supported_phone(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE
    v_digits text;
BEGIN
    IF p_raw IS NULL THEN
        RETURN NULL;
    END IF;

    v_digits := pg_catalog.regexp_replace(p_raw, '[^0-9]', '', 'g');
    IF pg_catalog.left(v_digits, 2) = '00' THEN
        v_digits := pg_catalog.substr(v_digits, 3);
    END IF;

    -- Indonesia: preserve the historical local key.
    IF pg_catalog.left(v_digits, 2) = '62' THEN
        v_digits := '0' || pg_catalog.substr(v_digits, 3);
    ELSIF v_digits ~ '^8[0-9]{8,13}$' THEN
        v_digits := '0' || v_digits;
    END IF;

    IF v_digits ~ '^08[0-9]{8,13}$' THEN
        RETURN v_digits;
    END IF;

    -- Domestic 072 and 077 overlap across Jordan/Yemen; require a country code.
    -- Unambiguous Jordan domestic mobile blocks: 074-076, 078, 079.
    IF v_digits ~ '^07[45689][0-9]{7}$' THEN
        RETURN '962' || pg_catalog.substr(v_digits, 2);
    END IF;
    IF v_digits ~ '^9627[0-9]{8}$' THEN
        RETURN v_digits;
    END IF;

    -- Unambiguous Yemen domestic blocks: 070, 071, 073. 072/077 require +967.
    IF v_digits ~ '^0(70|71|73)[0-9]{7}$' THEN
        RETURN '967' || pg_catalog.substr(v_digits, 2);
    END IF;
    IF v_digits ~ '^967(70|71|72|73|77)[0-9]{7}$' THEN
        RETURN v_digits;
    END IF;

    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.kdj_supported_phone_aliases(p_phone text)
RETURNS text[]
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE
    v_phone text;
    v_national text;
BEGIN
    v_phone := private.kdj_normalize_supported_phone(p_phone);
    IF v_phone IS NULL THEN
        RETURN ARRAY[]::text[];
    END IF;

    IF v_phone LIKE '08%' THEN
        RETURN ARRAY[
            v_phone,
            '62' || pg_catalog.substr(v_phone, 2),
            '+62' || pg_catalog.substr(v_phone, 2)
        ];
    END IF;

    IF v_phone LIKE '962%' THEN
        v_national := '0' || pg_catalog.substr(v_phone, 4);
        IF v_national ~ '^07[45689][0-9]{7}$' THEN
            RETURN ARRAY[v_phone, '+' || v_phone, v_national];
        END IF;
        RETURN ARRAY[v_phone, '+' || v_phone];
    END IF;

    IF v_phone LIKE '967%' THEN
        v_national := '0' || pg_catalog.substr(v_phone, 4);
        IF v_national ~ '^0(70|71|73)[0-9]{7}$' THEN
            RETURN ARRAY[v_phone, '+' || v_phone, v_national];
        END IF;
        RETURN ARRAY[v_phone, '+' || v_phone];
    END IF;

    RETURN ARRAY[]::text[];
END;
$function$;

-- The helpers are internal implementation details. Public RPCs invoke them
-- from existing SECURITY DEFINER functions owned by the database owner.
REVOKE ALL ON FUNCTION private.kdj_normalize_supported_phone(text)
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.kdj_supported_phone_aliases(text)
    FROM PUBLIC, anon, authenticated, service_role;

-- Keep the existing Indonesia length limits while permitting canonical Jordan
-- and Yemen numbers in all phone_local / WhatsApp check constraints.
ALTER TABLE private.booking_customer_approvals
    DROP CONSTRAINT booking_customer_approvals_phone;
ALTER TABLE private.booking_customer_approvals
    ADD CONSTRAINT booking_customer_approvals_phone
    CHECK (customer_phone ~ '^(08[0-9]{8,13}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$') NOT VALID;
ALTER TABLE private.booking_customer_approvals
    VALIDATE CONSTRAINT booking_customer_approvals_phone;

ALTER TABLE public.wa_contact_identity_map
    DROP CONSTRAINT wa_contact_identity_map_phone_local_check;
ALTER TABLE public.wa_contact_identity_map
    ADD CONSTRAINT wa_contact_identity_map_phone_local_check
    CHECK (phone_local ~ '^(08[0-9]{8,13}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$') NOT VALID;
ALTER TABLE public.wa_contact_identity_map
    VALIDATE CONSTRAINT wa_contact_identity_map_phone_local_check;

ALTER TABLE public.pendaftar
    DROP CONSTRAINT pendaftar_parent_guardian_wa_local_check;
ALTER TABLE public.pendaftar
    ADD CONSTRAINT pendaftar_parent_guardian_wa_local_check
    CHECK (
        no_wa_orang_tua_wali IS NULL
        OR no_wa_orang_tua_wali::text ~ '^(08[0-9]{8,13}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'
    ) NOT VALID;
ALTER TABLE public.pendaftar
    VALIDATE CONSTRAINT pendaftar_parent_guardian_wa_local_check;

ALTER TABLE public.kdj_followup_consent_events
    DROP CONSTRAINT kdj_followup_consent_events_phone_local_check;
ALTER TABLE public.kdj_followup_consent_events
    ADD CONSTRAINT kdj_followup_consent_events_phone_local_check
    CHECK (phone_local ~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$') NOT VALID;
ALTER TABLE public.kdj_followup_consent_events
    VALIDATE CONSTRAINT kdj_followup_consent_events_phone_local_check;

ALTER TABLE public.kdj_followup_control_events
    DROP CONSTRAINT kdj_followup_control_events_phone_local_check;
ALTER TABLE public.kdj_followup_control_events
    ADD CONSTRAINT kdj_followup_control_events_phone_local_check
    CHECK (phone_local ~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$') NOT VALID;
ALTER TABLE public.kdj_followup_control_events
    VALIDATE CONSTRAINT kdj_followup_control_events_phone_local_check;

ALTER TABLE public.kdj_followup_jobs
    DROP CONSTRAINT kdj_followup_jobs_phone_local_check;
ALTER TABLE public.kdj_followup_jobs
    ADD CONSTRAINT kdj_followup_jobs_phone_local_check
    CHECK (phone_local ~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$') NOT VALID;
ALTER TABLE public.kdj_followup_jobs
    VALIDATE CONSTRAINT kdj_followup_jobs_phone_local_check;

ALTER TABLE public.kdj_followup_profiles
    DROP CONSTRAINT kdj_followup_profiles_phone_local_check;
ALTER TABLE public.kdj_followup_profiles
    ADD CONSTRAINT kdj_followup_profiles_phone_local_check
    CHECK (phone_local ~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$') NOT VALID;
ALTER TABLE public.kdj_followup_profiles
    VALIDATE CONSTRAINT kdj_followup_profiles_phone_local_check;

ALTER TABLE public.kdj_lead_qualification_events
    DROP CONSTRAINT kdj_lead_qualification_events_phone_local_check;
ALTER TABLE public.kdj_lead_qualification_events
    ADD CONSTRAINT kdj_lead_qualification_events_phone_local_check
    CHECK (phone_local ~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$') NOT VALID;
ALTER TABLE public.kdj_lead_qualification_events
    VALIDATE CONSTRAINT kdj_lead_qualification_events_phone_local_check;

-- Rewrite only the audited function fragments. Exact-match counts are asserted
-- so a schema drift fails the migration instead of silently leaving old rules.
CREATE TEMP TABLE pg_temp.kdj_phone_source_patches (
    function_oid oid NOT NULL,
    old_text text NOT NULL,
    new_text text NOT NULL,
    expected_count integer NOT NULL
) ON COMMIT DROP;

INSERT INTO pg_temp.kdj_phone_source_patches VALUES
(
    to_regprocedure('public.kdj_otp_request_atomic(text,text,timestamp with time zone,text)')::oid,
    'p_phone_local IS NULL OR p_phone_local !~ ''^08[0-9]{8,13}$''',
    'p_phone_local IS NULL OR private.kdj_normalize_supported_phone(p_phone_local) IS DISTINCT FROM p_phone_local',
    1
),
(
    to_regprocedure('public.kdj_otp_request_atomic(text,text,timestamp with time zone,text)')::oid,
    E'v_candidates := ARRAY[\n    p_phone_local,\n    ''62'' || pg_catalog.substr(p_phone_local, 2),\n    ''+62'' || pg_catalog.substr(p_phone_local, 2)\n  ];',
    'v_candidates := private.kdj_supported_phone_aliases(p_phone_local);',
    1
),
(
    to_regprocedure('public.kdj_otp_verify_atomic(text,text,text,integer,integer)')::oid,
    'p_phone_local IS NULL OR p_phone_local !~ ''^08[0-9]{8,13}$''',
    'p_phone_local IS NULL OR private.kdj_normalize_supported_phone(p_phone_local) IS DISTINCT FROM p_phone_local',
    1
),
(
    to_regprocedure('public.kdj_otp_verify_atomic(text,text,text,integer,integer)')::oid,
    E'v_candidates := ARRAY[\n    p_phone_local,\n    ''62'' || pg_catalog.substr(p_phone_local, 2),\n    ''+62'' || pg_catalog.substr(p_phone_local, 2)\n  ];',
    'v_candidates := private.kdj_supported_phone_aliases(p_phone_local);',
    1
),
(
    to_regprocedure('public.kdj_admin_create_booking_attested(text,uuid,integer,text,text,text,timestamp with time zone,text,bigint,uuid,text)')::oid,
    'p_no_wa !~ ''^08[0-9]{8,13}$''',
    'private.kdj_normalize_supported_phone(p_no_wa) IS DISTINCT FROM p_no_wa',
    1
),
(
    to_regprocedure('public.kdj_prepare_booking_approval(text,uuid,uuid,integer,text,text,text,bigint,text,text,text,text,smallint,smallint,text,uuid,text)')::oid,
    'p_customer_phone !~ ''^08[0-9]{8,13}$''',
    'private.kdj_normalize_supported_phone(p_customer_phone) IS DISTINCT FROM p_customer_phone',
    1
),
(
    to_regprocedure('public.kdj_get_pending_booking_approval(text,text,text,text,bigint,uuid,text)')::oid,
    'p_customer_phone !~ ''^08[0-9]{8,13}$''',
    'private.kdj_normalize_supported_phone(p_customer_phone) IS DISTINCT FROM p_customer_phone',
    1
),
(
    to_regprocedure('public.kdj_record_followup_inbound(text,text,timestamp with time zone)')::oid,
    'p_phone_local !~ ''^08[0-9]{8,11}$''',
    'p_phone_local !~ ''^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$''',
    1
),
(
    to_regprocedure('public.kdj_record_lead_qualification_recommendation(text,text,text,text,text)')::oid,
    'p_phone_local !~ ''^08[0-9]{8,11}$''',
    'p_phone_local !~ ''^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$''',
    1
),
(
    to_regprocedure('public.kdj_save_followup_conversation_state(text,jsonb,text)')::oid,
    'p_phone_local !~ ''^08[0-9]{8,11}$''',
    'p_phone_local !~ ''^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$''',
    1
),
(
    to_regprocedure('public.kdj_set_followup_consent(text,boolean,text,text,text,jsonb)')::oid,
    'p_phone_local !~ ''^08[0-9]{8,11}$''',
    'p_phone_local !~ ''^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$''',
    1
),
(
    to_regprocedure('public.kdj_cancel_followups_for_lifecycle_change()')::oid,
    E'IF pg_catalog.left(v_digits, 2) = ''62'' THEN\n        v_phone_local := ''0'' || pg_catalog.substr(v_digits, 3);\n    ELSIF pg_catalog.left(v_digits, 1) = ''8'' THEN\n        v_phone_local := ''0'' || v_digits;\n    ELSE\n        v_phone_local := v_digits;\n    END IF;\n\n    IF v_phone_local !~ ''^08[0-9]{8,11}$'' THEN\n        RETURN NEW;\n    END IF;',
    E'v_phone_local := private.kdj_normalize_supported_phone(NEW.no_wa);\n\n    IF v_phone_local IS NULL\n       OR v_phone_local !~ ''^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'' THEN\n        RETURN NEW;\n    END IF;',
    1
),
(
    to_regprocedure('public.kdj_followup_stop_from_booking()')::oid,
    E'IF NEW.no_wa ~ ''^08[0-9]{8,11}$'' THEN\n    v_phone_local := NEW.no_wa;\n  ELSIF NEW.no_wa ~ ''^62[0-9]{8,11}$'' THEN\n    v_phone_local := ''0'' || pg_catalog.substr(NEW.no_wa,3);\n  ELSE\n    RETURN NEW;\n  END IF;',
    E'v_phone_local := private.kdj_normalize_supported_phone(NEW.no_wa);\n  IF v_phone_local IS NULL\n     OR v_phone_local !~ ''^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'' THEN\n    RETURN NEW;\n  END IF;',
    1
),
(
    to_regprocedure('public.kdj_followup_stop_from_document()')::oid,
    E'IF v_no_wa ~ ''^08[0-9]{8,11}$'' THEN\n    v_phone_local := v_no_wa;\n  ELSIF v_no_wa ~ ''^62[0-9]{8,11}$'' THEN\n    v_phone_local := ''0'' || pg_catalog.substr(v_no_wa,3);\n  ELSE\n    RETURN NEW;\n  END IF;',
    E'v_phone_local := private.kdj_normalize_supported_phone(v_no_wa);\n  IF v_phone_local IS NULL\n     OR v_phone_local !~ ''^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'' THEN\n    RETURN NEW;\n  END IF;',
    1
),
(
    to_regprocedure('public.kdj_followup_stop_from_pendaftar()')::oid,
    E'IF NEW.no_wa ~ ''^08[0-9]{8,11}$'' THEN\n    v_phone_local := NEW.no_wa;\n  ELSIF NEW.no_wa ~ ''^62[0-9]{8,11}$'' THEN\n    v_phone_local := ''0'' || pg_catalog.substr(NEW.no_wa,3);\n  ELSE\n    RETURN NEW;\n  END IF;',
    E'v_phone_local := private.kdj_normalize_supported_phone(NEW.no_wa);\n  IF v_phone_local IS NULL\n     OR v_phone_local !~ ''^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'' THEN\n    RETURN NEW;\n  END IF;',
    1
),
(
    to_regprocedure('public.kdj_evaluate_followup_eligibility(integer)')::oid,
    'p.no_wa IN (v_candidate_phone,''62''||pg_catalog.substr(v_candidate_phone,2))',
    'p.no_wa = ANY(private.kdj_supported_phone_aliases(v_candidate_phone))',
    2
),
(
    to_regprocedure('public.kdj_generate_admin_daily_report(date)')::oid,
    E'            CASE\n                WHEN raw_phone.digits LIKE ''62%'' THEN ''0'' || pg_catalog.substr(raw_phone.digits, 3)\n                WHEN raw_phone.digits LIKE ''8%'' THEN ''0'' || raw_phone.digits\n                ELSE raw_phone.digits\n            END AS phone_local',
    '            private.kdj_normalize_supported_phone(raw_phone.digits) AS phone_local',
    2
),
(
    to_regprocedure('public.kdj_generate_admin_daily_report(date)')::oid,
    'phone_local ~ ''^08[0-9]{8,13}$''',
    'phone_local ~ ''^(08[0-9]{8,13}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$''',
    2
);

DO $apply_phone_source_patches$
DECLARE
    v_patch record;
    v_definition text;
    v_matches integer;
BEGIN
    FOR v_patch IN
        SELECT function_oid, old_text, new_text, expected_count
        FROM pg_temp.kdj_phone_source_patches
    LOOP
        v_definition := pg_catalog.replace(
            pg_catalog.pg_get_functiondef(v_patch.function_oid),
            E'\r\n',
            E'\n'
        );

        v_matches := (
            pg_catalog.length(v_definition)
            - pg_catalog.length(pg_catalog.replace(v_definition, v_patch.old_text, ''))
        ) / pg_catalog.length(v_patch.old_text);

        IF v_matches <> v_patch.expected_count THEN
            RAISE EXCEPTION
                'KDJ international phone migration aborted: function % expected % source matches, found %',
                v_patch.function_oid::regprocedure,
                v_patch.expected_count,
                v_matches;
        END IF;

        v_definition := pg_catalog.replace(v_definition, v_patch.old_text, v_patch.new_text);
        EXECUTE v_definition;
    END LOOP;
END;
$apply_phone_source_patches$;

COMMIT;
