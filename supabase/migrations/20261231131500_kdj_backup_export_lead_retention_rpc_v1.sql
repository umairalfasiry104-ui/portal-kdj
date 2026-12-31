BEGIN;

CREATE OR REPLACE FUNCTION public.kdj_backup_export_lead_retention_rows_v1(
  p_table_name text,
  p_offset integer,
  p_limit integer
)
RETURNS SETOF jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order_column text;
BEGIN
  IF p_offset IS NULL OR p_limit IS NULL
     OR p_offset < 0 OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'Invalid backup export pagination'
      USING ERRCODE = '22023';
  END IF;

  IF p_table_name IS NULL THEN
    RAISE EXCEPTION 'Table not allowed for backup export'
      USING ERRCODE = '22023';
  END IF;

  CASE p_table_name
    WHEN 'kdj_lead_retention_batches' THEN
      v_order_column := 'id';
    WHEN 'kdj_lead_retention_batch_items' THEN
      v_order_column := 'id';
    WHEN 'kdj_lead_retention_legal_holds' THEN
      v_order_column := 'id';
    WHEN 'kdj_lead_retention_suppressions' THEN
      v_order_column := 'phone_local';
    WHEN 'kdj_lead_retention_storage_queue' THEN
      v_order_column := 'id';
    WHEN 'kdj_lead_retention_deletion_log' THEN
      v_order_column := 'id';
    WHEN 'kdj_lead_retention_events' THEN
      v_order_column := 'id';
    ELSE
      RAISE EXCEPTION 'Table not allowed for backup export'
        USING ERRCODE = '22023';
  END CASE;

  RETURN QUERY EXECUTE pg_catalog.format(
    'SELECT pg_catalog.to_jsonb(t) FROM public.%I AS t ORDER BY t.%I ASC OFFSET $1 LIMIT $2',
    p_table_name,
    v_order_column
  )
  USING p_offset, p_limit;
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_backup_export_lead_retention_rows_v1(text, integer, integer)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_backup_export_lead_retention_rows_v1(text, integer, integer)
  TO service_role;

COMMIT;
