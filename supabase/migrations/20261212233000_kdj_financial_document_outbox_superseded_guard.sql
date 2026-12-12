-- KDJ financial-document Outbox safety guard.
-- Claim only active documents and re-authorize status immediately before WhatsApp send.
-- Existing PENDING rows for SUPERSEDED/VOID documents are terminally FAILED (not sent).
BEGIN;

CREATE OR REPLACE FUNCTION public.kdj_financial_document_claim_outbox_batch(
    p_batch_size integer DEFAULT 5
)
RETURNS TABLE (
    outbox_id uuid,
    document_id uuid,
    recipient_phone text,
    claim_token uuid,
    document_number text,
    document_type text,
    storage_path text,
    attempt_no integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 50 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FINANCIAL_OUTBOX_BATCH_SIZE';
    END IF;

    WITH expired AS (
        UPDATE public.kdj_financial_document_outbox o
        SET status = 'UNKNOWN',
            claim_token = NULL,
            lease_until = NULL,
            last_error_code = 'LEASE_EXPIRED',
            last_error_message = 'Worker lease expired before a definitive provider acknowledgement.',
            updated_at = pg_catalog.now()
        WHERE o.status = 'PROCESSING'
          AND o.lease_until <= pg_catalog.now()
        RETURNING o.id, o.document_id
    )
    INSERT INTO public.kdj_financial_document_events (
        document_id, event_type, actor_type, reason, metadata
    )
    SELECT e.document_id, 'DELIVERY_UNKNOWN', 'BOT',
           'Lease pengiriman habis; hasil WhatsApp perlu direkonsiliasi.',
           pg_catalog.jsonb_build_object('outbox_id', e.id, 'error_code', 'LEASE_EXPIRED')
    FROM expired e;

    -- Outbox rows remain immutable history; invalid documents are marked terminally FAILED.
    WITH blocked AS (
        UPDATE public.kdj_financial_document_outbox o
        SET status = 'FAILED',
            claim_token = NULL,
            lease_until = NULL,
            last_error_code = 'DOCUMENT_NOT_DELIVERABLE',
            last_error_message = 'Dokumen tidak lagi berstatus ISSUED/PAID; pengiriman otomatis diblokir.',
            updated_at = pg_catalog.now()
        FROM public.kdj_financial_documents d
        WHERE d.id = o.document_id
          AND o.status = 'PENDING'
          AND d.status NOT IN ('ISSUED', 'PAID')
        RETURNING o.id, o.document_id, d.status AS document_status
    )
    INSERT INTO public.kdj_financial_document_events (
        document_id, event_type, actor_type, reason, metadata
    )
    SELECT b.document_id, 'DELIVERY_FAILED', 'BOT',
           'Pengiriman otomatis diblokir karena status dokumen sudah tidak berlaku.',
           pg_catalog.jsonb_build_object(
               'outbox_id', b.id,
               'error_code', 'DOCUMENT_NOT_DELIVERABLE',
               'document_status', b.document_status,
               'attempts_incremented', false
           )
    FROM blocked b;

    RETURN QUERY
    WITH picked AS (
        SELECT o.id
        FROM public.kdj_financial_document_outbox o
        JOIN public.kdj_financial_documents d ON d.id = o.document_id
        WHERE o.status = 'PENDING'
          AND d.status IN ('ISSUED', 'PAID')
        ORDER BY o.queued_at ASC, o.id
        FOR UPDATE OF o SKIP LOCKED
        LIMIT p_batch_size
    ),
    claimed AS (
        UPDATE public.kdj_financial_document_outbox o
        SET status = 'PROCESSING',
            claim_token = pg_catalog.gen_random_uuid(),
            lease_until = pg_catalog.now() + interval '3 minutes',
            attempts = o.attempts + 1,
            updated_at = pg_catalog.now()
        FROM picked
        WHERE o.id = picked.id
        RETURNING o.*
    )
    SELECT c.id, c.document_id, c.recipient_phone, c.claim_token,
           d.document_number, d.document_type, d.storage_path, c.attempts
    FROM claimed c
    JOIN public.kdj_financial_documents d ON d.id = c.document_id
    WHERE d.status IN ('ISSUED', 'PAID');
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_financial_document_authorize_outbox_send(
    p_outbox_id uuid,
    p_claim_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_document_status text;
BEGIN
    IF p_outbox_id IS NULL OR p_claim_token IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FINANCIAL_OUTBOX_SEND_AUTHORIZATION';
    END IF;

    -- Verify ownership and lock both rows for this final pre-send check.
    SELECT d.status
    INTO v_document_status
    FROM public.kdj_financial_document_outbox o
    JOIN public.kdj_financial_documents d ON d.id = o.document_id
    WHERE o.id = p_outbox_id
      AND o.status = 'PROCESSING'
      AND o.claim_token = p_claim_token
      AND o.lease_until > pg_catalog.now()
    FOR UPDATE OF o, d;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true,
            'authorized', false,
            'reason', 'OUTBOX_CLAIM_MISMATCH'
        );
    END IF;

    IF v_document_status NOT IN ('ISSUED', 'PAID') THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true,
            'authorized', false,
            'reason', 'DOCUMENT_NOT_DELIVERABLE',
            'document_status', v_document_status
        );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'authorized', true,
        'document_status', v_document_status
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_cancel_pending_financial_document_outbox_on_status_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF OLD.status IS DISTINCT FROM NEW.status
       AND NEW.status NOT IN ('ISSUED', 'PAID') THEN
        WITH blocked AS (
            UPDATE public.kdj_financial_document_outbox o
            SET status = 'FAILED',
                claim_token = NULL,
                lease_until = NULL,
                last_error_code = 'DOCUMENT_NOT_DELIVERABLE',
                last_error_message = 'Dokumen tidak lagi berstatus ISSUED/PAID; pengiriman otomatis diblokir.',
                updated_at = pg_catalog.now()
            WHERE o.document_id = NEW.id
              AND o.status = 'PENDING'
            RETURNING o.id, o.document_id
        )
        INSERT INTO public.kdj_financial_document_events (
            document_id, event_type, actor_type, reason, metadata
        )
        SELECT b.document_id, 'DELIVERY_FAILED', 'SYSTEM',
               'Outbox PENDING diblokir karena status dokumen tidak lagi layak dikirim.',
               pg_catalog.jsonb_build_object(
                   'outbox_id', b.id,
                   'error_code', 'DOCUMENT_NOT_DELIVERABLE',
                   'document_status', NEW.status,
                   'attempts_incremented', false
               )
        FROM blocked b;
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_kdj_cancel_pending_financial_document_outbox
    ON public.kdj_financial_documents;
