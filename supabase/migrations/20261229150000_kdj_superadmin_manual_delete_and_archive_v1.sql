-- Super Admin manual delete/archive and empty-lead relationship hardening.
-- The strict 20261228163000 auto-archive whitelist is intentionally untouched.
BEGIN;

CREATE TABLE public.kdj_admin_manual_delete_log (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    actor_admin_id uuid NOT NULL,
    deleted_pendaftar_id uuid NOT NULL,
    previous_status text,
    age_days integer NOT NULL CHECK (age_days >= 0),
    reason text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(reason)) BETWEEN 10 AND 500),
    include_wa_schedules boolean NOT NULL DEFAULT false,
    deleted_counts jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(deleted_counts) = 'object'),
    deleted_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE public.kdj_admin_manual_delete_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_admin_manual_delete_log FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.kdj_admin_manual_delete_context (
    transaction_id bigint NOT NULL,
    backend_pid integer NOT NULL,
    pendaftar_id uuid NOT NULL,
    actor_admin_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    PRIMARY KEY (transaction_id, backend_pid, pendaftar_id)
);
ALTER TABLE public.kdj_admin_manual_delete_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_admin_manual_delete_context FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_manual_delete_log_immutable()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'ADMIN_MANUAL_DELETE_LOG_APPEND_ONLY';
END;
$function$;
ALTER FUNCTION public.kdj_admin_manual_delete_log_immutable() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.kdj_admin_manual_delete_log_immutable() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_manual_delete_log_immutable() TO postgres;
CREATE TRIGGER trg_kdj_admin_manual_delete_log_append_only
BEFORE UPDATE OR DELETE ON public.kdj_admin_manual_delete_log
FOR EACH ROW EXECUTE FUNCTION public.kdj_admin_manual_delete_log_immutable();

