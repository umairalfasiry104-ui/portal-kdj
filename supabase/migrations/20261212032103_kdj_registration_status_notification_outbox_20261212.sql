-- CR/CIR: KDJ-ADMIN-VERIFIER-FINANCE-2026-12-12-01
-- CR/CIR: KDJ-PORTAL-WA-STATUS-RELIABILITY-2026-12-12-01
-- Local migration artifact only. Do not apply to Production.
-- Extends registration-payment review permissions and adds a transactional
-- Outbox for Admin Portal status notifications.

BEGIN;

-- 1) Durable status-notification Outbox.
CREATE TABLE public.kdj_registration_status_notification_outbox (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE CASCADE,
    event_type text NOT NULL CHECK (event_type IN (
        'REGISTRATION_STATUS_UPDATED',
        'PAYMENT_STATUS_UPDATED',
        'REGISTRATION_AND_PAYMENT_STATUS_UPDATED'
    )),
    recipient_phone text NOT NULL,
    recipient_name text NOT NULL DEFAULT 'Calon Mahasiswa',
    previous_registration_status text,
    registration_status text,
    previous_payment_status text,
    payment_status text,
    status_label text NOT NULL CHECK (pg_catalog.length(status_label) BETWEEN 1 AND 60),
    notification_note text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING','PROCESSING','SENT','FAILED','UNKNOWN','SUPERSEDED')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    manual_retry_count integer NOT NULL DEFAULT 0 CHECK (manual_retry_count >= 0),
    next_attempt_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    locked_at timestamptz,
    claim_token uuid,
    last_error text,
    provider_message_id text,
    sent_at timestamptz,
    last_manual_retry_at timestamptz,
    last_manual_retry_by uuid REFERENCES public.admins(id) ON DELETE SET NULL,
    last_manual_retry_reason text,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX kdj_registration_status_outbox_queue_idx
    ON public.kdj_registration_status_notification_outbox(status, next_attempt_at, created_at);
CREATE INDEX kdj_registration_status_outbox_applicant_idx
    ON public.kdj_registration_status_notification_outbox(pendaftar_id, created_at DESC);

ALTER TABLE public.kdj_registration_status_notification_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_registration_status_notification_outbox
    FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.kdj_registration_status_notification_outbox
    TO service_role;

-- 2) Permit Admin Verifikator to approve/reject and reopen registration fees.
-- Preserve the existing function bodies and ACLs; change only the verified
-- active-admin role predicate. Fail closed if the installed definition differs.
DO $migration$
DECLARE
    v_definition text;
    v_old_predicate constant text := 'AND role = ''Super Admin''';
    v_new_predicate constant text := 'AND role IN (''Super Admin'', ''Admin Verifikator'')';
BEGIN
    v_definition := pg_catalog.pg_get_functiondef(
        'public.kdj_admin_review_registration_payment(uuid,uuid,text,text,uuid)'::pg_catalog.regprocedure
    );
    IF pg_catalog.strpos(v_definition, v_old_predicate) = 0 THEN
        RAISE EXCEPTION 'Expected Super Admin predicate not found in kdj_admin_review_registration_payment; aborting.';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_old_predicate, v_new_predicate);
    EXECUTE v_definition;

    v_definition := pg_catalog.pg_get_functiondef(
        'public.kdj_admin_reopen_registration_payment(uuid,timestamp with time zone,text,uuid)'::pg_catalog.regprocedure
    );
    IF pg_catalog.strpos(v_definition, v_old_predicate) = 0 THEN
        RAISE EXCEPTION 'Expected Super Admin predicate not found in kdj_admin_reopen_registration_payment; aborting.';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_old_predicate, v_new_predicate);
    EXECUTE v_definition;
END;
$migration$;

