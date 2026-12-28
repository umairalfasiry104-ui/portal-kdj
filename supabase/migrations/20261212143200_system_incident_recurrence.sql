BEGIN;

CREATE OR REPLACE FUNCTION public.kdj_open_system_incident(
    p_fingerprint text,
    p_severity text,
    p_module text,
    p_title text,
    p_evidence jsonb DEFAULT '{}'::jsonb,
    p_correlation_id text DEFAULT NULL::text,
    p_affected_entity text DEFAULT NULL::text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_incident_id uuid;
    v_occurrence_count integer;
BEGIN
    IF p_fingerprint IS NULL OR length(p_fingerprint) NOT BETWEEN 3 AND 200
       OR p_severity IS NULL OR p_severity NOT IN ('P0', 'P1', 'P2', 'P3')
       OR p_module IS NULL OR length(p_module) NOT BETWEEN 1 AND 80
       OR p_title IS NULL OR length(p_title) NOT BETWEEN 1 AND 240
       OR pg_catalog.jsonb_typeof(COALESCE(p_evidence, '{}'::jsonb)) <> 'object'
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_INCIDENT_PAYLOAD';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_fingerprint, 0));

    SELECT i.id INTO v_incident_id
    FROM public.kdj_system_incidents AS i
    WHERE i.fingerprint = p_fingerprint
      AND i.status IN ('OPEN', 'ACKNOWLEDGED')
    ORDER BY i.created_at DESC
    LIMIT 1
    FOR UPDATE;

    IF v_incident_id IS NULL THEN
        INSERT INTO public.kdj_system_incidents (
            fingerprint, severity, module, title, evidence, correlation_id, affected_entity
        ) VALUES (
            p_fingerprint, p_severity, p_module, p_title,
            COALESCE(p_evidence, '{}'::jsonb), p_correlation_id, p_affected_entity
        ) RETURNING id INTO v_incident_id;

        INSERT INTO public.kdj_system_incident_events (incident_id, event_type, details)
        VALUES (
            v_incident_id,
            'INCIDENT_OPENED',
            pg_catalog.jsonb_build_object('severity', p_severity, 'module', p_module)
        );
    ELSE
        UPDATE public.kdj_system_incidents
        SET severity = p_severity,
            title = p_title,
            evidence = COALESCE(p_evidence, '{}'::jsonb),
            correlation_id = COALESCE(p_correlation_id, correlation_id),
            affected_entity = COALESCE(p_affected_entity, affected_entity),
            occurrence_count = occurrence_count + 1,
            last_seen_at = pg_catalog.now(),
            updated_at = pg_catalog.now()
        WHERE id = v_incident_id
        RETURNING occurrence_count INTO v_occurrence_count;

        INSERT INTO public.kdj_system_incident_events (incident_id, event_type, details)
        VALUES (
            v_incident_id,
            'INCIDENT_REOCCURRED',
            pg_catalog.jsonb_build_object(
                'severity', p_severity,
                'module', p_module,
                'occurrence_count', v_occurrence_count,
                'correlation_id', p_correlation_id
            )
        );
    END IF;

    RETURN v_incident_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_open_system_incident(text, text, text, text, jsonb, text, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_open_system_incident(text, text, text, text, jsonb, text, text)
    TO service_role;

COMMENT ON FUNCTION public.kdj_open_system_incident(text, text, text, text, jsonb, text, text)
IS 'Opens a system incident or increments its occurrence_count and appends INCIDENT_REOCCURRED for an existing active fingerprint. Restricted to service_role.';

COMMIT;