CREATE TRIGGER trg_kdj_cancel_pending_financial_document_outbox
AFTER UPDATE OF status ON public.kdj_financial_documents
FOR EACH ROW
EXECUTE FUNCTION public.kdj_cancel_pending_financial_document_outbox_on_status_change();

-- One-time reconciliation of any pre-existing PENDING row linked to a non-deliverable document.
WITH blocked AS (
    UPDATE public.kdj_financial_document_outbox o
    SET status = 'FAILED',
        claim_token = NULL,
        lease_until = NULL,
        last_error_code = 'DOCUMENT_NOT_DELIVERABLE',
        last_error_message = 'Dokumen tidak lagi berstatus ISSUED/PAID; pengiriman otomatis diblokir.',
        updated_at = pg_catalog.now()
    FROM public.kdj_financial_documents d
    WHERE d.id = o.document_id
      AND o.status = 'PENDING'
      AND d.status NOT IN ('ISSUED', 'PAID')
    RETURNING o.id, o.document_id, d.status AS document_status
)
INSERT INTO public.kdj_financial_document_events (
    document_id, event_type, actor_type, reason, metadata
)
SELECT b.document_id, 'DELIVERY_FAILED', 'SYSTEM',
       'Outbox historis diblokir saat migration karena dokumen tidak lagi layak dikirim.',
       pg_catalog.jsonb_build_object(
           'outbox_id', b.id,
           'error_code', 'DOCUMENT_NOT_DELIVERABLE',
           'document_status', b.document_status,
           'attempts_incremented', false,
           'source', 'OUTBOX_STATUS_GUARD_MIGRATION'
       )