-- 3) Wrap the existing atomic applicant/document update and enqueue a status
-- notification in the SAME database transaction. Final-submit notifications
-- from the applicant-facing endpoint are intentionally not affected.
CREATE OR REPLACE FUNCTION public.kdj_admin_update_pendaftar_with_docs_and_notification(
    p_pendaftar_id uuid,
    p_status_pendaftaran text,
    p_status_pembayaran text,
    p_catatan_admin text,
    p_doc_updates jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
    v_before public.pendaftar%ROWTYPE;
    v_after public.pendaftar%ROWTYPE;
    v_updated jsonb;
    v_notification_id uuid;
    v_registration_changed boolean;
    v_payment_changed boolean;
    v_event_type text;
    v_status_label text;
    v_notification_note text := '';
BEGIN
    SELECT p.*
    INTO v_before
    FROM public.pendaftar AS p
    WHERE p.id = p_pendaftar_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;

    v_updated := public.kdj_admin_update_pendaftar_with_docs(
        p_pendaftar_id,
        p_status_pendaftaran,
        p_status_pembayaran,
        p_catatan_admin,
        p_doc_updates
    );

    SELECT p.*
    INTO v_after
    FROM public.pendaftar AS p
    WHERE p.id = p_pendaftar_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND_AFTER_UPDATE';
    END IF;

    v_registration_changed := v_after.status_pendaftaran IS DISTINCT FROM v_before.status_pendaftaran;
    v_payment_changed := v_after.status_pembayaran IS DISTINCT FROM v_before.status_pembayaran;

    IF v_registration_changed OR v_payment_changed THEN
        IF v_registration_changed AND v_payment_changed THEN
            v_event_type := 'REGISTRATION_AND_PAYMENT_STATUS_UPDATED';
            v_status_label := 'STATUS PENDAFTARAN & PEMBAYARAN DIPERBARUI';
        ELSIF v_registration_changed THEN
            v_event_type := 'REGISTRATION_STATUS_UPDATED';
            v_status_label := 'PENDAFTARAN ' || pg_catalog.upper(pg_catalog.replace(v_after.status_pendaftaran, '_', ' '));
        ELSE
            v_event_type := 'PAYMENT_STATUS_UPDATED';
            v_status_label := 'PEMBAYARAN ' || pg_catalog.upper(v_after.status_pembayaran);
        END IF;

        IF v_registration_changed THEN
            v_notification_note := v_notification_note
                || 'Status pendaftaran: ' || v_after.status_pendaftaran || '. ';
        END IF;
        IF v_payment_changed THEN
            v_notification_note := v_notification_note
                || 'Status pembayaran: ' || v_after.status_pembayaran || '. ';
        END IF;
        IF NULLIF(pg_catalog.btrim(COALESCE(v_after.catatan_admin, '')), '') IS NOT NULL THEN
            v_notification_note := v_notification_note
                || 'Catatan Admin: ' || pg_catalog.btrim(v_after.catatan_admin);
        END IF;

        -- A newer status snapshot supersedes older events that have definitely
        -- not started sending. PROCESSING and UNKNOWN are retained for audit.
        UPDATE public.kdj_registration_status_notification_outbox
        SET status = 'SUPERSEDED',
            last_error = 'Digantikan oleh perubahan status pendaftar yang lebih baru.',
            updated_at = pg_catalog.now()
        WHERE pendaftar_id = p_pendaftar_id
          AND status IN ('PENDING', 'FAILED');

        INSERT INTO public.kdj_registration_status_notification_outbox (
            pendaftar_id,
            event_type,
            recipient_phone,
            recipient_name,
            previous_registration_status,
            registration_status,
            previous_payment_status,
            payment_status,
            status_label,
            notification_note
        )
        VALUES (
            p_pendaftar_id,
            v_event_type,
            COALESCE(v_after.no_wa, ''),
            COALESCE(NULLIF(pg_catalog.btrim(v_after.nama_leads), ''), NULLIF(pg_catalog.btrim(v_after.nama_lengkap), ''), 'Calon Mahasiswa'),
            v_before.status_pendaftaran,
            v_after.status_pendaftaran,
            v_before.status_pembayaran,
            v_after.status_pembayaran,
            v_status_label,
            pg_catalog.left(pg_catalog.btrim(v_notification_note), 500)
        )
        RETURNING id INTO v_notification_id;
    END IF;

    RETURN COALESCE(v_updated, '{}'::jsonb)
        || pg_catalog.jsonb_build_object(
            'notification_enqueued', v_notification_id IS NOT NULL,
            'notification_id', v_notification_id
        );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_update_pendaftar_with_docs_and_notification(uuid, text, text, text, jsonb)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_update_pendaftar_with_docs_and_notification(uuid, text, text, text, jsonb)
    TO service_role;

-- 4) Claim exactly one event at a time, serialize by applicant, and turn an
-- expired PROCESSING lease into UNKNOWN (never auto-retry an ambiguous send).
CREATE OR REPLACE FUNCTION public.kdj_claim_registration_status_notifications(
    p_lease_seconds integer DEFAULT 120
)
RETURNS TABLE(
    notification_id uuid,
    pendaftar_id uuid,
    event_type text,
    recipient_phone text,
    recipient_name text,
    status_label text,
    notification_note text,
    attempts integer,
    claim_token uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_lease integer := GREATEST(30, LEAST(COALESCE(p_lease_seconds, 120), 600));
BEGIN
    WITH expired AS (
        SELECT o.id, o.pendaftar_id
        FROM public.kdj_registration_status_notification_outbox AS o
        JOIN public.pendaftar AS p ON p.id = o.pendaftar_id
        WHERE o.status = 'PROCESSING'
          AND o.locked_at < pg_catalog.now() - pg_catalog.make_interval(secs => v_lease)
        ORDER BY o.locked_at, o.id
        FOR UPDATE OF p SKIP LOCKED
    )
    UPDATE public.kdj_registration_status_notification_outbox AS o
    SET status = 'UNKNOWN',
        claim_token = NULL,
        locked_at = NULL,
        last_error = 'UNKNOWN: Lease worker kedaluwarsa; hasil pengiriman WhatsApp belum dapat dipastikan. Periksa chat penerima sebelum retry.',
        updated_at = pg_catalog.now()
    FROM expired AS e
    WHERE o.id = e.id
      AND o.pendaftar_id = e.pendaftar_id
      AND o.status = 'PROCESSING';

    RETURN QUERY
    WITH candidates AS (
        SELECT o.id
        FROM public.kdj_registration_status_notification_outbox AS o
        JOIN public.pendaftar AS p ON p.id = o.pendaftar_id
        WHERE o.status = 'PENDING'
          AND o.next_attempt_at <= pg_catalog.now()
          AND NOT EXISTS (
              SELECT 1
              FROM public.kdj_registration_status_notification_outbox AS in_flight
              WHERE in_flight.pendaftar_id = o.pendaftar_id
                AND in_flight.status = 'PROCESSING'
          )
        ORDER BY o.created_at, o.id
        FOR UPDATE OF p SKIP LOCKED
        LIMIT 1
    ), claimed AS (
        UPDATE public.kdj_registration_status_notification_outbox AS o
        SET status = 'PROCESSING',
            attempts = o.attempts + 1,
            locked_at = pg_catalog.now(),
            claim_token = pg_catalog.gen_random_uuid(),
            updated_at = pg_catalog.now()
        FROM candidates AS c
        WHERE o.id = c.id
        RETURNING o.id, o.pendaftar_id, o.event_type, o.recipient_phone,
                  o.recipient_name, o.status_label, o.notification_note,
                  o.attempts, o.claim_token
    )
    SELECT c.id, c.pendaftar_id, c.event_type, c.recipient_phone,
           c.recipient_name, c.status_label, c.notification_note,
           c.attempts, c.claim_token
    FROM claimed AS c;
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_claim_registration_status_notifications(integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_claim_registration_status_notifications(integer)
    TO service_role;

-- 5) Persist outcomes with claim-token ownership and bounded retry backoff.
CREATE OR REPLACE FUNCTION public.kdj_finish_registration_status_notification(
    p_notification_id uuid,
    p_claim_token uuid,
    p_outcome text,
    p_error text DEFAULT NULL,
    p_provider_message_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_pendaftar_id uuid;
    v_new_status text;
    v_attempts integer;
    v_error text;
    v_outcome text := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_outcome, '')));
