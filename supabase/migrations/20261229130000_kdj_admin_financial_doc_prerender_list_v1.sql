BEGIN;

CREATE OR REPLACE FUNCTION public.kdj_admin_list_financial_document_prerender(
  p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ready_count integer;
  v_rendered_count integer;
  v_excluded_count integer;
  v_ready jsonb;
  v_excluded jsonb;
BEGIN
  IF p_actor_admin_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FINANCIAL_PRERENDER_ACTOR';
  END IF;

  PERFORM 1
  FROM public.admins
  WHERE id = p_actor_admin_id
    AND role = 'Super Admin'
    AND is_active IS TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'FINANCIAL_PRERENDER_FORBIDDEN';
  END IF;

  WITH classified AS (
    SELECT
      d.id,
      d.document_type,
      d.status,
      d.rendered_at,
      EXISTS (
        SELECT 1
        FROM public.kdj_financial_document_outbox AS o
        WHERE o.document_id = d.id
          AND o.status = 'FAILED'
      ) AS outbox_failed
    FROM public.kdj_financial_documents AS d
  )
  SELECT
    pg_catalog.count(*) FILTER (
      WHERE status IN ('ISSUED', 'PAID')
        AND rendered_at IS NULL
        AND outbox_failed IS FALSE
    )::integer,
    pg_catalog.count(*) FILTER (
      WHERE status IN ('ISSUED', 'PAID')
        AND rendered_at IS NOT NULL
    )::integer,
    pg_catalog.count(*) FILTER (
      WHERE status NOT IN ('ISSUED', 'PAID')
         OR outbox_failed IS TRUE
    )::integer
  INTO v_ready_count, v_rendered_count, v_excluded_count
  FROM classified;

  WITH classified AS (
    SELECT
      d.id,
      d.document_type,
      d.status,
      d.rendered_at,
      EXISTS (
        SELECT 1
        FROM public.kdj_financial_document_outbox AS o
        WHERE o.document_id = d.id
          AND o.status = 'FAILED'
      ) AS outbox_failed
    FROM public.kdj_financial_documents AS d
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'document_id', ready.id,
        'document_type', ready.document_type,
        'status', ready.status
      ) ORDER BY ready.id
    ),
    '[]'::jsonb
  )
  INTO v_ready
  FROM (
    SELECT id, document_type, status
    FROM classified
    WHERE status IN ('ISSUED', 'PAID')
      AND rendered_at IS NULL
      AND outbox_failed IS FALSE
    ORDER BY id
    LIMIT 200
  ) AS ready;

  WITH classified AS (
    SELECT
      d.id,
      d.document_type,
      d.status,
      d.rendered_at,
      EXISTS (
        SELECT 1
        FROM public.kdj_financial_document_outbox AS o
        WHERE o.document_id = d.id
          AND o.status = 'FAILED'
      ) AS outbox_failed
    FROM public.kdj_financial_documents AS d
  )
  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'document_id', excluded.id,
        'document_type', excluded.document_type,
        'status', excluded.status,
        'reason', CASE
          WHEN excluded.status = 'SUPERSEDED' THEN 'SUPERSEDED'
          WHEN excluded.outbox_failed IS TRUE THEN 'OUTBOX_FAILED'
          ELSE 'STATUS_NOT_RENDERABLE'
        END
      ) ORDER BY excluded.id
    ),
    '[]'::jsonb
  )
  INTO v_excluded
  FROM (
    SELECT id, document_type, status, outbox_failed
    FROM classified
    WHERE status NOT IN ('ISSUED', 'PAID')
       OR outbox_failed IS TRUE
    ORDER BY id
    LIMIT 200
  ) AS excluded;

  RETURN pg_catalog.jsonb_build_object(
    'summary', pg_catalog.jsonb_build_object(
      'ready_to_render', COALESCE(v_ready_count, 0),
      'already_rendered', COALESCE(v_rendered_count, 0),
      'excluded', COALESCE(v_excluded_count, 0)
    ),
    'eligible_documents', v_ready,
    'excluded_documents', v_excluded
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_prepare_financial_document_prerender(
  p_actor_admin_id uuid,
  p_document_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_document public.kdj_financial_documents%ROWTYPE;
  v_outbox_failed boolean;
BEGIN
  IF p_actor_admin_id IS NULL OR p_document_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FINANCIAL_PRERENDER_REQUEST';
  END IF;

  PERFORM 1
  FROM public.admins
  WHERE id = p_actor_admin_id
    AND role = 'Super Admin'
    AND is_active IS TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'FINANCIAL_PRERENDER_FORBIDDEN';
  END IF;

  SELECT d.*
  INTO v_document
  FROM public.kdj_financial_documents AS d
  WHERE d.id = p_document_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'eligible', false,
      'document_type', NULL,
      'status', NULL,
      'error_code', 'FINANCIAL_DOCUMENT_NOT_FOUND'
    );
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.kdj_financial_document_outbox AS o
    WHERE o.document_id = v_document.id
      AND o.status = 'FAILED'
  )
  INTO v_outbox_failed;

  IF v_document.status = 'SUPERSEDED' THEN
    RETURN pg_catalog.jsonb_build_object(
      'eligible', false,
      'document_type', v_document.document_type,
      'status', v_document.status,
      'error_code', 'SUPERSEDED_DOCUMENT'
    );
  END IF;

  IF v_outbox_failed IS TRUE THEN
    RETURN pg_catalog.jsonb_build_object(
      'eligible', false,
      'document_type', v_document.document_type,
      'status', v_document.status,
      'error_code', 'OUTBOX_FAILED'
    );
  END IF;

  IF v_document.status NOT IN ('ISSUED', 'PAID') THEN
    RETURN pg_catalog.jsonb_build_object(
      'eligible', false,
      'document_type', v_document.document_type,
      'status', v_document.status,
      'error_code', 'DOCUMENT_NOT_RENDERABLE'
    );
  END IF;

  IF v_document.rendered_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'eligible', false,
      'document_type', v_document.document_type,
      'status', v_document.status,
      'error_code', 'ALREADY_RENDERED'
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'eligible', true,
    'document_type', v_document.document_type,
    'status', v_document.status,
    'document', pg_catalog.jsonb_build_object(
      'id', v_document.id,
      'pendaftar_id', v_document.pendaftar_id,
      'document_type', v_document.document_type,
      'document_number', v_document.document_number,
      'amount_idr', v_document.amount_idr,
      'currency', v_document.currency,
      'status', v_document.status,
      'issued_at', v_document.issued_at,
      'due_at', v_document.due_at,
      'paid_at', v_document.paid_at,
      'supersedes_document_id', v_document.supersedes_document_id,
      'document_snapshot', v_document.document_snapshot,
      'storage_bucket', v_document.storage_bucket,
      'storage_path', v_document.storage_path,
      'sha256', v_document.sha256,
      'rendered_at', v_document.rendered_at
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_list_financial_document_prerender(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_prepare_financial_document_prerender(uuid, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_admin_list_financial_document_prerender(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_prepare_financial_document_prerender(uuid, uuid) TO service_role;

COMMIT;
