-- Correct stale H-45 joins in the two legacy lead-retention functions.
-- Definitions are based on active Production pg_get_functiondef output.
-- H-45 exceptions link through order_id -> kdj_departure_orders.id.
BEGIN;

CREATE OR REPLACE FUNCTION public.kdj_system_prepare_lead_retention_batch_legacy_v1()
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_batch_id uuid;
  v_total integer := 0;
  v_eligible integer := 0;
  v_blocked integer := 0;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('kdj:lead-retention-batch', 0));

  -- Refresh pending previews on every scheduled run. An approved batch is
  -- preserved for up to 30 days so the owner can complete the second stage.
  UPDATE public.kdj_lead_retention_batches
  SET status = 'EXPIRED', updated_at = now()
  WHERE status IN ('PREVIEW','NO_CANDIDATES');

  UPDATE public.kdj_lead_retention_batches
  SET status = 'EXPIRED', updated_at = now()
  WHERE status = 'APPROVED'
    AND approved_at < now() - interval '30 days';

  SELECT id INTO v_batch_id
  FROM public.kdj_lead_retention_batches
  WHERE status = 'APPROVED'
  ORDER BY created_at DESC
  LIMIT 1;

  IF v_batch_id IS NOT NULL THEN
    RETURN v_batch_id;
  END IF;

  INSERT INTO public.kdj_lead_retention_batches (
    status, cutoff_at, created_by_type, preview_summary
  )
  VALUES ('PREVIEW', now() - interval '12 months', 'SYSTEM', '{}'::jsonb)
  RETURNING id INTO v_batch_id;

  WITH pendaftar_candidates AS (
    SELECT
      'PENDAFTAR'::text AS entity_type,
      p.id AS pendaftar_id,
      pf.profile_id,
      GREATEST(
        COALESCE(p.created_at, 'epoch'::timestamptz),
        COALESCE(p.updated_at, 'epoch'::timestamptz),
        COALESCE(pf.first_inbound_at, 'epoch'::timestamptz),
        COALESCE(pf.last_inbound_at, 'epoch'::timestamptz),
        COALESCE(pf.updated_at, 'epoch'::timestamptz),
        COALESCE(cs.last_activity_at, 'epoch'::timestamptz),
        COALESCE(q.updated_at, 'epoch'::timestamptz),
        COALESCE(ev.last_event_at, 'epoch'::timestamptz),
        COALESCE(sch.last_schedule_at, 'epoch'::timestamptz),
        COALESCE(jobs.last_job_at, 'epoch'::timestamptz),
        COALESCE(wa_identity.updated_at, 'epoch'::timestamptz)
      ) AS last_activity_at,
      CASE
        WHEN EXISTS (
          SELECT 1 FROM public.kdj_lead_retention_legal_holds h
          WHERE h.subject_type = 'PENDAFTAR'
            AND h.subject_key = md5(p.id::text)
            AND h.is_active IS TRUE
        ) THEN 'LEGAL_HOLD'
        WHEN p.chat_handler = 'HUMAN' OR cs.conversation_status = 'HUMAN' THEN 'HUMAN_HANDOVER'
        WHEN sch.has_future_schedule IS TRUE THEN 'ACTIVE_OR_FUTURE_SCHEDULE'
        WHEN EXISTS (
          SELECT 1
          FROM public.booking_notification_outbox bno
          JOIN public.jadwal_konsultasi s ON s.id = bno.booking_id
          WHERE s.no_wa IN (p.no_wa, p.phone, pf.phone_local)
            AND bno.status IN ('PENDING','PROCESSING','FAILED','UNKNOWN')
        ) THEN 'BOOKING_NOTIFICATION_UNRESOLVED'
        WHEN p.bukti_bayar_url IS NOT NULL
          OR p.status_pembayaran IS DISTINCT FROM 'Belum Bayar'
          OR EXISTS (SELECT 1 FROM public.kdj_registration_payments rp WHERE rp.pendaftar_id = p.id)
          OR EXISTS (SELECT 1 FROM public.kdj_registration_payment_events rpe WHERE rpe.pendaftar_id = p.id)
          OR EXISTS (SELECT 1 FROM public.kdj_registration_events re WHERE re.pendaftar_id = p.id)
          OR EXISTS (SELECT 1 FROM public.kdj_departure_orders dpo WHERE dpo.pendaftar_id = p.id)
          OR EXISTS (SELECT 1 FROM public.kdj_departure_installments di WHERE di.pendaftar_id = p.id)
          OR EXISTS (SELECT 1 FROM public.kdj_departure_payment_events dpe WHERE dpe.pendaftar_id = p.id)
          OR EXISTS (SELECT 1 FROM public.kdj_financial_documents fd WHERE fd.pendaftar_id = p.id)
          OR EXISTS (SELECT 1 FROM public.kdj_student_progress sp WHERE sp.pendaftar_id = p.id)
          OR EXISTS (SELECT 1 FROM public.kdj_student_progress_documents spd WHERE spd.pendaftar_id = p.id)
          OR EXISTS (SELECT 1 FROM public.kdj_student_progress_events spe WHERE spe.pendaftar_id = p.id)
          OR EXISTS (SELECT 1 FROM public.kdj_registration_status_notification_outbox rso WHERE rso.pendaftar_id = p.id)
          OR EXISTS (
          SELECT 1
          FROM public.kdj_departure_h45_exceptions hx
          JOIN public.kdj_departure_orders o ON o.id = hx.order_id
          WHERE o.pendaftar_id = p.id
        )
        THEN 'REGISTRATION_OR_FINANCIAL_ARTIFACT'
        ELSE NULL
      END AS block_reason
    FROM public.pendaftar p
    LEFT JOIN LATERAL (
      SELECT f.*
      FROM public.kdj_followup_profiles f
      WHERE f.phone_local = p.no_wa OR f.phone_local = p.phone
      ORDER BY f.updated_at DESC
      LIMIT 1
    ) pf ON true
    LEFT JOIN public.kdj_followup_conversation_state cs
      ON cs.phone_local = COALESCE(pf.phone_local, p.no_wa, p.phone)
    LEFT JOIN public.kdj_lead_qualifications q
      ON q.phone_local = COALESCE(pf.phone_local, p.no_wa, p.phone)
    LEFT JOIN LATERAL (
      SELECT
        GREATEST(
          COALESCE((SELECT max(x.created_at) FROM public.kdj_followup_consent_events x WHERE x.phone_local = ANY(ARRAY[p.no_wa, p.phone, pf.phone_local])), 'epoch'::timestamptz),
          COALESCE((SELECT max(x.received_at) FROM public.kdj_followup_cloud_reply_events x WHERE x.phone_local = ANY(ARRAY[p.no_wa, p.phone, pf.phone_local])), 'epoch'::timestamptz),
          COALESCE((SELECT max(x.created_at) FROM public.kdj_followup_control_events x WHERE x.phone_local = ANY(ARRAY[p.no_wa, p.phone, pf.phone_local])), 'epoch'::timestamptz),
          COALESCE((SELECT max(x.created_at) FROM public.kdj_lead_qualification_events x WHERE x.phone_local = ANY(ARRAY[p.no_wa, p.phone, pf.phone_local])), 'epoch'::timestamptz),
          COALESCE((
            SELECT max(bno.updated_at)
            FROM public.booking_notification_outbox bno
            JOIN public.jadwal_konsultasi s ON s.id = bno.booking_id
            WHERE s.no_wa IN (p.no_wa, p.phone, pf.phone_local)
          ), 'epoch'::timestamptz)
        ) AS last_event_at
    ) ev ON true
    LEFT JOIN LATERAL (
      SELECT max(s.updated_at) AS last_schedule_at,
             bool_or(s.jadwal_pilihan > now()) AS has_future_schedule
      FROM public.jadwal_konsultasi s
      WHERE s.no_wa IN (p.no_wa, p.phone, pf.phone_local)
    ) sch ON true
    LEFT JOIN LATERAL (
      SELECT max(j.updated_at) AS last_job_at
      FROM public.kdj_followup_jobs j
      WHERE j.phone_local = ANY(ARRAY[p.no_wa, p.phone, pf.phone_local])
    ) jobs ON true
    LEFT JOIN public.wa_contact_identity_map wa_identity
      ON wa_identity.phone_local = COALESCE(pf.phone_local, p.no_wa, p.phone)
    WHERE p.status_pendaftaran = 'Leads Baru'
  ),
  profile_only_candidates AS (
    SELECT
      'PROFILE_ONLY'::text AS entity_type,
      NULL::uuid AS pendaftar_id,
      pf.profile_id,
      GREATEST(
        COALESCE(pf.first_inbound_at, 'epoch'::timestamptz),
        COALESCE(pf.last_inbound_at, 'epoch'::timestamptz),
        COALESCE(pf.updated_at, 'epoch'::timestamptz),
        COALESCE(cs.last_activity_at, 'epoch'::timestamptz),
        COALESCE(q.updated_at, 'epoch'::timestamptz),
        COALESCE(ev.last_event_at, 'epoch'::timestamptz),
        COALESCE(sch.last_schedule_at, 'epoch'::timestamptz),
        COALESCE(jobs.last_job_at, 'epoch'::timestamptz),
        COALESCE(wa_identity.updated_at, 'epoch'::timestamptz)
      ) AS last_activity_at,
      CASE
        WHEN EXISTS (
          SELECT 1 FROM public.kdj_lead_retention_legal_holds h
          WHERE h.subject_type = 'PROFILE_ONLY'
            AND h.subject_key = md5(pf.profile_id::text)
            AND h.is_active IS TRUE
        ) THEN 'LEGAL_HOLD'
        WHEN cs.conversation_status = 'HUMAN' THEN 'HUMAN_HANDOVER'
        WHEN sch.has_future_schedule IS TRUE THEN 'ACTIVE_OR_FUTURE_SCHEDULE'
        WHEN EXISTS (
          SELECT 1
          FROM public.booking_notification_outbox bno
          JOIN public.jadwal_konsultasi s ON s.id = bno.booking_id
          WHERE s.no_wa = pf.phone_local
            AND bno.status IN ('PENDING','PROCESSING','FAILED','UNKNOWN')
        ) THEN 'BOOKING_NOTIFICATION_UNRESOLVED'
        ELSE NULL
      END AS block_reason
    FROM public.kdj_followup_profiles pf
    LEFT JOIN public.kdj_followup_conversation_state cs
      ON cs.phone_local = pf.phone_local
    LEFT JOIN public.kdj_lead_qualifications q
      ON q.phone_local = pf.phone_local
    LEFT JOIN LATERAL (
      SELECT
        GREATEST(
          COALESCE((SELECT max(x.created_at) FROM public.kdj_followup_consent_events x WHERE x.phone_local = pf.phone_local), 'epoch'::timestamptz),
          COALESCE((SELECT max(x.received_at) FROM public.kdj_followup_cloud_reply_events x WHERE x.phone_local = pf.phone_local), 'epoch'::timestamptz),
          COALESCE((SELECT max(x.created_at) FROM public.kdj_followup_control_events x WHERE x.phone_local = pf.phone_local), 'epoch'::timestamptz),
          COALESCE((
            SELECT max(bno.updated_at)
            FROM public.booking_notification_outbox bno
            JOIN public.jadwal_konsultasi s ON s.id = bno.booking_id
            WHERE s.no_wa = pf.phone_local
          ), 'epoch'::timestamptz)
        ) AS last_event_at
    ) ev ON true
    LEFT JOIN LATERAL (
      SELECT max(s.updated_at) AS last_schedule_at,
             bool_or(s.jadwal_pilihan > now()) AS has_future_schedule
      FROM public.jadwal_konsultasi s
      WHERE s.no_wa = pf.phone_local
    ) sch ON true
    LEFT JOIN LATERAL (
      SELECT max(j.updated_at) AS last_job_at
      FROM public.kdj_followup_jobs j
      WHERE j.phone_local = pf.phone_local
    ) jobs ON true
    LEFT JOIN public.wa_contact_identity_map wa_identity
      ON wa_identity.phone_local = pf.phone_local
    WHERE NOT EXISTS (
      SELECT 1 FROM public.pendaftar p
      WHERE p.no_wa = pf.phone_local OR p.phone = pf.phone_local
    )
  ),
  candidates AS (
    SELECT * FROM pendaftar_candidates
    UNION ALL
    SELECT * FROM profile_only_candidates
  ),
  aged AS (
    SELECT *
    FROM candidates
    WHERE last_activity_at <= now() - interval '12 months'
  )
  INSERT INTO public.kdj_lead_retention_batch_items (
    batch_id, entity_type, pendaftar_id, profile_id,
    last_activity_at, status, block_reason
  )
  SELECT
    v_batch_id, entity_type, pendaftar_id, profile_id,
    last_activity_at,
    CASE WHEN block_reason IS NULL THEN 'ELIGIBLE' ELSE 'BLOCKED' END,
    block_reason
  FROM aged;

  SELECT count(*)::integer,
         count(*) FILTER (WHERE status = 'ELIGIBLE')::integer,
         count(*) FILTER (WHERE status = 'BLOCKED')::integer
  INTO v_total, v_eligible, v_blocked
  FROM public.kdj_lead_retention_batch_items
  WHERE batch_id = v_batch_id;

  UPDATE public.kdj_lead_retention_batches
  SET
    status = CASE WHEN v_total = 0 THEN 'NO_CANDIDATES' ELSE 'PREVIEW' END,
    total_items = v_total,
    eligible_items = v_eligible,
    blocked_items = v_blocked,
    preview_summary = jsonb_build_object(
      'total', v_total,
      'eligible', v_eligible,
      'blocked', v_blocked,
      'blocked_by_reason', (
        SELECT coalesce(jsonb_object_agg(reason, item_count), '{}'::jsonb)
        FROM (
          SELECT block_reason AS reason, count(*) AS item_count
          FROM public.kdj_lead_retention_batch_items
          WHERE batch_id = v_batch_id AND block_reason IS NOT NULL
          GROUP BY block_reason
        ) reasons
      ),
      'retention_months', 12,
      'cutoff_at', now() - interval '12 months'
    ),
    updated_at = now()
  WHERE id = v_batch_id;

  INSERT INTO public.kdj_lead_retention_events (batch_id, action, details)
  VALUES (
    v_batch_id,
    'BATCH_CREATED',
    jsonb_build_object('total', v_total, 'eligible', v_eligible, 'blocked', v_blocked)
  );

  RETURN v_batch_id;
