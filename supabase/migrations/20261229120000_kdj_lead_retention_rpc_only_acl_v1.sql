BEGIN;

ALTER TABLE public.kdj_lead_retention_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_lead_retention_batch_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_lead_retention_legal_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_lead_retention_suppressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_lead_retention_storage_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_lead_retention_deletion_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_lead_retention_events ENABLE ROW LEVEL SECURITY;

DO $policy_guard$
DECLARE
  v_policy_count integer;
BEGIN
  SELECT pg_catalog.count(*)::integer
  INTO v_policy_count
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public'
    AND tablename = ANY(ARRAY[
      'kdj_lead_retention_batches',
      'kdj_lead_retention_batch_items',
      'kdj_lead_retention_legal_holds',
      'kdj_lead_retention_suppressions',
      'kdj_lead_retention_storage_queue',
      'kdj_lead_retention_deletion_log',
      'kdj_lead_retention_events'
    ]);

  IF v_policy_count <> 0 THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'LEAD_RETENTION_POLICY_PRECONDITION_FAILED';
  END IF;
END;
$policy_guard$;

CREATE OR REPLACE FUNCTION public.kdj_admin_get_lead_retention_batches(
  p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_batches jsonb;
BEGIN
  IF p_actor_admin_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_RETENTION_ACTOR';
  END IF;

  PERFORM 1
  FROM public.admins AS a
  WHERE a.id = p_actor_admin_id
    AND a.role = 'Super Admin'
    AND a.is_active IS TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'LEAD_RETENTION_FORBIDDEN';
  END IF;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(batch_row) ORDER BY batch_row.created_at DESC),
    '[]'::jsonb
  )
  INTO v_batches
  FROM (
    SELECT
      id, status, retention_months, cutoff_at, total_items, eligible_items,
      blocked_items, preview_summary, created_by_type, created_at,
      approved_at, executed_at
    FROM public.kdj_lead_retention_batches
    ORDER BY created_at DESC
    LIMIT 10
  ) AS batch_row;

  RETURN pg_catalog.jsonb_build_object('batches', v_batches);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_get_lead_retention_batch_snapshot(
  p_actor_admin_id uuid,
  p_batch_id uuid,
  p_offset integer DEFAULT 0,
  p_page_size integer DEFAULT 200
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_batch jsonb;
  v_items jsonb;
  v_logs jsonb;
  v_items_count integer;
  v_eligible integer;
  v_blocked integer;
  v_deleted integer;
  v_stale integer;
  v_storage_pending integer;
  v_storage_failed integer;
  v_storage_done integer;
BEGIN
  IF p_actor_admin_id IS NULL OR p_batch_id IS NULL
     OR p_offset IS NULL OR p_offset < 0 OR p_offset > 50000
     OR p_page_size IS NULL OR p_page_size < 1 OR p_page_size > 200 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_RETENTION_SNAPSHOT_REQUEST';
  END IF;

  PERFORM 1
  FROM public.admins AS a
  WHERE a.id = p_actor_admin_id
    AND a.role = 'Super Admin'
    AND a.is_active IS TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'LEAD_RETENTION_FORBIDDEN';
  END IF;

  SELECT pg_catalog.jsonb_build_object(
    'id', b.id,
    'status', b.status,
    'retention_months', b.retention_months,
    'cutoff_at', b.cutoff_at,
    'total_items', b.total_items,
    'eligible_items', b.eligible_items,
    'blocked_items', b.blocked_items,
    'preview_summary', b.preview_summary,
    'created_by_type', b.created_by_type,
    'created_at', b.created_at,
    'approved_at', b.approved_at,
    'approval_reason', b.approval_reason,
    'executed_at', b.executed_at,
    'execution_reason', b.execution_reason,
    'execution_summary', b.execution_summary
  )
  INTO v_batch
  FROM public.kdj_lead_retention_batches AS b
  WHERE b.id = p_batch_id;

  IF v_batch IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) FILTER (WHERE status = 'ELIGIBLE')::integer,
    pg_catalog.count(*) FILTER (WHERE status = 'BLOCKED')::integer,
    pg_catalog.count(*) FILTER (WHERE status = 'DELETED')::integer,
    pg_catalog.count(*) FILTER (WHERE status = 'STALE')::integer
  INTO v_items_count, v_eligible, v_blocked, v_deleted, v_stale
  FROM public.kdj_lead_retention_batch_items
  WHERE batch_id = p_batch_id;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(item_row.item_json ORDER BY item_row.last_activity_at ASC),
    '[]'::jsonb
  )
  INTO v_items
  FROM (
    SELECT
      pg_catalog.jsonb_build_object(
        'id', i.id,
        'entity_type', i.entity_type,
        'last_activity_at', i.last_activity_at,
        'status', i.status,
        'block_reason', i.block_reason,
        'phone_masked',
          CASE
            WHEN pg_catalog.length(phone_digits.digits) < 8 THEN '***'
            ELSE pg_catalog.left(phone_digits.digits, 4)
              || pg_catalog.repeat('*', GREATEST(2, pg_catalog.length(phone_digits.digits) - 7))
              || pg_catalog.right(phone_digits.digits, 3)
          END,
        'opt_out', (f.opted_out_at IS NOT NULL)
      ) AS item_json,
      i.last_activity_at
    FROM (
      SELECT id, entity_type, pendaftar_id, profile_id, last_activity_at, status, block_reason
      FROM public.kdj_lead_retention_batch_items
      WHERE batch_id = p_batch_id
      ORDER BY last_activity_at ASC
      LIMIT p_page_size OFFSET p_offset
    ) AS i
    LEFT JOIN public.pendaftar AS p ON p.id = i.pendaftar_id
    LEFT JOIN public.kdj_followup_profiles AS f ON f.profile_id = i.profile_id
    CROSS JOIN LATERAL (
      SELECT pg_catalog.regexp_replace(
        COALESCE(NULLIF(f.phone_local, ''), NULLIF(p.no_wa, ''), p.phone, ''),
        '[^0-9]', '', 'g'
      ) AS digits
    ) AS phone_digits
  ) AS item_row;

  SELECT
    pg_catalog.count(*) FILTER (WHERE status = 'PENDING')::integer,
    pg_catalog.count(*) FILTER (WHERE status = 'FAILED')::integer,
    pg_catalog.count(*) FILTER (WHERE status = 'DONE')::integer
  INTO v_storage_pending, v_storage_failed, v_storage_done
  FROM public.kdj_lead_retention_storage_queue
  WHERE batch_id = p_batch_id;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(pg_catalog.to_jsonb(log_row) ORDER BY log_row.deleted_at DESC),
    '[]'::jsonb
  )
  INTO v_logs
  FROM (
    SELECT
      id, source_entity_type, source_ref_hash, retained_as_suppression,
      deleted_tables, storage_objects_queued, deleted_at
    FROM public.kdj_lead_retention_deletion_log
    WHERE batch_id = p_batch_id
    ORDER BY deleted_at DESC
    LIMIT 100
  ) AS log_row;

  RETURN pg_catalog.jsonb_build_object(
    'batch', v_batch,
    'items_count', COALESCE(v_items_count, 0),
    'items_offset', p_offset,
    'status_counts', pg_catalog.jsonb_build_object(
      'eligible', COALESCE(v_eligible, 0),
      'blocked', COALESCE(v_blocked, 0),
      'deleted', COALESCE(v_deleted, 0),
      'stale', COALESCE(v_stale, 0)
    ),
    'items_page_size', p_page_size,
    'items', v_items,
    'storage', pg_catalog.jsonb_build_object(
      'pending', COALESCE(v_storage_pending, 0),
      'failed', COALESCE(v_storage_failed, 0),
      'done', COALESCE(v_storage_done, 0)
    ),
    'deletion_logs', v_logs
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_get_lead_retention_storage_queue(
  p_actor_admin_id uuid,
  p_batch_id uuid,
  p_limit integer DEFAULT 100
)
RETURNS TABLE (
  id uuid,
  bucket_id text,
  object_path text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_actor_admin_id IS NULL OR p_batch_id IS NULL
     OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_RETENTION_STORAGE_QUEUE_REQUEST';
  END IF;

  PERFORM 1
  FROM public.admins AS a
  WHERE a.id = p_actor_admin_id
    AND a.role = 'Super Admin'
    AND a.is_active IS TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'LEAD_RETENTION_FORBIDDEN';
  END IF;

  RETURN QUERY
  SELECT q.id, q.bucket_id, q.object_path
  FROM public.kdj_lead_retention_storage_queue AS q
  WHERE q.batch_id = p_batch_id
    AND q.status IN ('PENDING', 'FAILED')
    AND q.object_path IS NOT NULL
  ORDER BY q.created_at ASC
  LIMIT p_limit;
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_get_lead_retention_storage_counts(
  p_actor_admin_id uuid,
  p_batch_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_pending integer;
  v_failed integer;
  v_done integer;
BEGIN
  IF p_actor_admin_id IS NULL OR p_batch_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_RETENTION_STORAGE_COUNT_REQUEST';
  END IF;

  PERFORM 1
  FROM public.admins AS a
  WHERE a.id = p_actor_admin_id
    AND a.role = 'Super Admin'
    AND a.is_active IS TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'LEAD_RETENTION_FORBIDDEN';
  END IF;

  SELECT
    pg_catalog.count(*) FILTER (WHERE status = 'PENDING')::integer,
    pg_catalog.count(*) FILTER (WHERE status = 'FAILED')::integer,
    pg_catalog.count(*) FILTER (WHERE status = 'DONE')::integer
  INTO v_pending, v_failed, v_done
  FROM public.kdj_lead_retention_storage_queue
  WHERE batch_id = p_batch_id;

  RETURN pg_catalog.jsonb_build_object(
    'pending', COALESCE(v_pending, 0),
    'failed', COALESCE(v_failed, 0),
    'done', COALESCE(v_done, 0)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_get_lead_retention_batches(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_get_lead_retention_batch_snapshot(uuid, uuid, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_get_lead_retention_storage_queue(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_get_lead_retention_storage_counts(uuid, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_admin_get_lead_retention_batches(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_get_lead_retention_batch_snapshot(uuid, uuid, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_get_lead_retention_storage_queue(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_get_lead_retention_storage_counts(uuid, uuid) TO service_role;

REVOKE ALL PRIVILEGES ON TABLE public.kdj_lead_retention_batches FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.kdj_lead_retention_batch_items FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.kdj_lead_retention_legal_holds FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.kdj_lead_retention_suppressions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.kdj_lead_retention_storage_queue FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.kdj_lead_retention_deletion_log FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL PRIVILEGES ON TABLE public.kdj_lead_retention_events FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