BEGIN
    IF p_notification_id IS NULL OR p_claim_token IS NULL
       OR v_outcome NOT IN ('SENT', 'RETRY', 'FAILED', 'UNKNOWN') THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'INVALID_OUTCOME_OR_CLAIM');
    END IF;

    SELECT o.pendaftar_id
    INTO v_pendaftar_id
    FROM public.kdj_registration_status_notification_outbox AS o
    WHERE o.id = p_notification_id;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CLAIM_NOT_FOUND_OR_EXPIRED');
    END IF;

    PERFORM p.id
    FROM public.pendaftar AS p
    WHERE p.id = v_pendaftar_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PENDAFTAR_NOT_FOUND');
    END IF;

    v_error := CASE
        WHEN v_outcome = 'SENT' THEN NULL
        WHEN v_outcome = 'UNKNOWN' THEN pg_catalog.left(
            'UNKNOWN: Hasil pengiriman WhatsApp belum dapat dipastikan. Periksa chat penerima sebelum retry. '
            || COALESCE(NULLIF(pg_catalog.btrim(p_error), ''), ''),
            2000
        )
        ELSE pg_catalog.left(
            COALESCE(NULLIF(pg_catalog.btrim(p_error), ''), 'Notification processing failed.'),
            2000
        )
    END;

    UPDATE public.kdj_registration_status_notification_outbox AS o
    SET status = CASE
            WHEN v_outcome = 'SENT' THEN 'SENT'
            WHEN v_outcome = 'UNKNOWN' THEN 'UNKNOWN'
            WHEN v_outcome = 'FAILED' THEN 'FAILED'
            WHEN o.attempts >= 5 THEN 'FAILED'
            ELSE 'PENDING'
        END,
        next_attempt_at = CASE
            WHEN v_outcome = 'RETRY' AND o.attempts < 5 THEN
                pg_catalog.now() + CASE o.attempts
                    WHEN 1 THEN INTERVAL '1 minute'
                    WHEN 2 THEN INTERVAL '5 minutes'
                    WHEN 3 THEN INTERVAL '15 minutes'
                    WHEN 4 THEN INTERVAL '60 minutes'
                    ELSE INTERVAL '180 minutes'
                END
            ELSE o.next_attempt_at
        END,
        locked_at = NULL,
        claim_token = NULL,
        sent_at = CASE WHEN v_outcome = 'SENT' THEN pg_catalog.now() ELSE o.sent_at END,
        provider_message_id = CASE
            WHEN v_outcome = 'SENT' THEN NULLIF(pg_catalog.left(COALESCE(p_provider_message_id, ''), 500), '')
            ELSE o.provider_message_id
        END,
        last_error = v_error,
        updated_at = pg_catalog.now()
    WHERE o.id = p_notification_id
      AND o.pendaftar_id = v_pendaftar_id
      AND o.status = 'PROCESSING'
      AND o.claim_token = p_claim_token
    RETURNING o.status, o.attempts INTO v_new_status, v_attempts;

    IF v_new_status IS NULL THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CLAIM_NOT_FOUND_OR_EXPIRED');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'ok', true,
        'code', 'NOTIFICATION_' || v_new_status,
        'notification_id', p_notification_id,
        'pendaftar_id', v_pendaftar_id,
        'status', v_new_status,
        'attempts', v_attempts
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_finish_registration_status_notification(uuid, uuid, text, text, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_finish_registration_status_notification(uuid, uuid, text, text, text)
    TO service_role;

-- 6) Manual retry is restricted to active Super Admin / Admin Verifikator,
-- requires a reason, and requires explicit confirmation for UNKNOWN events.
CREATE OR REPLACE FUNCTION public.kdj_retry_registration_status_notification(
    p_notification_id uuid,
    p_confirm_unknown boolean,
    p_actor_admin_id uuid,
    p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_pendaftar_id uuid;
    v_event public.kdj_registration_status_notification_outbox%ROWTYPE;
    v_newer_exists boolean;
BEGIN
    IF p_notification_id IS NULL OR p_actor_admin_id IS NULL
       OR p_reason IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'INVALID_RETRY_PAYLOAD');
    END IF;

    SELECT *
    INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Verifikator')
    FOR SHARE;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'RETRY_ADMIN_REQUIRED');
    END IF;

    SELECT o.pendaftar_id
    INTO v_pendaftar_id
    FROM public.kdj_registration_status_notification_outbox AS o
    WHERE o.id = p_notification_id;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NOTIFICATION_NOT_FOUND');
    END IF;

    PERFORM p.id
    FROM public.pendaftar AS p
    WHERE p.id = v_pendaftar_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'PENDAFTAR_NOT_FOUND');
    END IF;

    SELECT *
    INTO v_event
    FROM public.kdj_registration_status_notification_outbox AS o
    WHERE o.id = p_notification_id
    FOR UPDATE;

    IF v_event.status NOT IN ('FAILED', 'UNKNOWN') THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NOTIFICATION_NOT_RETRYABLE', 'status', v_event.status);
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM public.kdj_registration_status_notification_outbox AS newer
        WHERE newer.pendaftar_id = v_pendaftar_id
          AND newer.created_at > v_event.created_at
    )
    INTO v_newer_exists;

    IF v_newer_exists THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NOTIFICATION_SUPERSEDED');
    END IF;

    IF v_event.status = 'UNKNOWN' AND COALESCE(p_confirm_unknown, false) IS NOT TRUE THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'UNKNOWN_REQUIRES_CONFIRMATION');
    END IF;

    IF v_event.manual_retry_count >= 3 THEN
        RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'MANUAL_RETRY_LIMIT_REACHED');
    END IF;

    UPDATE public.kdj_registration_status_notification_outbox
    SET status = 'PENDING',
        attempts = 0,
        manual_retry_count = manual_retry_count + 1,
        next_attempt_at = pg_catalog.now(),
        locked_at = NULL,
        claim_token = NULL,
        last_error = 'Manual retry oleh Admin: ' || pg_catalog.left(pg_catalog.btrim(p_reason), 1000),
        last_manual_retry_at = pg_catalog.now(),
        last_manual_retry_by = p_actor_admin_id,
        last_manual_retry_reason = pg_catalog.btrim(p_reason),
        sent_at = NULL,
        provider_message_id = NULL,
        updated_at = pg_catalog.now()
    WHERE id = p_notification_id;

    RETURN pg_catalog.jsonb_build_object(
        'ok', true,
        'code', 'NOTIFICATION_REQUEUED',
        'notification_id', p_notification_id,
        'pendaftar_id', v_pendaftar_id,
        'manual_retry_count', v_event.manual_retry_count + 1
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_retry_registration_status_notification(uuid, boolean, uuid, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_retry_registration_status_notification(uuid, boolean, uuid, text)
    TO service_role;

COMMIT;
