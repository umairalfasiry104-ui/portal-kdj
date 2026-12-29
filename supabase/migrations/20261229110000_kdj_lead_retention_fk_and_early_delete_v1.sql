-- Forward hardening for PR #18 retention and explicitly empty early manual lead deletion.
-- The historical PR #18 migration is intentionally left unchanged.
BEGIN;

CREATE OR REPLACE FUNCTION public.kdj_lead_retention_pendaftar_fk_blockers(
    p_pendaftar_id uuid
)
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_blockers text[] := ARRAY[]::text[];
BEGIN
    IF p_pendaftar_id IS NULL THEN
        RETURN ARRAY['INVALID_PENDAFTAR_ID']::text[];
    END IF;

    IF EXISTS (SELECT 1 FROM public.dokumen_pendaftar x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_DOKUMEN_PENDAFTAR');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_business_event_notification_outbox x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_BUSINESS_EVENT_NOTIFICATION_OUTBOX');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_conversation_messages x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_CONVERSATION_MESSAGES');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_departure_installments x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_DEPARTURE_INSTALLMENTS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_departure_orders x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_DEPARTURE_ORDERS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_departure_payment_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_DEPARTURE_PAYMENT_EVENTS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_financial_documents x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_FINANCIAL_DOCUMENTS');
    END IF;
    IF EXISTS (
        SELECT 1
        FROM public.kdj_financial_document_outbox o
        JOIN public.kdj_financial_documents d ON d.id = o.document_id
        WHERE d.pendaftar_id = p_pendaftar_id
    ) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_FINANCIAL_DOCUMENT_OUTBOX');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_handover_sessions x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_HANDOVER_SESSIONS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_pendaftar_archive_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_PENDAFTAR_ARCHIVE_EVENTS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_registration_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_REGISTRATION_EVENTS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_registration_payment_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_REGISTRATION_PAYMENT_EVENTS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_registration_payments x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_REGISTRATION_PAYMENTS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_registration_status_notification_outbox x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_REGISTRATION_STATUS_NOTIFICATION_OUTBOX');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_student_progress x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_STUDENT_PROGRESS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_student_progress_document_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_STUDENT_PROGRESS_DOCUMENT_EVENTS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_student_progress_documents x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_STUDENT_PROGRESS_DOCUMENTS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_student_progress_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_STUDENT_PROGRESS_EVENTS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.refund_requests x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_REFUND_REQUESTS');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_pendaftar_email_change_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_PENDAFTAR_EMAIL_CHANGE_EVENTS');
    END IF;

    RETURN v_blockers;
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_lead_retention_pendaftar_fk_blockers(uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_lead_retention_pendaftar_fk_blockers(uuid)
    TO service_role;

-- Replace the historical preview entrypoint with a wrapper. The legacy function
-- still performs PR #18 candidate/age/consent/schedule checks; this wrapper adds
-- the complete direct-FK and financial-outbox blocker pass.
ALTER FUNCTION public.kdj_system_prepare_lead_retention_batch()
    RENAME TO kdj_system_prepare_lead_retention_batch_legacy_v1;

REVOKE ALL ON FUNCTION public.kdj_system_prepare_lead_retention_batch_legacy_v1()
    FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.kdj_system_prepare_lead_retention_batch()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_batch_id uuid;
    v_total integer := 0;
    v_eligible integer := 0;
    v_blocked integer := 0;
BEGIN
    v_batch_id := public.kdj_system_prepare_lead_retention_batch_legacy_v1();

    UPDATE public.kdj_lead_retention_batch_items i
    SET status = 'BLOCKED',
        block_reason = 'RELATED_FK_BLOCKED:' ||
            pg_catalog.array_to_string(
                public.kdj_lead_retention_pendaftar_fk_blockers(i.pendaftar_id),
                ','
            ),
        updated_at = pg_catalog.now()
    WHERE i.batch_id = v_batch_id
      AND i.entity_type = 'PENDAFTAR'
      AND i.status = 'ELIGIBLE'
      AND pg_catalog.cardinality(
            public.kdj_lead_retention_pendaftar_fk_blockers(i.pendaftar_id)
          ) > 0;

    SELECT
        pg_catalog.count(*)::integer,
        pg_catalog.count(*) FILTER (WHERE status = 'ELIGIBLE')::integer,
        pg_catalog.count(*) FILTER (WHERE status = 'BLOCKED')::integer
    INTO v_total, v_eligible, v_blocked
    FROM public.kdj_lead_retention_batch_items
    WHERE batch_id = v_batch_id;

    UPDATE public.kdj_lead_retention_batches b
    SET total_items = v_total,
        eligible_items = v_eligible,
        blocked_items = v_blocked,
        preview_summary = pg_catalog.jsonb_build_object(
            'total', v_total,
            'eligible', v_eligible,
            'blocked', v_blocked,
            'blocked_by_reason', (
                SELECT COALESCE(pg_catalog.jsonb_object_agg(reason, item_count), '{}'::jsonb)
                FROM (
                    SELECT block_reason AS reason, pg_catalog.count(*) AS item_count
                    FROM public.kdj_lead_retention_batch_items
                    WHERE batch_id = v_batch_id AND block_reason IS NOT NULL
                    GROUP BY block_reason
                ) reasons
            ),
            'retention_months', 12,
            'cutoff_at', b.cutoff_at
        ),
        updated_at = pg_catalog.now()
    WHERE b.id = v_batch_id;

    RETURN v_batch_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_system_prepare_lead_retention_batch()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_system_prepare_lead_retention_batch()
    TO service_role;

-- The new execution entrypoint locks each applicant before inspecting all
-- incoming references. Referenced rows cause an explicit BLOCKED item and
-- never reach the legacy DELETE statement.
ALTER FUNCTION public.kdj_admin_execute_lead_retention_batch(uuid, uuid, text)
    RENAME TO kdj_admin_execute_lead_retention_batch_legacy_v1;

REVOKE ALL ON FUNCTION public.kdj_admin_execute_lead_retention_batch_legacy_v1(uuid, uuid, text)
    FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_execute_lead_retention_batch(
    p_actor_admin_id uuid,
    p_batch_id uuid,
    p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_batch public.kdj_lead_retention_batches%ROWTYPE;
    v_item public.kdj_lead_retention_batch_items%ROWTYPE;
    v_pendaftar public.pendaftar%ROWTYPE;
    v_blockers text[];
    v_fk_blocked integer := 0;
    v_result jsonb;
    v_total_blocked integer := 0;
BEGIN
    IF p_actor_admin_id IS NULL OR p_batch_id IS NULL
       OR p_reason IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 5 AND 500 THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'INVALID_RETENTION_EXECUTION';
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
            MESSAGE = 'LEAD_RETENTION_FORBIDDEN';
    END IF;

    SELECT *
    INTO v_batch
    FROM public.kdj_lead_retention_batches
    WHERE id = p_batch_id
    FOR UPDATE;

    IF NOT FOUND OR v_batch.status <> 'APPROVED'
       OR v_batch.approved_at < pg_catalog.now() - interval '30 days' THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'LEAD_RETENTION_BATCH_NOT_EXECUTABLE';
    END IF;

    FOR v_item IN
        SELECT *
        FROM public.kdj_lead_retention_batch_items
        WHERE batch_id = p_batch_id
          AND status = 'ELIGIBLE'
          AND entity_type = 'PENDAFTAR'
        ORDER BY created_at
        FOR UPDATE
    LOOP
        SELECT *
        INTO v_pendaftar
        FROM public.pendaftar
        WHERE id = v_item.pendaftar_id
        FOR UPDATE;

        IF NOT FOUND THEN
            v_blockers := ARRAY['PENDAFTAR_NOT_FOUND']::text[];
        ELSE
            v_blockers := public.kdj_lead_retention_pendaftar_fk_blockers(v_pendaftar.id);
        END IF;

        IF pg_catalog.cardinality(v_blockers) > 0 THEN
            UPDATE public.kdj_lead_retention_batch_items
            SET status = 'BLOCKED',
                block_reason = 'RELATED_FK_BLOCKED:' || pg_catalog.array_to_string(v_blockers, ','),
                updated_at = pg_catalog.now()
            WHERE id = v_item.id;
            v_fk_blocked := v_fk_blocked + 1;
        END IF;
    END LOOP;

    v_result := public.kdj_admin_execute_lead_retention_batch_legacy_v1(
        p_actor_admin_id,
        p_batch_id,
        p_reason
    );

    v_total_blocked := COALESCE((v_result->>'blocked')::integer, 0) + v_fk_blocked;
    v_result := pg_catalog.jsonb_set(v_result, '{blocked}', pg_catalog.to_jsonb(v_total_blocked), true);
    v_result := pg_catalog.jsonb_set(v_result, '{fk_blocked}', pg_catalog.to_jsonb(v_fk_blocked), true);

    UPDATE public.kdj_lead_retention_batches
    SET execution_summary = pg_catalog.jsonb_set(
            pg_catalog.jsonb_set(execution_summary, '{blocked}', pg_catalog.to_jsonb(v_total_blocked), true),
            '{fk_blocked}', pg_catalog.to_jsonb(v_fk_blocked), true
        ),
        updated_at = pg_catalog.now()
    WHERE id = p_batch_id;

    RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_execute_lead_retention_batch(uuid, uuid, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_execute_lead_retention_batch(uuid, uuid, text)
    TO service_role;

-- This separate path is intentionally narrower than 12-month retention:
-- only a recent, empty "Leads Baru" test/spam/mistaken record can be removed.
CREATE OR REPLACE FUNCTION public.kdj_lock_lead_retention_legal_hold_subject()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'kdj:lead-retention:subject:' || NEW.subject_type || ':' || NEW.subject_key,
            0
        )
    );
    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_lock_lead_retention_legal_hold_subject()
    FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS kdj_lead_retention_legal_hold_subject_lock
    ON public.kdj_lead_retention_legal_holds;

CREATE TRIGGER kdj_lead_retention_legal_hold_subject_lock
BEFORE INSERT OR UPDATE ON public.kdj_lead_retention_legal_holds
FOR EACH ROW
EXECUTE FUNCTION public.kdj_lock_lead_retention_legal_hold_subject();

CREATE TABLE public.kdj_lead_retention_early_manual_delete_log (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    pendaftar_id uuid NOT NULL,
    retention_tier text NOT NULL DEFAULT 'EARLY_MANUAL_EMPTY'
        CHECK (retention_tier = 'EARLY_MANUAL_EMPTY'),
    age_days integer NOT NULL CHECK (age_days >= 0),
    deleted_by_admin_id uuid NOT NULL
        REFERENCES public.admins(id) ON DELETE RESTRICT,
    reason text NOT NULL
        CHECK (pg_catalog.length(pg_catalog.btrim(reason)) BETWEEN 10 AND 500),
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.kdj_lead_retention_early_manual_delete_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_lead_retention_early_manual_delete_log
    FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.kdj_reject_early_manual_delete_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '55000',
        MESSAGE = 'EARLY_MANUAL_DELETE_AUDIT_APPEND_ONLY';
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_reject_early_manual_delete_log_mutation()
    FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER kdj_lead_retention_early_manual_delete_log_immutable
BEFORE UPDATE OR DELETE ON public.kdj_lead_retention_early_manual_delete_log
FOR EACH ROW
EXECUTE FUNCTION public.kdj_reject_early_manual_delete_log_mutation();

CREATE OR REPLACE FUNCTION public.kdj_admin_preview_empty_lead_early(
    p_pendaftar_id uuid,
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
    v_blockers text[] := ARRAY[]::text[];
    v_relations text[];
    v_age_days integer;
BEGIN
    IF p_pendaftar_id IS NULL OR p_actor_admin_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'INVALID_EARLY_MANUAL_DELETE_PRECHECK';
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
            MESSAGE = 'EARLY_MANUAL_DELETE_SUPER_ADMIN_REQUIRED';
    END IF;

    SELECT *
    INTO v_pendaftar
    FROM public.pendaftar
    WHERE id = p_pendaftar_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002',
            MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;

    v_age_days := GREATEST(
        0,
        FLOOR(EXTRACT(EPOCH FROM (pg_catalog.now() - v_pendaftar.created_at)) / 86400)::integer
    );

    IF v_pendaftar.status_pendaftaran IS DISTINCT FROM 'Leads Baru' THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'STATUS_NOT_LEADS_BARU');
    END IF;
    IF v_pendaftar.created_at <= pg_catalog.now() - interval '12 months' THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'NOT_UNDER_12_MONTHS');
    END IF;
    IF EXISTS (
        SELECT 1
        FROM public.kdj_lead_retention_legal_holds h
        WHERE h.subject_type = 'PENDAFTAR'
          AND h.subject_key = pg_catalog.md5(v_pendaftar.id::text)
          AND h.is_active IS TRUE
    ) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'LEGAL_HOLD');
    END IF;

    v_relations := public.kdj_lead_retention_pendaftar_fk_blockers(v_pendaftar.id);
    v_blockers := v_blockers || v_relations;

    RETURN pg_catalog.jsonb_build_object(
        'status', CASE WHEN pg_catalog.cardinality(v_blockers) = 0 THEN 'ELIGIBLE' ELSE 'BLOCKED' END,
        'age_days', v_age_days,
        'blockers', v_blockers,
        'archive_path', CASE WHEN pg_catalog.cardinality(v_blockers) > 0 THEN '/admin/arsip' ELSE NULL END
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_preview_empty_lead_early(uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_preview_empty_lead_early(uuid, uuid)
    TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_delete_empty_lead_early(
    p_pendaftar_id uuid,
    p_actor_admin_id uuid,
    p_reason text,
    p_confirmation text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_pendaftar public.pendaftar%ROWTYPE;
    v_blockers text[];
    v_age_days integer;
BEGIN
    IF p_pendaftar_id IS NULL OR p_actor_admin_id IS NULL
       OR p_reason IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 10 AND 500
       OR p_confirmation IS DISTINCT FROM 'HAPUS DATA' THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'INVALID_EARLY_MANUAL_DELETE_REQUEST';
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
            MESSAGE = 'EARLY_MANUAL_DELETE_SUPER_ADMIN_REQUIRED';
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

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'kdj:lead-retention:subject:PENDAFTAR:' ||
            pg_catalog.md5(v_pendaftar.id::text),
            0
        )
    );

    IF v_pendaftar.status_pendaftaran IS DISTINCT FROM 'Leads Baru' THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'EARLY_MANUAL_DELETE_ONLY_LEADS_BARU';
    END IF;

    IF v_pendaftar.created_at <= pg_catalog.now() - interval '12 months' THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'EARLY_MANUAL_DELETE_REQUIRES_UNDER_12_MONTHS';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.kdj_lead_retention_legal_holds h
        WHERE h.subject_type = 'PENDAFTAR'
          AND h.subject_key = pg_catalog.md5(v_pendaftar.id::text)
          AND h.is_active IS TRUE
    ) THEN
        RETURN pg_catalog.jsonb_build_object(
            'status', 'BLOCKED',
            'blockers', ARRAY['LEGAL_HOLD']::text[],
            'archive_path', '/admin/arsip'
        );
    END IF;

    v_blockers := public.kdj_lead_retention_pendaftar_fk_blockers(v_pendaftar.id);
    IF pg_catalog.cardinality(v_blockers) > 0 THEN
        RETURN pg_catalog.jsonb_build_object(
            'status', 'BLOCKED',
            'blockers', v_blockers,
            'archive_path', '/admin/arsip'
        );
    END IF;

    v_age_days := GREATEST(
        0,
        FLOOR(EXTRACT(EPOCH FROM (pg_catalog.now() - v_pendaftar.created_at)) / 86400)::integer
    );

    INSERT INTO public.kdj_lead_retention_early_manual_delete_log (
        pendaftar_id,
        retention_tier,
        age_days,
        deleted_by_admin_id,
        reason
    )
    VALUES (
        v_pendaftar.id,
        'EARLY_MANUAL_EMPTY',
        v_age_days,
        p_actor_admin_id,
        pg_catalog.btrim(p_reason)
    );

    DELETE FROM public.pendaftar
    WHERE id = v_pendaftar.id;

    RETURN pg_catalog.jsonb_build_object(
        'status', 'DELETED',
        'retention_tier', 'EARLY_MANUAL_EMPTY',
        'age_days', v_age_days
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_delete_empty_lead_early(uuid, uuid, text, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_delete_empty_lead_early(uuid, uuid, text, text)
    TO service_role;

DO $assert_fk_retention_security$
DECLARE
    v_helper oid := 'public.kdj_lead_retention_pendaftar_fk_blockers(uuid)'::regprocedure;
    v_preview oid := 'public.kdj_admin_preview_empty_lead_early(uuid,uuid)'::regprocedure;
    v_early oid := 'public.kdj_admin_delete_empty_lead_early(uuid,uuid,text,text)'::regprocedure;
    v_exec oid := 'public.kdj_admin_execute_lead_retention_batch(uuid,uuid,text)'::regprocedure;
    v_system oid := 'public.kdj_system_prepare_lead_retention_batch()'::regprocedure;
    v_legacy_exec oid := 'public.kdj_admin_execute_lead_retention_batch_legacy_v1(uuid,uuid,text)'::regprocedure;
    v_log oid := 'public.kdj_lead_retention_early_manual_delete_log'::regclass;
    v_helper_proc pg_catalog.pg_proc%ROWTYPE;
    v_preview_proc pg_catalog.pg_proc%ROWTYPE;
    v_early_proc pg_catalog.pg_proc%ROWTYPE;
    v_exec_proc pg_catalog.pg_proc%ROWTYPE;
    v_system_proc pg_catalog.pg_proc%ROWTYPE;
BEGIN
    SELECT * INTO v_helper_proc FROM pg_catalog.pg_proc WHERE oid = v_helper;
    SELECT * INTO v_preview_proc FROM pg_catalog.pg_proc WHERE oid = v_preview;
    SELECT * INTO v_early_proc FROM pg_catalog.pg_proc WHERE oid = v_early;
    SELECT * INTO v_exec_proc FROM pg_catalog.pg_proc WHERE oid = v_exec;
    SELECT * INTO v_system_proc FROM pg_catalog.pg_proc WHERE oid = v_system;

    IF v_helper_proc.prosecdef IS NOT TRUE OR
       NOT ('search_path=""' = ANY(COALESCE(v_helper_proc.proconfig, ARRAY[]::text[]))) THEN
        RAISE EXCEPTION 'RETENTION_FK_HELPER_SECURITY_INVALID';
    END IF;
    IF v_preview_proc.prosecdef IS NOT TRUE OR
       NOT ('search_path=""' = ANY(COALESCE(v_preview_proc.proconfig, ARRAY[]::text[]))) THEN
        RAISE EXCEPTION 'EARLY_DELETE_PREVIEW_SECURITY_INVALID';
    END IF;
    IF v_early_proc.prosecdef IS NOT TRUE OR
       NOT ('search_path=""' = ANY(COALESCE(v_early_proc.proconfig, ARRAY[]::text[]))) THEN
        RAISE EXCEPTION 'EARLY_DELETE_RPC_SECURITY_INVALID';
    END IF;
    IF v_exec_proc.prosecdef IS NOT TRUE OR
       NOT ('search_path=""' = ANY(COALESCE(v_exec_proc.proconfig, ARRAY[]::text[]))) THEN
        RAISE EXCEPTION 'RETENTION_EXECUTE_WRAPPER_SECURITY_INVALID';
    END IF;
    IF v_system_proc.prosecdef IS NOT TRUE OR
       NOT ('search_path=""' = ANY(COALESCE(v_system_proc.proconfig, ARRAY[]::text[]))) THEN
        RAISE EXCEPTION 'RETENTION_PREVIEW_WRAPPER_SECURITY_INVALID';
    END IF;
    IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = v_log) THEN
        RAISE EXCEPTION 'EARLY_DELETE_AUDIT_RLS_NOT_ENABLED';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_catalog.pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'kdj_lead_retention_early_manual_delete_log'
    ) THEN
        RAISE EXCEPTION 'EARLY_DELETE_AUDIT_MUST_HAVE_ZERO_POLICIES';
    END IF;
    IF pg_catalog.has_table_privilege('anon', v_log, 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', v_log, 'SELECT')
       OR pg_catalog.has_table_privilege('service_role', v_log, 'SELECT')
       OR pg_catalog.has_table_privilege('service_role', v_log, 'INSERT')
       OR pg_catalog.has_table_privilege('service_role', v_log, 'UPDATE')
       OR pg_catalog.has_table_privilege('service_role', v_log, 'DELETE') THEN
        RAISE EXCEPTION 'EARLY_DELETE_AUDIT_ACL_TOO_BROAD';
    END IF;
    IF pg_catalog.has_function_privilege('anon', v_helper, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_helper, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', v_helper, 'EXECUTE') THEN
        RAISE EXCEPTION 'RETENTION_FK_HELPER_ACL_INVALID';
    END IF;
    IF pg_catalog.has_function_privilege('anon', v_preview, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_preview, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', v_preview, 'EXECUTE') THEN
        RAISE EXCEPTION 'EARLY_DELETE_PREVIEW_ACL_INVALID';
    END IF;
    IF pg_catalog.has_function_privilege('anon', v_early, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_early, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', v_early, 'EXECUTE') THEN
        RAISE EXCEPTION 'EARLY_DELETE_RPC_ACL_INVALID';
    END IF;
    IF NOT pg_catalog.has_function_privilege('service_role', v_exec, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', v_system, 'EXECUTE')
       OR pg_catalog.has_function_privilege('service_role', v_legacy_exec, 'EXECUTE') THEN
        RAISE EXCEPTION 'RETENTION_WRAPPER_ACL_INVALID';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger
        WHERE tgrelid = 'public.kdj_lead_retention_legal_holds'::regclass
          AND tgname = 'kdj_lead_retention_legal_hold_subject_lock'
          AND NOT tgisinternal
    ) THEN
        RAISE EXCEPTION 'LEGAL_HOLD_SUBJECT_LOCK_TRIGGER_MISSING';
    END IF;
END;
$assert_fk_retention_security$;

COMMIT;