-- Scope append-only exceptions to one backend, transaction and applicant.
-- All UPDATEs and every DELETE outside the trusted manual-delete RPC still fail.
CREATE OR REPLACE FUNCTION public.kdj_prevent_business_event_notification_hard_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND EXISTS (
        SELECT 1 FROM public.kdj_admin_manual_delete_context c
        WHERE c.transaction_id = pg_catalog.txid_current()
          AND c.backend_pid = pg_catalog.pg_backend_pid()
          AND c.pendaftar_id = OLD.pendaftar_id
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'BUSINESS_EVENT_NOTIFICATION_OUTBOX_APPEND_ONLY';
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_prevent_conversation_message_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND EXISTS (
        SELECT 1 FROM public.kdj_admin_manual_delete_context c
        WHERE c.transaction_id = pg_catalog.txid_current()
          AND c.backend_pid = pg_catalog.pg_backend_pid()
          AND c.pendaftar_id = OLD.pendaftar_id
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'CONVERSATION_MESSAGE_APPEND_ONLY';
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_prevent_pendaftar_archive_event_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND EXISTS (
        SELECT 1 FROM public.kdj_admin_manual_delete_context c
        WHERE c.transaction_id = pg_catalog.txid_current()
          AND c.backend_pid = pg_catalog.pg_backend_pid()
          AND c.pendaftar_id = OLD.pendaftar_id
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PENDAFTAR_ARCHIVE_EVENT_APPEND_ONLY';
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_reject_pendaftar_email_change_event_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND EXISTS (
        SELECT 1 FROM public.kdj_admin_manual_delete_context c
        WHERE c.transaction_id = pg_catalog.txid_current()
          AND c.backend_pid = pg_catalog.pg_backend_pid()
          AND c.pendaftar_id = OLD.pendaftar_id
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'PENDAFTAR_EMAIL_CHANGE_AUDIT_APPEND_ONLY';
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_prevent_student_progress_document_event_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
    IF TG_OP = 'DELETE' AND EXISTS (
        SELECT 1 FROM public.kdj_admin_manual_delete_context c
        WHERE c.transaction_id = pg_catalog.txid_current()
          AND c.backend_pid = pg_catalog.pg_backend_pid()
          AND c.pendaftar_id = OLD.pendaftar_id
    ) THEN RETURN OLD; END IF;
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_EVENT_APPEND_ONLY';
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_prevent_business_event_notification_hard_delete() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kdj_prevent_conversation_message_mutation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kdj_prevent_pendaftar_archive_event_mutation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kdj_reject_pendaftar_email_change_event_mutation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kdj_prevent_student_progress_document_event_mutation() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_prevent_business_event_notification_hard_delete() TO postgres;
GRANT EXECUTE ON FUNCTION public.kdj_prevent_conversation_message_mutation() TO postgres;
GRANT EXECUTE ON FUNCTION public.kdj_prevent_pendaftar_archive_event_mutation() TO postgres;
GRANT EXECUTE ON FUNCTION public.kdj_reject_pendaftar_email_change_event_mutation() TO postgres;
GRANT EXECUTE ON FUNCTION public.kdj_prevent_student_progress_document_event_mutation() TO postgres;

CREATE OR REPLACE FUNCTION public.kdj_lead_retention_pendaftar_fk_blockers(p_pendaftar_id uuid)
RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v_blockers text[] := ARRAY[]::text[];
    v_email text;
    v_no_wa text;
    v_aliases text[] := ARRAY[]::text[];
BEGIN
    IF p_pendaftar_id IS NULL THEN RETURN ARRAY['INVALID_PENDAFTAR_ID']::text[]; END IF;
    SELECT p.email, p.no_wa INTO v_email, v_no_wa
    FROM public.pendaftar p WHERE p.id = p_pendaftar_id;
    IF NOT FOUND THEN RETURN ARRAY['PENDAFTAR_NOT_FOUND']::text[]; END IF;
    v_aliases := private.kdj_supported_phone_aliases(v_no_wa);

    IF v_email IS NOT NULL THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'EMAIL_LINKED');
        IF EXISTS (
            SELECT 1 FROM public.kdj_email_otp_auth x
            WHERE pg_catalog.lower(pg_catalog.btrim(x.email)) = pg_catalog.lower(pg_catalog.btrim(v_email))
        ) THEN
            v_blockers := pg_catalog.array_append(v_blockers, 'EMAIL_OTP_HISTORY');
        END IF;
    END IF;
    IF pg_catalog.cardinality(v_aliases) > 0 AND EXISTS (
        SELECT 1 FROM public.jadwal_konsultasi x WHERE x.no_wa = ANY(v_aliases)
    ) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'BOOKING_SCHEDULE_HISTORY');
    END IF;
    IF pg_catalog.cardinality(v_aliases) > 0 AND EXISTS (
        SELECT 1 FROM public.booking_notification_outbox x
        WHERE x.recipient_phone = ANY(v_aliases)
           OR x.booking_id IN (SELECT j.id FROM public.jadwal_konsultasi j WHERE j.no_wa = ANY(v_aliases))
    ) THEN
        v_blockers := pg_catalog.array_append(v_blockers, 'BOOKING_NOTIFICATION_HISTORY');
    END IF;

    IF EXISTS (SELECT 1 FROM public.dokumen_pendaftar x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_DOKUMEN_PENDAFTAR'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_business_event_notification_outbox x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_BUSINESS_EVENT_NOTIFICATION_OUTBOX'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_conversation_messages x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_CONVERSATION_MESSAGES'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_departure_installments x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_DEPARTURE_INSTALLMENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_departure_orders x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_DEPARTURE_ORDERS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_departure_payment_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_DEPARTURE_PAYMENT_EVENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_financial_documents x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_FINANCIAL_DOCUMENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_financial_document_outbox o JOIN public.kdj_financial_documents d ON d.id=o.document_id WHERE d.pendaftar_id=p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_FINANCIAL_DOCUMENT_OUTBOX'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_financial_document_email_outbox o JOIN public.kdj_financial_documents d ON d.id=o.document_id WHERE d.pendaftar_id=p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_FINANCIAL_DOCUMENT_EMAIL_OUTBOX'); END IF;
    IF EXISTS (
        SELECT 1 FROM public.kdj_financial_document_email_dispatch_events e
        LEFT JOIN public.kdj_financial_documents d ON d.id=e.document_id
        LEFT JOIN public.kdj_financial_document_email_outbox o ON o.id=e.email_outbox_id
        LEFT JOIN public.kdj_financial_documents od ON od.id=o.document_id
        WHERE d.pendaftar_id=p_pendaftar_id OR od.pendaftar_id=p_pendaftar_id
    ) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_FINANCIAL_DOCUMENT_EMAIL_DISPATCH_EVENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_handover_sessions x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_HANDOVER_SESSIONS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_pendaftar_archive_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_PENDAFTAR_ARCHIVE_EVENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_registration_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_REGISTRATION_EVENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_registration_payment_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_REGISTRATION_PAYMENT_EVENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_registration_payments x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_REGISTRATION_PAYMENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_registration_status_notification_outbox x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_REGISTRATION_STATUS_NOTIFICATION_OUTBOX'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_student_progress x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_STUDENT_PROGRESS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_student_progress_document_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_STUDENT_PROGRESS_DOCUMENT_EVENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_student_progress_documents x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_STUDENT_PROGRESS_DOCUMENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_student_progress_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_STUDENT_PROGRESS_EVENTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.refund_requests x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_REFUND_REQUESTS'); END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_pendaftar_email_change_events x WHERE x.pendaftar_id = p_pendaftar_id) THEN v_blockers := pg_catalog.array_append(v_blockers, 'FK_KDJ_PENDAFTAR_EMAIL_CHANGE_EVENTS'); END IF;
    RETURN v_blockers;
END;
$function$;
REVOKE ALL ON FUNCTION public.kdj_lead_retention_pendaftar_fk_blockers(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_lead_retention_pendaftar_fk_blockers(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_preview_manual_delete_pendaftar(p_actor_admin_id uuid, p_pendaftar_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v_p public.pendaftar%ROWTYPE;
    v_blockers text[] := ARRAY[]::text[];
    v_age integer;
    v_aliases text[] := ARRAY[]::text[];
    v_finance boolean := false;
    v_hold boolean := false;
    v_counts jsonb;
    v_storage integer := 0;
    v_strict boolean := false;
BEGIN
    PERFORM 1 FROM public.admins a
    WHERE a.id=p_actor_admin_id AND a.role='Super Admin' AND a.is_active IS TRUE AND a.disabled_at IS NULL
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SUPER_ADMIN_REQUIRED'; END IF;

    SELECT * INTO v_p FROM public.pendaftar p WHERE p.id=p_pendaftar_id FOR SHARE;
    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('eligible',false,'status_pendaftaran',NULL,'age_days',NULL,'is_strict_empty',false,'blockers',pg_catalog.jsonb_build_array('NOT_FOUND'),'will_delete_counts','{}'::jsonb,'storage_file_count',0);
    END IF;
    v_age := GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (pg_catalog.now()-v_p.created_at))/86400)::integer);
    v_aliases := private.kdj_supported_phone_aliases(v_p.no_wa);

    SELECT EXISTS(SELECT 1 FROM public.kdj_lead_retention_legal_holds h WHERE h.subject_type='PENDAFTAR' AND h.subject_key=pg_catalog.md5(v_p.id::text) AND h.is_active IS TRUE) INTO v_hold;
    SELECT (
        EXISTS(SELECT 1 FROM public.kdj_registration_payments x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_registration_payment_events x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_financial_documents x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_financial_document_outbox o JOIN public.kdj_financial_documents d ON d.id=o.document_id WHERE d.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_financial_document_email_outbox o JOIN public.kdj_financial_documents d ON d.id=o.document_id WHERE d.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_financial_document_email_dispatch_events e LEFT JOIN public.kdj_financial_documents d ON d.id=e.document_id LEFT JOIN public.kdj_financial_document_email_outbox o ON o.id=e.email_outbox_id LEFT JOIN public.kdj_financial_documents od ON od.id=o.document_id WHERE d.pendaftar_id=v_p.id OR od.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_departure_orders x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_departure_installments x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_departure_payment_events x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.refund_requests x WHERE x.pendaftar_id=v_p.id)
        OR COALESCE(v_p.status_pembayaran,'Belum Bayar') NOT IN ('Belum Bayar','')
        OR NULLIF(pg_catalog.btrim(v_p.bukti_bayar_url),'') IS NOT NULL
    ) INTO v_finance;
    IF v_hold THEN v_blockers:=pg_catalog.array_append(v_blockers,'LEGAL_HOLD'); END IF;
    IF v_finance THEN v_blockers:=pg_catalog.array_append(v_blockers,'HAS_FINANCIAL_RECORDS'); END IF;

    SELECT pg_catalog.jsonb_build_object(
        'dokumen_pendaftar',(SELECT count(*) FROM public.dokumen_pendaftar x WHERE x.pendaftar_id=v_p.id),
        'kdj_business_event_notification_outbox',(SELECT count(*) FROM public.kdj_business_event_notification_outbox x WHERE x.pendaftar_id=v_p.id),
        'kdj_conversation_messages',(SELECT count(*) FROM public.kdj_conversation_messages x WHERE x.pendaftar_id=v_p.id),
        'kdj_handover_sessions',(SELECT count(*) FROM public.kdj_handover_sessions x WHERE x.pendaftar_id=v_p.id),
        'kdj_pendaftar_archive_events',(SELECT count(*) FROM public.kdj_pendaftar_archive_events x WHERE x.pendaftar_id=v_p.id),
        'kdj_pendaftar_email_change_events',(SELECT count(*) FROM public.kdj_pendaftar_email_change_events x WHERE x.pendaftar_id=v_p.id),
        'kdj_registration_events',(SELECT count(*) FROM public.kdj_registration_events x WHERE x.pendaftar_id=v_p.id),
        'kdj_registration_status_notification_outbox',(SELECT count(*) FROM public.kdj_registration_status_notification_outbox x WHERE x.pendaftar_id=v_p.id),
        'kdj_student_progress',(SELECT count(*) FROM public.kdj_student_progress x WHERE x.pendaftar_id=v_p.id),
        'kdj_student_progress_document_events',(SELECT count(*) FROM public.kdj_student_progress_document_events x WHERE x.pendaftar_id=v_p.id),
        'kdj_student_progress_documents',(SELECT count(*) FROM public.kdj_student_progress_documents x WHERE x.pendaftar_id=v_p.id),
        'kdj_student_progress_events',(SELECT count(*) FROM public.kdj_student_progress_events x WHERE x.pendaftar_id=v_p.id),
        'kdj_email_otp_auth',(SELECT count(*) FROM public.kdj_email_otp_auth x WHERE v_p.email IS NOT NULL AND lower(btrim(x.email))=lower(btrim(v_p.email))),
        'jadwal_konsultasi_wa_match',(SELECT count(*) FROM public.jadwal_konsultasi x WHERE cardinality(v_aliases)>0 AND x.no_wa=ANY(v_aliases)),
        'booking_notification_outbox_wa_match',(SELECT count(*) FROM public.booking_notification_outbox x WHERE cardinality(v_aliases)>0 AND (x.recipient_phone=ANY(v_aliases) OR x.booking_id IN (SELECT j.id FROM public.jadwal_konsultasi j WHERE j.no_wa=ANY(v_aliases))))
    ) INTO v_counts;
    SELECT (
        (SELECT count(*) FROM public.dokumen_pendaftar x WHERE x.pendaftar_id=v_p.id AND nullif(btrim(x.file_path),'') IS NOT NULL)
        +(SELECT count(*) FROM public.kdj_student_progress_documents x WHERE x.pendaftar_id=v_p.id AND nullif(btrim(x.object_path),'') IS NOT NULL)
    )::integer INTO v_storage;
    v_strict := v_p.status_pendaftaran='Leads Baru' AND v_age<365 AND v_p.email IS NULL
        AND NOT v_finance AND NOT v_hold
        AND cardinality(public.kdj_lead_retention_pendaftar_fk_blockers(v_p.id))=0;
    RETURN pg_catalog.jsonb_build_object(
        'eligible',cardinality(v_blockers)=0,
        'status_pendaftaran',v_p.status_pendaftaran,
        'age_days',v_age,
        'is_strict_empty',v_strict,
        'blockers',pg_catalog.to_jsonb(v_blockers),
        'will_delete_counts',v_counts,
        'storage_file_count',v_storage
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_manual_delete_pendaftar(
    p_actor_admin_id uuid,
    p_pendaftar_id uuid,
    p_reason text,
    p_confirmation_phrase text,
    p_include_wa_schedules boolean DEFAULT false
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v_p public.pendaftar%ROWTYPE;
    v_age integer;
    v_aliases text[] := ARRAY[]::text[];
    v_guardian_aliases text[] := ARRAY[]::text[];
    v_phone_alias text;
    v_safe_reason text;
    v_name_part text;
    v_finance boolean := false;
    v_hold boolean := false;
    v_counts jsonb;
    v_storage integer := 0;
    v_targets jsonb := '[]'::jsonb;
BEGIN
    PERFORM 1 FROM public.admins a
    WHERE a.id=p_actor_admin_id AND a.role='Super Admin' AND a.is_active IS TRUE AND a.disabled_at IS NULL
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SUPER_ADMIN_REQUIRED'; END IF;
    IF p_pendaftar_id IS NULL OR p_reason IS NULL
       OR length(btrim(p_reason)) NOT BETWEEN 10 AND 500
       OR p_reason ~* '@'
       OR p_reason ~ '(\+?[0-9][0-9 ().-]{7,})'
       OR p_confirmation_phrase IS DISTINCT FROM 'HAPUS PERMANEN'
       OR p_include_wa_schedules IS NULL
    THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='INVALID_MANUAL_DELETE_CONFIRMATION_OR_REASON'; END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('kdj:lead-retention:subject:PENDAFTAR:'||pg_catalog.md5(p_pendaftar_id::text),0));
    SELECT * INTO v_p FROM public.pendaftar p WHERE p.id=p_pendaftar_id FOR UPDATE;
    IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('success',false,'status','NOT_FOUND','blockers',pg_catalog.jsonb_build_array('NOT_FOUND')); END IF;
    v_age := GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (pg_catalog.now()-v_p.created_at))/86400)::integer);

    SELECT EXISTS(SELECT 1 FROM public.kdj_lead_retention_legal_holds h WHERE h.subject_type='PENDAFTAR' AND h.subject_key=pg_catalog.md5(v_p.id::text) AND h.is_active IS TRUE) INTO v_hold;
    SELECT (
        EXISTS(SELECT 1 FROM public.kdj_registration_payments x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_registration_payment_events x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_financial_documents x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_financial_document_outbox o JOIN public.kdj_financial_documents d ON d.id=o.document_id WHERE d.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_financial_document_email_outbox o JOIN public.kdj_financial_documents d ON d.id=o.document_id WHERE d.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_financial_document_email_dispatch_events e LEFT JOIN public.kdj_financial_documents d ON d.id=e.document_id LEFT JOIN public.kdj_financial_document_email_outbox o ON o.id=e.email_outbox_id LEFT JOIN public.kdj_financial_documents od ON od.id=o.document_id WHERE d.pendaftar_id=v_p.id OR od.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_departure_orders x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_departure_installments x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.kdj_departure_payment_events x WHERE x.pendaftar_id=v_p.id)
        OR EXISTS(SELECT 1 FROM public.refund_requests x WHERE x.pendaftar_id=v_p.id)
        OR COALESCE(v_p.status_pembayaran,'Belum Bayar') NOT IN ('Belum Bayar','')
        OR NULLIF(pg_catalog.btrim(v_p.bukti_bayar_url),'') IS NOT NULL
    ) INTO v_finance;
    IF v_hold OR v_finance THEN
        RETURN pg_catalog.jsonb_build_object('success',false,'status','BLOCKED','blockers',pg_catalog.to_jsonb(ARRAY(
            SELECT x FROM unnest(ARRAY[CASE WHEN v_hold THEN 'LEGAL_HOLD' END,CASE WHEN v_finance THEN 'HAS_FINANCIAL_RECORDS' END]) x WHERE x IS NOT NULL
        )));
    END IF;

    v_aliases := private.kdj_supported_phone_aliases(v_p.no_wa);
    v_guardian_aliases := private.kdj_supported_phone_aliases(v_p.no_wa_orang_tua_wali);
    v_safe_reason := pg_catalog.lower(pg_catalog.btrim(p_reason));
    -- Redact every token from applicant, lead and guardian names, not only
    -- exact full-name strings. The audit log must never retain raw names.
    FOR v_name_part IN
        SELECT DISTINCT token
        FROM pg_catalog.unnest(ARRAY[v_p.nama_lengkap, v_p.nama_leads, v_p.nama_orang_tua_wali]) AS names(value)
        CROSS JOIN LATERAL pg_catalog.unnest(
            pg_catalog.regexp_split_to_array(pg_catalog.lower(pg_catalog.btrim(names.value)), '[^[:alnum:]]+')
        ) AS name_tokens(token)
        WHERE names.value IS NOT NULL
          AND pg_catalog.length(token) >= 2
    LOOP
        v_safe_reason := pg_catalog.replace(v_safe_reason, v_name_part, '[nama]');
    END LOOP;
    IF v_p.email IS NOT NULL THEN
        v_safe_reason := pg_catalog.replace(v_safe_reason, pg_catalog.lower(pg_catalog.btrim(v_p.email)), '[email]');
    END IF;
    FOREACH v_phone_alias IN ARRAY v_aliases LOOP
        v_safe_reason := pg_catalog.replace(v_safe_reason, pg_catalog.lower(v_phone_alias), '[nomor]');
    END LOOP;
    v_safe_reason := pg_catalog.left('ADMIN_REASON_REDACTED: ' || v_safe_reason, 500);

    SELECT pg_catalog.jsonb_build_object(
        'pendaftar',1,
        'dokumen_pendaftar',(SELECT count(*) FROM public.dokumen_pendaftar x WHERE x.pendaftar_id=v_p.id),
        'kdj_business_event_notification_outbox',(SELECT count(*) FROM public.kdj_business_event_notification_outbox x WHERE x.pendaftar_id=v_p.id),
        'kdj_conversation_messages',(SELECT count(*) FROM public.kdj_conversation_messages x WHERE x.pendaftar_id=v_p.id),
        'kdj_handover_sessions',(SELECT count(*) FROM public.kdj_handover_sessions x WHERE x.pendaftar_id=v_p.id),
        'kdj_pendaftar_archive_events',(SELECT count(*) FROM public.kdj_pendaftar_archive_events x WHERE x.pendaftar_id=v_p.id),
        'kdj_pendaftar_email_change_events',(SELECT count(*) FROM public.kdj_pendaftar_email_change_events x WHERE x.pendaftar_id=v_p.id),
        'kdj_registration_events',(SELECT count(*) FROM public.kdj_registration_events x WHERE x.pendaftar_id=v_p.id),
        'kdj_registration_status_notification_outbox',(SELECT count(*) FROM public.kdj_registration_status_notification_outbox x WHERE x.pendaftar_id=v_p.id),
        'kdj_student_progress',(SELECT count(*) FROM public.kdj_student_progress x WHERE x.pendaftar_id=v_p.id),
        'kdj_student_progress_document_events',(SELECT count(*) FROM public.kdj_student_progress_document_events x WHERE x.pendaftar_id=v_p.id),
        'kdj_student_progress_documents',(SELECT count(*) FROM public.kdj_student_progress_documents x WHERE x.pendaftar_id=v_p.id),
        'kdj_student_progress_events',(SELECT count(*) FROM public.kdj_student_progress_events x WHERE x.pendaftar_id=v_p.id),
        'kdj_email_otp_auth',(SELECT count(*) FROM public.kdj_email_otp_auth x WHERE v_p.email IS NOT NULL AND lower(btrim(x.email))=lower(btrim(v_p.email))),
        'jadwal_konsultasi_wa_match',(SELECT count(*) FROM public.jadwal_konsultasi x WHERE p_include_wa_schedules AND cardinality(v_aliases)>0 AND x.no_wa=ANY(v_aliases)),
        'booking_notification_outbox_wa_match',(SELECT count(*) FROM public.booking_notification_outbox x WHERE p_include_wa_schedules AND cardinality(v_aliases)>0 AND (x.recipient_phone=ANY(v_aliases) OR x.booking_id IN (SELECT j.id FROM public.jadwal_konsultasi j WHERE j.no_wa=ANY(v_aliases))))
    ) INTO v_counts;

    SELECT (
        (SELECT pg_catalog.count(*) FROM public.dokumen_pendaftar x
         WHERE x.pendaftar_id=v_p.id AND NULLIF(pg_catalog.btrim(x.file_path),'') IS NOT NULL)
        +
        (SELECT pg_catalog.count(*) FROM public.kdj_student_progress_documents x
         WHERE x.pendaftar_id=v_p.id AND NULLIF(pg_catalog.btrim(x.object_path),'') IS NOT NULL)
    )::integer INTO v_storage;

    SELECT COALESCE(
        pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('bucket','berkas_kdj','path',safe_paths.path)),
        '[]'::jsonb
    ) INTO v_targets
    FROM (
        SELECT x.file_path AS path
        FROM public.dokumen_pendaftar x
        WHERE x.pendaftar_id=v_p.id AND NULLIF(pg_catalog.btrim(x.file_path),'') IS NOT NULL
        UNION ALL
        SELECT x.object_path AS path
        FROM public.kdj_student_progress_documents x
        WHERE x.pendaftar_id=v_p.id AND NULLIF(pg_catalog.btrim(x.object_path),'') IS NOT NULL
    ) safe_paths
    WHERE safe_paths.path !~* '^https?://'
      AND pg_catalog.strpos(safe_paths.path, '@') = 0
      AND pg_catalog.strpos(safe_paths.path, '?') = 0
      AND (v_p.email IS NULL OR pg_catalog.strpos(pg_catalog.lower(safe_paths.path), pg_catalog.lower(v_p.email)) = 0)
      AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.unnest(v_aliases || v_guardian_aliases) AS phone_alias(value)
          WHERE pg_catalog.strpos(pg_catalog.lower(safe_paths.path), pg_catalog.lower(phone_alias.value)) > 0
      )
      AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.unnest(ARRAY[v_p.nama_lengkap, v_p.nama_leads, v_p.nama_orang_tua_wali]) AS names(value)
          CROSS JOIN LATERAL pg_catalog.unnest(
              pg_catalog.regexp_split_to_array(pg_catalog.lower(pg_catalog.btrim(names.value)), '[^[:alnum:]]+')
          ) AS name_tokens(token)
          WHERE names.value IS NOT NULL
            AND pg_catalog.length(name_tokens.token) >= 3
            AND pg_catalog.strpos(pg_catalog.lower(safe_paths.path), name_tokens.token) > 0
      );

    INSERT INTO public.kdj_admin_manual_delete_context(transaction_id,backend_pid,pendaftar_id,actor_admin_id)
    VALUES(txid_current(),pg_backend_pid(),v_p.id,p_actor_admin_id);

    IF p_include_wa_schedules AND cardinality(v_aliases)>0 THEN
        DELETE FROM public.booking_notification_outbox x
        WHERE x.recipient_phone=ANY(v_aliases)
           OR x.booking_id IN (SELECT j.id FROM public.jadwal_konsultasi j WHERE j.no_wa=ANY(v_aliases));
        DELETE FROM public.jadwal_konsultasi j WHERE j.no_wa=ANY(v_aliases);
    END IF;
    IF v_p.email IS NOT NULL THEN
        DELETE FROM public.kdj_email_otp_auth x WHERE lower(btrim(x.email))=lower(btrim(v_p.email));
    END IF;

    DELETE FROM public.kdj_student_progress_document_events x WHERE x.pendaftar_id=v_p.id;
    UPDATE public.kdj_student_progress_documents x SET supersedes_id=NULL WHERE x.pendaftar_id=v_p.id AND x.supersedes_id IS NOT NULL;
    DELETE FROM public.kdj_student_progress_documents x WHERE x.pendaftar_id=v_p.id;
    DELETE FROM public.kdj_student_progress_events x WHERE x.pendaftar_id=v_p.id;
    DELETE FROM public.kdj_student_progress x WHERE x.pendaftar_id=v_p.id;
    DELETE FROM public.kdj_conversation_messages x WHERE x.pendaftar_id=v_p.id;
    DELETE FROM public.kdj_business_event_notification_outbox x WHERE x.pendaftar_id=v_p.id;
    DELETE FROM public.kdj_pendaftar_archive_events x WHERE x.pendaftar_id=v_p.id;
    DELETE FROM public.kdj_pendaftar_email_change_events x WHERE x.pendaftar_id=v_p.id;
    DELETE FROM public.kdj_registration_events x WHERE x.pendaftar_id=v_p.id;
    DELETE FROM public.kdj_handover_sessions x WHERE x.pendaftar_id=v_p.id;
    DELETE FROM public.kdj_registration_status_notification_outbox x WHERE x.pendaftar_id=v_p.id;
    DELETE FROM public.dokumen_pendaftar x WHERE x.pendaftar_id=v_p.id;

    INSERT INTO public.kdj_admin_manual_delete_log(actor_admin_id,deleted_pendaftar_id,previous_status,age_days,reason,include_wa_schedules,deleted_counts)
    VALUES(p_actor_admin_id,v_p.id,v_p.status_pendaftaran,v_age,v_safe_reason,p_include_wa_schedules,v_counts);

    DELETE FROM public.kdj_admin_manual_delete_context
    WHERE transaction_id=txid_current() AND backend_pid=pg_backend_pid() AND pendaftar_id=v_p.id;
    DELETE FROM public.pendaftar p WHERE p.id=v_p.id;

    RETURN pg_catalog.jsonb_build_object(
        'success',true,
        'status','DELETED',
        'age_days',v_age,
        'deleted_counts',v_counts,
        'storage_file_count',v_storage,
        'storage_targets',v_targets
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_manual_archive_pendaftar(
    p_actor_admin_id uuid,
    p_pendaftar_id uuid,
    p_reason text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_p public.pendaftar%ROWTYPE;
BEGIN
    PERFORM 1 FROM public.admins a
    WHERE a.id=p_actor_admin_id AND a.role='Super Admin' AND a.is_active IS TRUE AND a.disabled_at IS NULL
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='SUPER_ADMIN_REQUIRED'; END IF;
    IF p_pendaftar_id IS NULL OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 10 AND 500
       OR p_reason ~* '@' OR p_reason ~ '(\+?[0-9][0-9 ().-]{7,})'
    THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='INVALID_MANUAL_ARCHIVE_REASON'; END IF;

    SELECT * INTO v_p FROM public.pendaftar p WHERE p.id=p_pendaftar_id FOR UPDATE;
    IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('success',false,'status','NOT_FOUND'); END IF;
    IF v_p.archived_at IS NOT NULL THEN RETURN pg_catalog.jsonb_build_object('success',false,'status','ALREADY_ARCHIVED'); END IF;

    UPDATE public.pendaftar
    SET archived_at=pg_catalog.now(),archive_source='MANUAL_ADMIN',archive_reason=pg_catalog.btrim(p_reason),updated_at=pg_catalog.now()
    WHERE id=v_p.id;

    INSERT INTO public.kdj_pendaftar_archive_events(pendaftar_id,action,source,actor_admin_id,actor_role,reason,snapshot_meta)
    VALUES(v_p.id,'ARCHIVED','MANUAL_ADMIN',p_actor_admin_id,'Super Admin',pg_catalog.btrim(p_reason),
      pg_catalog.jsonb_build_object('previous_status',v_p.status_pendaftaran,'had_email',v_p.email IS NOT NULL,'archived_at',pg_catalog.now()));

    RETURN pg_catalog.jsonb_build_object('success',true,'status','ARCHIVED','archive_source','MANUAL_ADMIN','archived_at',pg_catalog.now());
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_preview_manual_delete_pendaftar(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_manual_delete_pendaftar(uuid,uuid,text,text,boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_manual_archive_pendaftar(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_preview_manual_delete_pendaftar(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_manual_delete_pendaftar(uuid,uuid,text,text,boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_manual_archive_pendaftar(uuid,uuid,text) TO service_role;

COMMIT;