FROM blocked b;

CREATE OR REPLACE FUNCTION public.kdj_admin_resend_financial_document(
    p_outbox_id uuid,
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
    v_row public.kdj_financial_document_outbox%ROWTYPE;
    v_document_status text;
BEGIN
    IF p_outbox_id IS NULL OR p_actor_admin_id IS NULL
       OR p_reason IS NULL OR length(pg_catalog.btrim(p_reason)) < 3 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FINANCIAL_DOCUMENT_RESEND';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role = 'Super Admin'
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'FINANCIAL_DOCUMENT_SUPER_ADMIN_REQUIRED';
    END IF;

    SELECT * INTO v_row
    FROM public.kdj_financial_document_outbox
    WHERE id = p_outbox_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'FINANCIAL_DOCUMENT_OUTBOX_NOT_FOUND';
    END IF;

    SELECT d.status INTO v_document_status
    FROM public.kdj_financial_documents d
    WHERE d.id = v_row.document_id
    FOR SHARE;
    IF NOT FOUND OR v_document_status NOT IN ('ISSUED', 'PAID') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'FINANCIAL_DOCUMENT_NOT_DELIVERABLE';
    END IF;

    IF v_row.status = 'UNKNOWN' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'UNKNOWN_DELIVERY_REQUIRES_RECONCILIATION';
    END IF;
    IF v_row.status NOT IN ('FAILED', 'SENT') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'FINANCIAL_DOCUMENT_NOT_RESENDABLE';
    END IF;

    UPDATE public.kdj_financial_document_outbox
    SET status = 'PENDING',
        claim_token = NULL,
        lease_until = NULL,
        last_error_code = NULL,
        last_error_message = NULL,
        queued_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE id = p_outbox_id
    RETURNING * INTO v_row;

    INSERT INTO public.kdj_financial_document_events (
        document_id, event_type, previous_status, new_status, actor_type, actor_admin_id,
        reason, metadata
    )
    VALUES (
        v_row.document_id, 'RESEND_REQUESTED', CASE WHEN v_row.sent_at IS NOT NULL THEN 'SENT' ELSE 'FAILED' END,
        'PENDING', 'ADMIN', v_admin.id, pg_catalog.btrim(p_reason),
        pg_catalog.jsonb_build_object('outbox_id', v_row.id, 'same_document', true)
    );

    RETURN pg_catalog.jsonb_build_object('success', true, 'status', v_row.status);
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_cancel_pending_financial_document_outbox_on_status_change()
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_resend_financial_document(uuid, uuid, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_resend_financial_document(uuid, uuid, text)
    TO service_role;

COMMENT ON FUNCTION public.kdj_cancel_pending_financial_document_outbox_on_status_change() IS
    'Terminally blocks PENDING WhatsApp Outbox rows when the immutable document status changes to SUPERSEDED/VOID.';
REVOKE ALL ON FUNCTION public.kdj_financial_document_claim_outbox_batch(integer)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_financial_document_authorize_outbox_send(uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_financial_document_claim_outbox_batch(integer)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_financial_document_authorize_outbox_send(uuid, uuid)
    TO service_role;

COMMENT ON FUNCTION public.kdj_financial_document_claim_outbox_batch(integer) IS
    'Claims only PENDING outbox rows for ISSUED/PAID documents; terminally fails PENDING rows whose linked document is SUPERSEDED/VOID/otherwise not deliverable.';

COMMENT ON FUNCTION public.kdj_financial_document_authorize_outbox_send(uuid, uuid) IS
    'Service-role-only final check of outbox claim ownership and linked document deliverability immediately before WhatsApp send.';

COMMIT;