END;
$function$
;

REVOKE ALL ON FUNCTION public.kdj_system_prepare_lead_retention_batch_legacy_v1()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_execute_lead_retention_batch_legacy_v1(p_actor_admin_id uuid, p_batch_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_admin public.admins%ROWTYPE;
  v_batch public.kdj_lead_retention_batches%ROWTYPE;
  v_item public.kdj_lead_retention_batch_items%ROWTYPE;
  v_p public.pendaftar%ROWTYPE;
  v_f public.kdj_followup_profiles%ROWTYPE;
  v_phone text;
  v_phone_values text[];
  v_activity timestamptz;
  v_opt_out timestamptz;
  v_block_reason text;
  v_queued integer;
  v_deleted integer := 0;
  v_blocked integer := 0;
  v_stale integer := 0;
  v_suppressed integer := 0;
  v_tables text[];
  v_source_hash text;
  v_item_queued integer;
BEGIN
  IF p_actor_admin_id IS NULL OR p_batch_id IS NULL OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_RETENTION_EXECUTION';
  END IF;

  SELECT * INTO v_admin
  FROM public.admins
  WHERE id = p_actor_admin_id AND is_active IS TRUE
  FOR SHARE;

  IF NOT FOUND OR v_admin.role <> 'Super Admin' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'LEAD_RETENTION_FORBIDDEN';
  END IF;

  SELECT * INTO v_batch
  FROM public.kdj_lead_retention_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND OR v_batch.status <> 'APPROVED'
     OR v_batch.approved_at < now() - interval '30 days' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'LEAD_RETENTION_BATCH_NOT_EXECUTABLE';
  END IF;

  FOR v_item IN
    SELECT *
    FROM public.kdj_lead_retention_batch_items
    WHERE batch_id = p_batch_id AND status = 'ELIGIBLE'
    ORDER BY created_at
    FOR UPDATE
  LOOP
    v_block_reason := NULL;
    v_p := NULL;
    v_f := NULL;
    v_phone := NULL;
    v_phone_values := ARRAY[]::text[];
    v_activity := 'epoch'::timestamptz;
    v_opt_out := NULL;

    IF v_item.pendaftar_id IS NOT NULL THEN
      SELECT * INTO v_p
      FROM public.pendaftar
      WHERE id = v_item.pendaftar_id
      FOR UPDATE;

      IF NOT FOUND OR v_p.status_pendaftaran <> 'Leads Baru' THEN
        v_block_reason := 'REGISTRATION_STATUS_CHANGED';
      ELSE
        v_phone := v_p.no_wa;
        v_phone_values := array_remove(ARRAY[v_p.no_wa, v_p.phone], NULL);
      END IF;
    END IF;

    IF v_item.profile_id IS NOT NULL THEN
      SELECT * INTO v_f
      FROM public.kdj_followup_profiles
      WHERE profile_id = v_item.profile_id
      FOR UPDATE;

      IF FOUND THEN
        v_phone := COALESCE(v_f.phone_local, v_phone);
        v_opt_out := v_f.opted_out_at;
        SELECT COALESCE(array_agg(DISTINCT input.phone), ARRAY[]::text[])
        INTO v_phone_values
        FROM unnest(v_phone_values || ARRAY[v_f.phone_local]) AS input(phone)
        WHERE input.phone IS NOT NULL;
      ELSIF v_item.entity_type = 'PROFILE_ONLY' THEN
        v_block_reason := 'PROFILE_NOT_FOUND';
      END IF;
    END IF;

    IF cardinality(v_phone_values) > 0 THEN
      SELECT COALESCE(
        v_opt_out,
        (SELECT max(e.created_at)
         FROM public.kdj_followup_consent_events e
         WHERE e.phone_local = ANY(v_phone_values)
           AND e.action = 'WITHDRAWN')
      )
      INTO v_opt_out;
    END IF;

    IF v_block_reason IS NULL AND v_phone IS NULL THEN
      v_block_reason := 'LEAD_IDENTITY_NOT_FOUND';
    END IF;

    IF v_block_reason IS NULL THEN
      IF EXISTS (
        SELECT 1 FROM public.kdj_lead_retention_legal_holds h
        WHERE h.subject_type = CASE WHEN v_item.entity_type = 'PENDAFTAR' THEN 'PENDAFTAR' ELSE 'PROFILE_ONLY' END
          AND h.subject_key = md5(CASE WHEN v_item.entity_type = 'PENDAFTAR' THEN v_item.pendaftar_id::text ELSE v_item.profile_id::text END)
          AND h.is_active IS TRUE
      ) THEN
        v_block_reason := 'LEGAL_HOLD';
      ELSIF v_item.entity_type = 'PROFILE_ONLY' AND EXISTS (
        SELECT 1 FROM public.pendaftar p
        WHERE p.no_wa = ANY(v_phone_values) OR p.phone = ANY(v_phone_values)
      ) THEN
        v_block_reason := 'REGISTRATION_CREATED_AFTER_PREVIEW';
      ELSIF (v_item.pendaftar_id IS NOT NULL AND v_p.chat_handler = 'HUMAN')
        OR EXISTS (
          SELECT 1 FROM public.kdj_followup_conversation_state cs
          WHERE cs.phone_local = ANY(v_phone_values) AND cs.conversation_status = 'HUMAN'
        ) THEN
        v_block_reason := 'HUMAN_HANDOVER';
      ELSIF EXISTS (
        SELECT 1 FROM public.jadwal_konsultasi s
        WHERE s.no_wa = ANY(v_phone_values) AND s.jadwal_pilihan > now()
      ) THEN
        v_block_reason := 'ACTIVE_OR_FUTURE_SCHEDULE';
      ELSIF EXISTS (
        SELECT 1
        FROM public.booking_notification_outbox bno
        JOIN public.jadwal_konsultasi s ON s.id = bno.booking_id
        WHERE s.no_wa = ANY(v_phone_values)
          AND bno.status IN ('PENDING','PROCESSING','FAILED','UNKNOWN')
      ) THEN
        v_block_reason := 'BOOKING_NOTIFICATION_UNRESOLVED';
      ELSIF v_item.pendaftar_id IS NOT NULL AND (
        v_p.bukti_bayar_url IS NOT NULL
        OR v_p.status_pembayaran IS DISTINCT FROM 'Belum Bayar'
        OR EXISTS (SELECT 1 FROM public.kdj_registration_payments x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (SELECT 1 FROM public.kdj_registration_payment_events x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (SELECT 1 FROM public.kdj_registration_events x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (SELECT 1 FROM public.kdj_departure_orders x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (SELECT 1 FROM public.kdj_departure_installments x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (SELECT 1 FROM public.kdj_departure_payment_events x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (SELECT 1 FROM public.kdj_financial_documents x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (SELECT 1 FROM public.kdj_student_progress x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (SELECT 1 FROM public.kdj_student_progress_documents x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (SELECT 1 FROM public.kdj_student_progress_events x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (SELECT 1 FROM public.kdj_registration_status_notification_outbox x WHERE x.pendaftar_id = v_p.id)
        OR EXISTS (
          SELECT 1
          FROM public.kdj_departure_h45_exceptions hx
          JOIN public.kdj_departure_orders o ON o.id = hx.order_id
          WHERE o.pendaftar_id = v_p.id
        )
      ) THEN
        v_block_reason := 'REGISTRATION_OR_FINANCIAL_ARTIFACT';
      END IF;
    END IF;

    IF v_block_reason IS NULL THEN
      SELECT GREATEST(
        COALESCE(v_p.updated_at, 'epoch'::timestamptz),
        COALESCE(v_f.updated_at, 'epoch'::timestamptz),
        COALESCE(v_f.last_inbound_at, 'epoch'::timestamptz),
        COALESCE((SELECT max(x.last_activity_at) FROM public.kdj_followup_conversation_state x WHERE x.phone_local = ANY(v_phone_values)), 'epoch'::timestamptz),
        COALESCE((SELECT max(x.updated_at) FROM public.kdj_lead_qualifications x WHERE x.phone_local = ANY(v_phone_values)), 'epoch'::timestamptz),
        COALESCE((SELECT max(x.created_at) FROM public.kdj_lead_qualification_events x WHERE x.phone_local = ANY(v_phone_values)), 'epoch'::timestamptz),
        COALESCE((SELECT max(x.created_at) FROM public.kdj_followup_control_events x WHERE x.phone_local = ANY(v_phone_values)), 'epoch'::timestamptz),
        COALESCE((SELECT max(x.created_at) FROM public.kdj_followup_consent_events x WHERE x.phone_local = ANY(v_phone_values)), 'epoch'::timestamptz),
        COALESCE((SELECT max(x.received_at) FROM public.kdj_followup_cloud_reply_events x WHERE x.phone_local = ANY(v_phone_values)), 'epoch'::timestamptz),
        COALESCE((SELECT max(x.updated_at) FROM public.kdj_followup_jobs x WHERE x.phone_local = ANY(v_phone_values)), 'epoch'::timestamptz),
        COALESCE((SELECT max(x.updated_at) FROM public.jadwal_konsultasi x WHERE x.no_wa = ANY(v_phone_values)), 'epoch'::timestamptz),
        COALESCE((SELECT max(x.updated_at) FROM public.wa_contact_identity_map x WHERE x.phone_local = ANY(v_phone_values)), 'epoch'::timestamptz),
        COALESCE((
          SELECT max(bno.updated_at)
          FROM public.booking_notification_outbox bno
          JOIN public.jadwal_konsultasi s ON s.id = bno.booking_id
          WHERE s.no_wa = ANY(v_phone_values)
        ), 'epoch'::timestamptz)
      ) INTO v_activity;

      IF v_activity > now() - interval '12 months' THEN
        v_block_reason := 'RECENT_ACTIVITY_AFTER_PREVIEW';
      END IF;
    END IF;

    IF v_block_reason IS NOT NULL THEN
      UPDATE public.kdj_lead_retention_batch_items
      SET status = CASE WHEN v_block_reason = 'RECENT_ACTIVITY_AFTER_PREVIEW' THEN 'STALE' ELSE 'BLOCKED' END,
          block_reason = v_block_reason,
          updated_at = now()
      WHERE id = v_item.id;

      IF v_block_reason = 'RECENT_ACTIVITY_AFTER_PREVIEW' THEN
        v_stale := v_stale + 1;
      ELSE
        v_blocked := v_blocked + 1;
      END IF;
      CONTINUE;
    END IF;

    v_tables := ARRAY[]::text[];

    IF v_item.pendaftar_id IS NOT NULL THEN
      INSERT INTO public.kdj_lead_retention_storage_queue (
        batch_id, batch_item_id, bucket_id, object_path
      )
      SELECT p_batch_id, v_item.id, 'berkas_kdj', d.file_path
      FROM public.dokumen_pendaftar d
      WHERE d.pendaftar_id = v_item.pendaftar_id
      ON CONFLICT (bucket_id, object_path) DO NOTHING;

      GET DIAGNOSTICS v_item_queued = ROW_COUNT;
      v_tables := array_append(v_tables, 'dokumen_pendaftar');
    ELSE
      v_item_queued := 0;
    END IF;

    UPDATE public.kdj_followup_control_events
    SET profile_id = NULL,
        phone_local = 'REDACTED:' || id::text,
        is_redacted = true,
        reason = 'Lead control event redacted under the approved retention workflow'
    WHERE profile_id = v_item.profile_id
       OR phone_local = ANY(v_phone_values);

    DELETE FROM public.kdj_followup_jobs
    WHERE phone_local = ANY(v_phone_values);
    v_tables := array_append(v_tables, 'kdj_followup_jobs');

    IF v_opt_out IS NOT NULL THEN
      WITH optouts AS (
        SELECT e.phone_local, max(e.created_at) AS opted_out_at, 'CONSENT_WITHDRAWAL'::text AS source
        FROM public.kdj_followup_consent_events e
        WHERE e.phone_local = ANY(v_phone_values)
          AND e.action = 'WITHDRAWN'
        GROUP BY e.phone_local
        UNION ALL
        SELECT v_f.phone_local, v_f.opted_out_at, 'EXISTING_PROFILE'::text
        WHERE v_f.profile_id IS NOT NULL AND v_f.opted_out_at IS NOT NULL
      ),
      normalized_optouts AS (
        SELECT
          phone_local,
          max(opted_out_at) AS opted_out_at,
          CASE WHEN bool_or(source = 'EXISTING_PROFILE')
            THEN 'EXISTING_PROFILE' ELSE 'CONSENT_WITHDRAWAL' END AS source
        FROM optouts
        GROUP BY phone_local
      )
      INSERT INTO public.kdj_lead_retention_suppressions (phone_local, opted_out_at, source)
      SELECT phone_local, opted_out_at, source
      FROM normalized_optouts
      ON CONFLICT (phone_local) DO UPDATE
      SET opted_out_at = GREATEST(
            public.kdj_lead_retention_suppressions.opted_out_at,
            EXCLUDED.opted_out_at
          ),
          source = CASE
            WHEN public.kdj_lead_retention_suppressions.source = 'EXISTING_PROFILE'
              THEN 'EXISTING_PROFILE'
            ELSE EXCLUDED.source
          END,
          updated_at = now();
    END IF;

    UPDATE public.kdj_followup_consent_events
    SET phone_local = 'REDACTED:' || id::text,
        is_redacted = true,
        consent_text = '[REDACTED AFTER 12-MONTH LEAD RETENTION]',
        evidence = jsonb_build_object(
          'retention_redacted', true,
          'subject_ref_hash', md5(v_phone),
          'original_event_at', created_at
        )
    WHERE phone_local = ANY(v_phone_values);
    v_tables := array_append(v_tables, 'kdj_followup_consent_events:redacted');

    DELETE FROM public.kdj_followup_cloud_reply_events
    WHERE phone_local = ANY(v_phone_values);
    v_tables := array_append(v_tables, 'kdj_followup_cloud_reply_events');

    UPDATE public.kdj_lead_qualification_events
    SET qualification_id = NULL,
        phone_local = 'REDACTED:' || id::text,
        is_redacted = true,
        rationale = '[REDACTED AFTER 12-MONTH LEAD RETENTION]',
        evidence = jsonb_build_object(
          'retention_redacted', true,
          'subject_ref_hash', md5(v_phone),
          'original_event_at', created_at
        )
    WHERE phone_local = ANY(v_phone_values);
    v_tables := array_append(v_tables, 'kdj_lead_qualification_events:redacted');

    DELETE FROM public.kdj_lead_qualifications
    WHERE phone_local = ANY(v_phone_values);
    v_tables := array_append(v_tables, 'kdj_lead_qualifications');

    DELETE FROM public.kdj_followup_conversation_state
    WHERE phone_local = ANY(v_phone_values);
    v_tables := array_append(v_tables, 'kdj_followup_conversation_state');

    DELETE FROM public.wa_contact_identity_map
    WHERE phone_local = ANY(v_phone_values);
    v_tables := array_append(v_tables, 'wa_contact_identity_map');

    DELETE FROM public.otp_auth
    WHERE no_wa = ANY(v_phone_values);
    v_tables := array_append(v_tables, 'otp_auth');

    UPDATE public.booking_notification_outbox
    SET recipient_phone = 'REDACTED:' || id::text,
        recipient_name = 'Lead dihapus sesuai retensi',
        last_error = CASE
          WHEN last_error IS NULL THEN NULL
          ELSE 'Provider error detail redacted under lead retention workflow'
        END,
        updated_at = now()
    WHERE booking_id IN (
      SELECT s.id FROM public.jadwal_konsultasi s
      WHERE s.no_wa = ANY(v_phone_values)
    );
    v_tables := array_append(v_tables, 'booking_notification_outbox:anonymized');

    UPDATE public.jadwal_konsultasi
    SET no_wa = 'REDACTED:' || id::text,
        nama_leads = 'Lead dihapus sesuai retensi',
        topik = NULL,
        catatan = NULL,
        notification_error = CASE
          WHEN notification_error IS NULL THEN NULL
          ELSE 'Notification error detail redacted under lead retention workflow'
        END,
        updated_at = now()
    WHERE no_wa = ANY(v_phone_values);
    v_tables := array_append(v_tables, 'jadwal_konsultasi:anonymized');

    IF v_item.pendaftar_id IS NOT NULL THEN
      DELETE FROM public.pendaftar
      WHERE id = v_item.pendaftar_id;
      v_tables := array_append(v_tables, 'pendaftar');
    END IF;

    IF v_item.profile_id IS NOT NULL AND v_f.profile_id IS NOT NULL THEN
      IF v_opt_out IS NOT NULL THEN
        UPDATE public.kdj_followup_profiles
        SET consent_granted = false,
            consent_source = NULL,
            consent_text_version = NULL,
            consented_at = NULL,
            opted_out_at = v_opt_out,
            consent_evidence = jsonb_build_object(
              'retained_for', 'suppression_only',
              'opted_out_at', v_opt_out
            ),
            first_inbound_at = NULL,
            last_inbound_at = NULL,
            last_inbound_message_id = NULL,
            sequence_id = NULL,
            sequence_status = 'STOPPED',
            stop_reason = 'RETENTION_SUPPRESSION_ONLY',
            admin_stopped_at = NULL,
            admin_stopped_by = NULL,
            admin_stop_reason = NULL,
            consent_prompt_claimed_at = NULL,
            consent_prompted_at = NULL,
            consent_prompt_version = NULL,
            consent_prompt_message_id = NULL,
            consent_prompt_claim_token = NULL,
            consent_prompt_lease_expires_at = NULL,
            consent_prompt_sequence_id = NULL,
            consent_prompt_send_started_at = NULL,
            consent_prompt_outcome = NULL,
            consent_prompt_failure_code = NULL,
            consent_prompt_attempt_count = 0,
            updated_at = now()
        WHERE profile_id = v_f.profile_id;
        v_suppressed := v_suppressed + 1;
        v_tables := array_append(v_tables, 'kdj_followup_profiles:suppression_only');
      ELSE
        DELETE FROM public.kdj_followup_profiles
        WHERE profile_id = v_f.profile_id;
        v_tables := array_append(v_tables, 'kdj_followup_profiles');
      END IF;
    END IF;

    SELECT count(*)::integer INTO v_queued
    FROM public.kdj_lead_retention_storage_queue
    WHERE batch_item_id = v_item.id
      AND status IN ('PENDING','FAILED');

    v_source_hash := md5(
      CASE WHEN v_item.pendaftar_id IS NOT NULL
           THEN v_item.pendaftar_id::text
           ELSE v_item.profile_id::text
      END
    );

    INSERT INTO public.kdj_lead_retention_deletion_log (
      batch_id, batch_item_id, source_entity_type, source_ref_hash,
      retained_as_suppression, deleted_tables, storage_objects_queued,
      actor_admin_id, reason
    )
    VALUES (
      p_batch_id, v_item.id, v_item.entity_type, v_source_hash,
      v_opt_out IS NOT NULL, v_tables, v_queued, p_actor_admin_id, btrim(p_reason)
    );

    UPDATE public.kdj_lead_retention_batch_items
    SET status = 'DELETED',
        block_reason = NULL,
        pendaftar_id = NULL,
        profile_id = NULL,
        last_activity_at = 'epoch'::timestamptz,
        updated_at = now()
    WHERE id = v_item.id;

    INSERT INTO public.kdj_lead_retention_events (
      batch_id, batch_item_id, actor_admin_id, action, reason, details
    )
    VALUES (
      p_batch_id, v_item.id, p_actor_admin_id, 'EXECUTED', btrim(p_reason),
      jsonb_build_object('suppression_preserved', v_opt_out IS NOT NULL, 'storage_objects_queued', v_queued)
    );

    v_deleted := v_deleted + 1;
  END LOOP;

  UPDATE public.kdj_lead_retention_batches
  SET status = 'EXECUTED',
      executed_by_admin_id = p_actor_admin_id,
      executed_at = now(),
      execution_reason = btrim(p_reason),
      execution_summary = jsonb_build_object(
        'deleted', v_deleted,
        'blocked', v_blocked,
        'stale', v_stale,
        'suppression_profiles_retained', v_suppressed,
        'storage_cleanup_pending', (
          SELECT count(*) FROM public.kdj_lead_retention_storage_queue q
          WHERE q.batch_id = p_batch_id AND q.status IN ('PENDING','FAILED')
        )
      ),
      updated_at = now()
  WHERE id = p_batch_id;

  RETURN jsonb_build_object(
    'batch_id', p_batch_id,
    'status', 'EXECUTED',
    'deleted', v_deleted,
    'blocked', v_blocked,
    'stale', v_stale,
    'suppression_profiles_retained', v_suppressed,
    'storage_cleanup_pending', (
      SELECT count(*) FROM public.kdj_lead_retention_storage_queue q
      WHERE q.batch_id = p_batch_id AND q.status IN ('PENDING','FAILED')
    )
  );
END;
$function$
;

REVOKE ALL ON FUNCTION public.kdj_admin_execute_lead_retention_batch_legacy_v1(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
