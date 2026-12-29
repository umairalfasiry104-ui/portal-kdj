BEGIN;

-- Email dispatch is intentionally isolated from the WhatsApp outbox. The existing
-- WhatsApp worker claims every PENDING row and requires recipient_phone.
CREATE TABLE IF NOT EXISTS public.kdj_financial_document_email_outbox (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    document_id uuid NOT NULL REFERENCES public.kdj_financial_documents(id) ON DELETE RESTRICT,
    channel text NOT NULL DEFAULT 'EMAIL' CHECK (channel = 'EMAIL'),
    status text NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'UNKNOWN')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    claim_token uuid,
    lease_until timestamptz,
    last_error_code text CHECK (last_error_code IS NULL OR last_error_code IN (
        'RECIPIENT_EMAIL_MISSING',
        'ARTIFACT_NOT_RENDERED',
        'ARTIFACT_CHECKSUM_MISMATCH',
        'SMTP_SEND_FAILED',
        'SMTP_CONFIG_MISSING',
        'DOCUMENT_NOT_DELIVERABLE',
        'SUPERSEDED_DOCUMENT',
        'OUTBOX_FAILED',
        'DELIVERY_OUTCOME_UNKNOWN'
    )),
    sent_at timestamptz,
    created_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    last_actor_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT kdj_financial_document_email_outbox_unique_document UNIQUE (document_id),
    CONSTRAINT kdj_financial_document_email_outbox_lease_check CHECK (
        (status = 'PROCESSING' AND claim_token IS NOT NULL AND lease_until IS NOT NULL)
        OR
        (status <> 'PROCESSING' AND claim_token IS NULL AND lease_until IS NULL)
    ),
    CONSTRAINT kdj_financial_document_email_outbox_sent_check
        CHECK (status <> 'SENT' OR sent_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_kdj_financial_document_email_outbox_pending
    ON public.kdj_financial_document_email_outbox (created_at, id)
    WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS public.kdj_financial_document_email_dispatch_events (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    email_outbox_id uuid NOT NULL
        REFERENCES public.kdj_financial_document_email_outbox(id) ON DELETE RESTRICT,
    document_id uuid NOT NULL
        REFERENCES public.kdj_financial_documents(id) ON DELETE RESTRICT,
    event_type text NOT NULL CHECK (event_type IN ('CLAIMED', 'HELD', 'SENT', 'RELEASED', 'FAILED', 'UNKNOWN')),
    error_code text CHECK (error_code IS NULL OR error_code IN (
        'RECIPIENT_EMAIL_MISSING',
        'ARTIFACT_NOT_RENDERED',
        'ARTIFACT_CHECKSUM_MISMATCH',
        'SMTP_SEND_FAILED',
        'SMTP_CONFIG_MISSING',
        'DOCUMENT_NOT_DELIVERABLE',
        'SUPERSEDED_DOCUMENT',
        'OUTBOX_FAILED',
        'DELIVERY_OUTCOME_UNKNOWN'
    )),
    actor_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_catalog.jsonb_typeof(metadata) = 'object'),
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_kdj_financial_document_email_dispatch_events_document
    ON public.kdj_financial_document_email_dispatch_events (document_id, created_at DESC);

ALTER TABLE public.kdj_financial_document_email_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_financial_document_email_dispatch_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_financial_document_email_outbox FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.kdj_financial_document_email_dispatch_events FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.kdj_financial_document_email_dispatch_events_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'FINANCIAL_EMAIL_DISPATCH_AUDIT_IMMUTABLE';
    RETURN OLD;
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_financial_document_email_dispatch_events_immutable()
    FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER kdj_financial_document_email_dispatch_events_no_update
    BEFORE UPDATE OR DELETE ON public.kdj_financial_document_email_dispatch_events
    FOR EACH ROW EXECUTE FUNCTION public.kdj_financial_document_email_dispatch_events_immutable();

CREATE OR REPLACE FUNCTION public.kdj_admin_get_financial_document_email_dispatch(
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_summary jsonb;
    v_items jsonb;
BEGIN
    IF p_actor_admin_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FINANCIAL_EMAIL_DISPATCH_ACTOR';
    END IF;

    PERFORM 1
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND role = 'Super Admin'
      AND is_active IS TRUE
      AND disabled_at IS NULL
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'FINANCIAL_EMAIL_DISPATCH_FORBIDDEN';
    END IF;

    WITH classified AS (
        SELECT
            d.id,
            d.document_type,
            d.document_number,
            d.status AS document_status,
            d.issued_at,
            (d.rendered_at IS NOT NULL
                AND d.storage_path IS NOT NULL
                AND d.sha256 IS NOT NULL
                AND d.storage_bucket = 'kdj-financial-documents') AS rendered,
            (NULLIF(pg_catalog.btrim(p.email), '') IS NOT NULL) AS has_email,
            EXISTS (
                SELECT 1
                FROM public.kdj_financial_document_outbox wa
                WHERE wa.document_id = d.id
                  AND wa.status = 'FAILED'
            ) AS whatsapp_failed,
            email_outbox.status AS email_status,
            email_outbox.last_error_code
        FROM public.kdj_financial_documents d
        LEFT JOIN public.pendaftar p ON p.id = d.pendaftar_id
        LEFT JOIN public.kdj_financial_document_email_outbox email_outbox
            ON email_outbox.document_id = d.id
    )
    SELECT pg_catalog.jsonb_build_object(
        'ready_to_send', pg_catalog.count(*) FILTER (
            WHERE document_status IN ('ISSUED', 'PAID')
              AND rendered IS TRUE
              AND has_email IS TRUE
              AND whatsapp_failed IS FALSE
              AND COALESCE(email_status, 'PENDING') = 'PENDING'
        ),
        'email_missing', pg_catalog.count(*) FILTER (
            WHERE document_status IN ('ISSUED', 'PAID')
              AND has_email IS FALSE
              AND COALESCE(email_status, 'PENDING') NOT IN ('SENT', 'FAILED', 'UNKNOWN')
        ),
        'not_rendered', pg_catalog.count(*) FILTER (
            WHERE document_status IN ('ISSUED', 'PAID')
              AND rendered IS FALSE
              AND COALESCE(email_status, 'PENDING') NOT IN ('SENT', 'FAILED', 'UNKNOWN')
        ),
        'sent', pg_catalog.count(*) FILTER (WHERE email_status = 'SENT'),
        'excluded', pg_catalog.count(*) FILTER (
            WHERE document_status NOT IN ('ISSUED', 'PAID')
               OR whatsapp_failed IS TRUE
               OR email_status IN ('FAILED', 'UNKNOWN')
        )
    )
    INTO v_summary
    FROM classified;

    WITH classified AS (
        SELECT
            d.id,
            d.document_type,
            d.document_number,
            d.status AS document_status,
            (d.rendered_at IS NOT NULL
                AND d.storage_path IS NOT NULL
                AND d.sha256 IS NOT NULL
                AND d.storage_bucket = 'kdj-financial-documents') AS rendered,
            (NULLIF(pg_catalog.btrim(p.email), '') IS NOT NULL) AS has_email,
            EXISTS (
                SELECT 1
                FROM public.kdj_financial_document_outbox wa
                WHERE wa.document_id = d.id
                  AND wa.status = 'FAILED'
            ) AS whatsapp_failed,
            COALESCE(email_outbox.status, 'PENDING') AS outbox_status,
            email_outbox.last_error_code,
            d.issued_at
        FROM public.kdj_financial_documents d
        LEFT JOIN public.pendaftar p ON p.id = d.pendaftar_id
        LEFT JOIN public.kdj_financial_document_email_outbox email_outbox
            ON email_outbox.document_id = d.id
    )
    SELECT COALESCE(
        pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
                'document_id', item.id,
                'document_type', item.document_type,
                'document_number', item.document_number,
                'document_status', item.document_status,
                'rendered', item.rendered,
                'has_email', item.has_email,
                'outbox_status', CASE
                    WHEN item.whatsapp_failed IS TRUE THEN 'FAILED'
                    ELSE item.outbox_status
                END,
                'last_error_code', CASE
                    WHEN item.last_error_code = 'RECIPIENT_EMAIL_MISSING' AND item.has_email IS TRUE THEN NULL
                    WHEN item.last_error_code = 'ARTIFACT_NOT_RENDERED' AND item.rendered IS TRUE THEN NULL
                    ELSE COALESCE(
                        item.last_error_code,
                        CASE
                            WHEN item.document_status = 'SUPERSEDED' THEN 'SUPERSEDED_DOCUMENT'
                            WHEN item.document_status NOT IN ('ISSUED', 'PAID') THEN 'DOCUMENT_NOT_DELIVERABLE'
                            WHEN item.whatsapp_failed IS TRUE THEN 'OUTBOX_FAILED'
                            WHEN item.has_email IS FALSE THEN 'RECIPIENT_EMAIL_MISSING'
                            WHEN item.rendered IS FALSE THEN 'ARTIFACT_NOT_RENDERED'
                            ELSE NULL
                        END
                    )
                END
            ) ORDER BY item.issued_at DESC, item.id
        ),
        '[]'::jsonb
    )
    INTO v_items
    FROM (
        SELECT *
        FROM classified
        ORDER BY issued_at DESC, id
        LIMIT 200
    ) item;

    RETURN pg_catalog.jsonb_build_object(
        'summary', COALESCE(v_summary, '{}'::jsonb),
        'items', COALESCE(v_items, '[]'::jsonb)
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_claim_financial_document_email_dispatch(
    p_actor_admin_id uuid,
    p_document_ids uuid[] DEFAULT NULL,
    p_batch_size integer DEFAULT 1
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_doc record;
    v_email text;
    v_outbox public.kdj_financial_document_email_outbox%ROWTYPE;
    v_claim_token uuid;
    v_results jsonb := '[]'::jsonb;
    v_code text;
BEGIN
    IF p_actor_admin_id IS NULL
       OR p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 5
       OR (p_document_ids IS NOT NULL AND (
            pg_catalog.cardinality(p_document_ids) < 1
            OR pg_catalog.cardinality(p_document_ids) > 5
            OR (SELECT pg_catalog.count(DISTINCT x) FROM pg_catalog.unnest(p_document_ids) x)
                <> pg_catalog.cardinality(p_document_ids)
       )) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FINANCIAL_EMAIL_DISPATCH_REQUEST';
    END IF;

    PERFORM 1
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND role = 'Super Admin'
      AND is_active IS TRUE
      AND disabled_at IS NULL
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'FINANCIAL_EMAIL_DISPATCH_FORBIDDEN';
    END IF;

    FOR v_doc IN
        SELECT d.id, d.document_type, d.document_number, d.status,
               d.pendaftar_id, d.rendered_at, d.storage_bucket, d.storage_path, d.sha256
        FROM public.kdj_financial_documents d
        WHERE (
            p_document_ids IS NOT NULL
            AND d.id = ANY (p_document_ids)
        ) OR (
            p_document_ids IS NULL
            AND d.status IN ('ISSUED', 'PAID')
            AND NOT EXISTS (
                SELECT 1 FROM public.kdj_financial_document_outbox wa
                WHERE wa.document_id = d.id AND wa.status = 'FAILED'
            )
            AND NOT EXISTS (
                SELECT 1 FROM public.kdj_financial_document_email_outbox sent
                WHERE sent.document_id = d.id
                  AND sent.status IN ('SENT', 'FAILED', 'UNKNOWN')
            )
        )
        ORDER BY d.issued_at, d.id
        LIMIT CASE WHEN p_document_ids IS NULL THEN p_batch_size ELSE 5 END
    LOOP
        IF v_doc.status = 'SUPERSEDED' THEN
            v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'document_id', v_doc.id, 'document_type', v_doc.document_type,
                'document_number', v_doc.document_number, 'status', v_doc.status,
                'claimed', false, 'error_code', 'SUPERSEDED_DOCUMENT'
            ));
            CONTINUE;
        END IF;

        IF v_doc.status NOT IN ('ISSUED', 'PAID') THEN
            v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'document_id', v_doc.id, 'document_type', v_doc.document_type,
                'document_number', v_doc.document_number, 'status', v_doc.status,
                'claimed', false, 'error_code', 'DOCUMENT_NOT_DELIVERABLE'
            ));
            CONTINUE;
        END IF;

        INSERT INTO public.kdj_financial_document_email_outbox (
            document_id, created_by_admin_id, last_actor_admin_id
        )
        VALUES (v_doc.id, p_actor_admin_id, p_actor_admin_id)
        ON CONFLICT (document_id) DO NOTHING;

        SELECT *
        INTO v_outbox
        FROM public.kdj_financial_document_email_outbox
        WHERE document_id = v_doc.id
        FOR UPDATE;

        IF v_outbox.status = 'SENT' THEN
            v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'document_id', v_doc.id, 'document_type', v_doc.document_type,
                'document_number', v_doc.document_number, 'status', v_doc.status,
                'claimed', false, 'error_code', 'ALREADY_SENT'
            ));
            CONTINUE;
        END IF;

        IF v_outbox.status = 'FAILED' THEN
            v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'document_id', v_doc.id, 'document_type', v_doc.document_type,
                'document_number', v_doc.document_number, 'status', v_doc.status,
                'claimed', false, 'error_code', COALESCE(v_outbox.last_error_code, 'DOCUMENT_NOT_DELIVERABLE')
            ));
            CONTINUE;
        END IF;

        IF v_outbox.status = 'UNKNOWN' THEN
            v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'document_id', v_doc.id, 'document_type', v_doc.document_type,
                'document_number', v_doc.document_number, 'status', v_doc.status,
                'claimed', false, 'error_code', 'DELIVERY_OUTCOME_UNKNOWN'
            ));
            CONTINUE;
        END IF;

        IF v_outbox.status = 'PROCESSING' THEN
            IF v_outbox.lease_until > pg_catalog.now() THEN
                v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                    'document_id', v_doc.id, 'document_type', v_doc.document_type,
                    'document_number', v_doc.document_number, 'status', v_doc.status,
                    'claimed', false, 'error_code', 'DISPATCH_ALREADY_CLAIMED'
                ));
                CONTINUE;
            END IF;

            UPDATE public.kdj_financial_document_email_outbox
            SET status = 'UNKNOWN',
                claim_token = NULL,
                lease_until = NULL,
                last_error_code = 'DELIVERY_OUTCOME_UNKNOWN',
                last_actor_admin_id = p_actor_admin_id,
                updated_at = pg_catalog.now()
            WHERE id = v_outbox.id;

            INSERT INTO public.kdj_financial_document_email_dispatch_events (
                email_outbox_id, document_id, event_type, error_code, actor_admin_id, metadata
            )
            VALUES (
                v_outbox.id, v_doc.id, 'UNKNOWN', 'DELIVERY_OUTCOME_UNKNOWN', p_actor_admin_id,
                pg_catalog.jsonb_build_object('channel', 'EMAIL', 'attempts', v_outbox.attempts)
            );

            v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'document_id', v_doc.id, 'document_type', v_doc.document_type,
                'document_number', v_doc.document_number, 'status', v_doc.status,
                'claimed', false, 'error_code', 'DELIVERY_OUTCOME_UNKNOWN'
            ));
            CONTINUE;
        END IF;

        SELECT NULLIF(pg_catalog.btrim(p.email), '')
        INTO v_email
        FROM public.pendaftar p
        WHERE p.id = v_doc.pendaftar_id;

        IF v_email IS NULL THEN
            v_code := 'RECIPIENT_EMAIL_MISSING';
        ELSIF v_doc.rendered_at IS NULL
           OR v_doc.storage_bucket <> 'kdj-financial-documents'
           OR v_doc.storage_path IS NULL
           OR v_doc.sha256 IS NULL THEN
            v_code := 'ARTIFACT_NOT_RENDERED';
        ELSIF EXISTS (
            SELECT 1
            FROM public.kdj_financial_document_outbox wa
            WHERE wa.document_id = v_doc.id AND wa.status = 'FAILED'
        ) THEN
            v_code := 'OUTBOX_FAILED';
        ELSE
            v_code := NULL;
        END IF;

        IF v_code IS NOT NULL THEN
            UPDATE public.kdj_financial_document_email_outbox
            SET status = 'PENDING',
                last_error_code = v_code,
                last_actor_admin_id = p_actor_admin_id,
                updated_at = pg_catalog.now()
            WHERE id = v_outbox.id;

            IF v_outbox.last_error_code IS DISTINCT FROM v_code THEN
                INSERT INTO public.kdj_financial_document_email_dispatch_events (
                    email_outbox_id, document_id, event_type, error_code, actor_admin_id, metadata
                )
                VALUES (
                    v_outbox.id, v_doc.id, 'HELD', v_code, p_actor_admin_id,
                    pg_catalog.jsonb_build_object('channel', 'EMAIL', 'attempts', v_outbox.attempts)
                );
            END IF;

            IF v_code = 'OUTBOX_FAILED' THEN
                UPDATE public.kdj_financial_document_email_outbox
                SET status = 'FAILED',
                    last_error_code = 'OUTBOX_FAILED',
                    updated_at = pg_catalog.now()
                WHERE id = v_outbox.id;
            END IF;

            v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'document_id', v_doc.id, 'document_type', v_doc.document_type,
                'document_number', v_doc.document_number, 'status', v_doc.status,
                'claimed', false, 'error_code', v_code
            ));
            CONTINUE;
        END IF;

        v_claim_token := pg_catalog.gen_random_uuid();
        UPDATE public.kdj_financial_document_email_outbox
        SET status = 'PROCESSING',
            claim_token = v_claim_token,
            lease_until = pg_catalog.now() + interval '5 minutes',
            attempts = attempts + 1,
            last_error_code = NULL,
            last_actor_admin_id = p_actor_admin_id,
            updated_at = pg_catalog.now()
        WHERE id = v_outbox.id;

        INSERT INTO public.kdj_financial_document_email_dispatch_events (
            email_outbox_id, document_id, event_type, actor_admin_id, metadata
        )
        VALUES (
            v_outbox.id, v_doc.id, 'CLAIMED', p_actor_admin_id,
            pg_catalog.jsonb_build_object('channel', 'EMAIL', 'attempts', v_outbox.attempts + 1)
        );

        v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'document_id', v_doc.id,
            'document_type', v_doc.document_type,
            'document_number', v_doc.document_number,
            'status', v_doc.status,
            'claimed', true,
            'outbox_id', v_outbox.id,
            'claim_token', v_claim_token,
            'recipient_email', v_email,
            'storage_bucket', v_doc.storage_bucket,
            'storage_path', v_doc.storage_path,
            'sha256', v_doc.sha256
        ));
    END LOOP;

    RETURN pg_catalog.jsonb_build_object('success', true, 'results', v_results);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_authorize_financial_document_email_dispatch(
    p_actor_admin_id uuid,
    p_document_id uuid,
    p_claim_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_outbox public.kdj_financial_document_email_outbox%ROWTYPE;
    v_doc record;
    v_email text;
    v_error_code text;
BEGIN
    IF p_actor_admin_id IS NULL OR p_document_id IS NULL OR p_claim_token IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FINANCIAL_EMAIL_DISPATCH_AUTHORIZATION';
    END IF;

    PERFORM 1
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND role = 'Super Admin'
      AND is_active IS TRUE
      AND disabled_at IS NULL
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'FINANCIAL_EMAIL_DISPATCH_FORBIDDEN';
    END IF;

    SELECT *
    INTO v_outbox
    FROM public.kdj_financial_document_email_outbox
    WHERE document_id = p_document_id
    FOR UPDATE;

    IF NOT FOUND OR v_outbox.status <> 'PROCESSING'
       OR v_outbox.claim_token <> p_claim_token
       OR v_outbox.lease_until <= pg_catalog.now() THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'authorized', false, 'error_code', 'DISPATCH_ALREADY_CLAIMED'
        );
    END IF;

    SELECT d.id, d.document_type, d.document_number, d.status,
           d.storage_bucket, d.storage_path, d.sha256, d.rendered_at,
           NULLIF(pg_catalog.btrim(p.email), '') AS recipient_email
    INTO v_doc
    FROM public.kdj_financial_documents d
    LEFT JOIN public.pendaftar p ON p.id = d.pendaftar_id
    WHERE d.id = p_document_id
    FOR SHARE OF d;

    IF NOT FOUND THEN
        v_error_code := 'DOCUMENT_NOT_DELIVERABLE';
    ELSIF v_doc.status = 'SUPERSEDED' THEN
        v_error_code := 'SUPERSEDED_DOCUMENT';
    ELSIF v_doc.status NOT IN ('ISSUED', 'PAID') THEN
        v_error_code := 'DOCUMENT_NOT_DELIVERABLE';
    ELSIF v_doc.recipient_email IS NULL THEN
        v_error_code := 'RECIPIENT_EMAIL_MISSING';
    ELSIF v_doc.rendered_at IS NULL
       OR v_doc.storage_bucket <> 'kdj-financial-documents'
       OR v_doc.storage_path IS NULL
       OR v_doc.sha256 IS NULL THEN
        v_error_code := 'ARTIFACT_NOT_RENDERED';
    ELSIF EXISTS (
        SELECT 1 FROM public.kdj_financial_document_outbox wa
        WHERE wa.document_id = p_document_id AND wa.status = 'FAILED'
    ) THEN
        v_error_code := 'OUTBOX_FAILED';
    ELSE
        v_error_code := NULL;
    END IF;

    IF v_error_code IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'authorized', false, 'error_code', v_error_code
        );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'authorized', true,
        'document_id', v_doc.id,
        'document_type', v_doc.document_type,
        'document_number', v_doc.document_number,
        'status', v_doc.status,
        'recipient_email', v_doc.recipient_email,
        'storage_bucket', v_doc.storage_bucket,
        'storage_path', v_doc.storage_path,
        'sha256', v_doc.sha256
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_finish_financial_document_email_dispatch(
    p_actor_admin_id uuid,
    p_document_id uuid,
    p_claim_token uuid,
    p_outcome text,
    p_error_code text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_outbox public.kdj_financial_document_email_outbox%ROWTYPE;
    v_status text;
    v_code text;
    v_event text;
BEGIN
    IF p_actor_admin_id IS NULL OR p_document_id IS NULL OR p_claim_token IS NULL
       OR p_outcome NOT IN ('SENT', 'RETRY', 'FAILED', 'HOLD', 'UNKNOWN') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FINANCIAL_EMAIL_DISPATCH_FINISH';
    END IF;

    PERFORM 1
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND role = 'Super Admin'
      AND is_active IS TRUE
      AND disabled_at IS NULL
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'FINANCIAL_EMAIL_DISPATCH_FORBIDDEN';
    END IF;

    v_code := CASE WHEN p_outcome = 'SENT' THEN NULL ELSE p_error_code END;
    IF (p_outcome = 'RETRY' AND v_code <> 'SMTP_SEND_FAILED')
       OR (p_outcome = 'FAILED' AND v_code NOT IN (
            'ARTIFACT_CHECKSUM_MISMATCH', 'DOCUMENT_NOT_DELIVERABLE', 'SUPERSEDED_DOCUMENT', 'OUTBOX_FAILED'
       ))
       OR (p_outcome = 'HOLD' AND v_code NOT IN (
            'RECIPIENT_EMAIL_MISSING', 'ARTIFACT_NOT_RENDERED', 'SMTP_CONFIG_MISSING', 'DOCUMENT_NOT_DELIVERABLE',
            'SUPERSEDED_DOCUMENT', 'OUTBOX_FAILED'
       ))
       OR (p_outcome = 'UNKNOWN' AND v_code NOT IN ('SMTP_SEND_FAILED', 'DELIVERY_OUTCOME_UNKNOWN')) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FINANCIAL_EMAIL_DISPATCH_ERROR_CODE';
    END IF;

    SELECT *
    INTO v_outbox
    FROM public.kdj_financial_document_email_outbox
    WHERE document_id = p_document_id
    FOR UPDATE;

    IF NOT FOUND OR v_outbox.status <> 'PROCESSING' OR v_outbox.claim_token <> p_claim_token THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'FINANCIAL_EMAIL_DISPATCH_CLAIM_MISMATCH';
    END IF;

    v_status := CASE
        WHEN p_outcome = 'SENT' THEN 'SENT'
        WHEN p_outcome = 'FAILED' THEN 'FAILED'
        WHEN p_outcome = 'UNKNOWN' THEN 'UNKNOWN'
        WHEN p_outcome = 'HOLD' AND v_code IN ('DOCUMENT_NOT_DELIVERABLE', 'SUPERSEDED_DOCUMENT', 'OUTBOX_FAILED') THEN 'FAILED'
        ELSE 'PENDING'
    END;
    v_event := CASE
        WHEN p_outcome = 'SENT' THEN 'SENT'
        WHEN p_outcome = 'FAILED' THEN 'FAILED'
        WHEN p_outcome = 'UNKNOWN' THEN 'UNKNOWN'
        WHEN p_outcome = 'HOLD' THEN 'HELD'
        ELSE 'RELEASED'
    END;

    UPDATE public.kdj_financial_document_email_outbox
    SET status = v_status,
        claim_token = NULL,
        lease_until = NULL,
        sent_at = CASE WHEN p_outcome = 'SENT' THEN pg_catalog.now() ELSE sent_at END,
        last_error_code = v_code,
        attempts = CASE WHEN p_outcome = 'HOLD' THEN CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END ELSE attempts END,
        last_actor_admin_id = p_actor_admin_id,
        updated_at = pg_catalog.now()
    WHERE id = v_outbox.id;

    INSERT INTO public.kdj_financial_document_email_dispatch_events (
        email_outbox_id, document_id, event_type, error_code, actor_admin_id, metadata
    )
    VALUES (
        v_outbox.id, p_document_id, v_event, v_code, p_actor_admin_id,
        pg_catalog.jsonb_build_object('channel', 'EMAIL', 'attempts', v_outbox.attempts)
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'document_id', p_document_id,
        'channel', 'EMAIL', 'status', v_status, 'error_code', v_code
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_get_financial_document_email_dispatch(uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_claim_financial_document_email_dispatch(uuid, uuid[], integer)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_authorize_financial_document_email_dispatch(uuid, uuid, uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_finish_financial_document_email_dispatch(uuid, uuid, uuid, text, text)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_admin_get_financial_document_email_dispatch(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_claim_financial_document_email_dispatch(uuid, uuid[], integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_authorize_financial_document_email_dispatch(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_finish_financial_document_email_dispatch(uuid, uuid, uuid, text, text) TO service_role;

COMMENT ON TABLE public.kdj_financial_document_email_outbox IS
    'Private EMAIL-only dispatch state. Separate from the WhatsApp outbox; never stores recipient email addresses.';
COMMENT ON TABLE public.kdj_financial_document_email_dispatch_events IS
    'Sanitized EMAIL dispatch audit events; excludes recipient addresses and message content.';

COMMIT;
