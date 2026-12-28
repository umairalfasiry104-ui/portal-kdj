-- D-05d: gated WhatsApp Web Follow-Up dispatcher, WIB quota reservations,
-- holiday calendar, lane exclusivity, manual send/reconciliation.
-- Additive migration only. Cloud API gate/table and Cloud worker remain separate and BLOCKED by default.
BEGIN;

CREATE TABLE IF NOT EXISTS public.kdj_holiday_calendar (
    holiday_date date PRIMARY KEY,
    label text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(label)) BETWEEN 1 AND 160),
    is_active boolean NOT NULL DEFAULT true,
    created_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    updated_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE public.kdj_holiday_calendar ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_holiday_calendar FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.kdj_holiday_calendar TO service_role;
COMMENT ON TABLE public.kdj_holiday_calendar IS
    'Manual WIB holiday calendar for Follow-Up and scheduling windows. Intentionally seeded empty.';

CREATE TABLE IF NOT EXISTS public.kdj_followup_wweb_gate (
    id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    delivery_enabled boolean NOT NULL DEFAULT false,
    daily_fu_limit integer NOT NULL DEFAULT 15
        CHECK (daily_fu_limit BETWEEN 1 AND 30),
    daily_total_outbound_limit integer NOT NULL DEFAULT 60
        CHECK (daily_total_outbound_limit BETWEEN 1 AND 60),
    min_delay_seconds integer NOT NULL DEFAULT 15
        CHECK (min_delay_seconds BETWEEN 15 AND 60),
    max_delay_seconds integer NOT NULL DEFAULT 60
        CHECK (max_delay_seconds BETWEEN min_delay_seconds AND 60),
    consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
    circuit_breaker_threshold integer NOT NULL DEFAULT 3 CHECK (circuit_breaker_threshold = 3),
    circuit_breaker_tripped_at timestamptz,
    circuit_breaker_reason text,
    updated_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
INSERT INTO public.kdj_followup_wweb_gate(id,delivery_enabled,daily_fu_limit,daily_total_outbound_limit)
VALUES(1,false,15,60)
ON CONFLICT(id) DO NOTHING;
ALTER TABLE public.kdj_followup_wweb_gate ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_followup_wweb_gate FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.kdj_followup_wweb_gate TO service_role;
COMMENT ON TABLE public.kdj_followup_wweb_gate IS
    'Independent WhatsApp Web FU gate. Default OFF; Cloud API release gate is separate and unchanged.';

CREATE TABLE IF NOT EXISTS public.kdj_outbound_daily_counters (
    business_date date PRIMARY KEY,
    fu_campaign_sent integer NOT NULL DEFAULT 0 CHECK (fu_campaign_sent >= 0),
    scheduled_outbound_sent integer NOT NULL DEFAULT 0 CHECK (scheduled_outbound_sent >= 0),
    fu_campaign_reserved integer NOT NULL DEFAULT 0 CHECK (fu_campaign_reserved >= 0),
    scheduled_outbound_reserved integer NOT NULL DEFAULT 0 CHECK (scheduled_outbound_reserved >= 0),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE public.kdj_outbound_daily_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_outbound_daily_counters FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.kdj_outbound_daily_counters TO service_role;

CREATE TABLE IF NOT EXISTS public.kdj_outbound_daily_reservations (
    reservation_id uuid PRIMARY KEY,
    business_date date NOT NULL,
    outbound_kind text NOT NULL
        CHECK (outbound_kind IN ('FU_CAMPAIGN','CONSENT_PROMPT','BOOKING','STATUS','DOCUMENT','REFUND','OTHER')),
    reference_id text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(reference_id)) BETWEEN 1 AND 200),
    state text NOT NULL DEFAULT 'RESERVED' CHECK (state IN ('RESERVED','SENT','UNKNOWN','RELEASED','EXPIRED')),
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    UNIQUE(outbound_kind,reference_id)
);
CREATE INDEX IF NOT EXISTS idx_kdj_outbound_reservations_expiry
    ON public.kdj_outbound_daily_reservations(state,expires_at);
ALTER TABLE public.kdj_outbound_daily_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_outbound_daily_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.kdj_outbound_daily_reservations TO service_role;

CREATE TABLE IF NOT EXISTS public.kdj_followup_wweb_events (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    event_type text NOT NULL CHECK (event_type IN (
        'GATE_UPDATED','CIRCUIT_BREAKER_TRIPPED','CIRCUIT_BREAKER_RESET',
        'HOLIDAY_UPSERTED','HOLIDAY_DELETED','MANUAL_SEND_RESERVED',
        'RECONCILED_MARK_SENT','RECONCILED_MARK_FAILED_RETRYABLE','RECONCILED_CANCEL_SEQUENCE'
    )),
    actor_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    job_id uuid REFERENCES public.kdj_followup_jobs(id) ON DELETE RESTRICT,
    holiday_date date,
    reason text,
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX IF NOT EXISTS idx_kdj_followup_wweb_events_created
    ON public.kdj_followup_wweb_events(created_at DESC);
ALTER TABLE public.kdj_followup_wweb_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_followup_wweb_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.kdj_followup_wweb_events TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_prevent_followup_wweb_event_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='FOLLOWUP_WWEB_EVENT_APPEND_ONLY';
END;
$function$;
CREATE TRIGGER trg_kdj_followup_wweb_events_append_only
BEFORE UPDATE OR DELETE ON public.kdj_followup_wweb_events
FOR EACH ROW EXECUTE FUNCTION public.kdj_prevent_followup_wweb_event_mutation();
REVOKE ALL ON FUNCTION public.kdj_prevent_followup_wweb_event_mutation() FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.kdj_followup_jobs
    ADD COLUMN IF NOT EXISTS dispatch_lane text
        CHECK (dispatch_lane IS NULL OR dispatch_lane IN ('CLOUD','WWEB','MANUAL')),
    ADD COLUMN IF NOT EXISTS send_started_at timestamptz,
    ADD COLUMN IF NOT EXISTS last_error_code text,
    ADD COLUMN IF NOT EXISTS last_error_message text,
    ADD COLUMN IF NOT EXISTS reconciled_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS reconciled_at timestamptz,
    ADD COLUMN IF NOT EXISTS reconcile_note text;
CREATE INDEX IF NOT EXISTS idx_kdj_followup_jobs_lane_status_due
    ON public.kdj_followup_jobs(dispatch_lane,status,due_at);

CREATE OR REPLACE FUNCTION public.kdj_next_business_window_wib(p_candidate timestamptz)
RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v_local timestamp;
    v_date date;
    v_time time;
    v_guard integer := 0;
BEGIN
    IF p_candidate IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='BUSINESS_WINDOW_CANDIDATE_REQUIRED';
    END IF;
    v_local := p_candidate AT TIME ZONE 'Asia/Jakarta';
    v_date := v_local::date;
    v_time := v_local::time;
    IF v_time < time '09:00' THEN
        v_local := v_date::timestamp + time '09:00';
    ELSIF v_time >= time '17:00' THEN
        v_local := (v_date + 1)::timestamp + time '09:00';
    END IF;

    LOOP
        v_date := v_local::date;
        v_guard := v_guard + 1;
        IF v_guard > 370 THEN
            RAISE EXCEPTION 'NO_BUSINESS_WINDOW_WITHIN_370_DAYS';
        END IF;
        IF EXTRACT(ISODOW FROM v_date) BETWEEN 1 AND 5
           AND NOT EXISTS (
               SELECT 1 FROM public.kdj_holiday_calendar h
               WHERE h.holiday_date=v_date AND h.is_active IS TRUE
           ) THEN
            RETURN v_local AT TIME ZONE 'Asia/Jakarta';
        END IF;
        v_local := (v_date + 1)::timestamp + time '09:00';
    END LOOP;
END;
$function$;

-- A durable shared reservation API. Reservations count against both daily caps before
-- network I/O; SENT and UNKNOWN consume quota, proven pre-send failures release it.
CREATE OR REPLACE FUNCTION public.kdj_reserve_scheduled_outbound(
    p_reservation_id uuid,
    p_outbound_kind text,
    p_reference_id text,
    p_is_fu_campaign boolean DEFAULT false,
    p_fu_daily_limit integer DEFAULT NULL,
    p_total_daily_limit integer DEFAULT 60,
    p_lease_seconds integer DEFAULT 180
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
    v_date date := (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date;
    v_counter public.kdj_outbound_daily_counters%ROWTYPE;
    v_existing public.kdj_outbound_daily_reservations%ROWTYPE;
    v_fu_limit integer;
    v_total_limit integer;
BEGIN
    IF p_reservation_id IS NULL
       OR p_outbound_kind NOT IN ('FU_CAMPAIGN','CONSENT_PROMPT','BOOKING','STATUS','DOCUMENT','REFUND','OTHER')
       OR p_reference_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reference_id)) NOT BETWEEN 1 AND 200
       OR p_is_fu_campaign IS DISTINCT FROM (p_outbound_kind='FU_CAMPAIGN')
       OR p_total_daily_limit IS NULL OR p_total_daily_limit NOT BETWEEN 1 AND 60
       OR (p_is_fu_campaign AND (p_fu_daily_limit IS NULL OR p_fu_daily_limit NOT BETWEEN 1 AND 30))
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 3600
    THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='INVALID_OUTBOUND_DAILY_RESERVATION';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('kdj-outbound:'||v_date::text,0));
    INSERT INTO public.kdj_outbound_daily_counters(business_date)
    VALUES(v_date) ON CONFLICT(business_date) DO NOTHING;
    SELECT * INTO v_counter FROM public.kdj_outbound_daily_counters
    WHERE business_date=v_date FOR UPDATE;

    -- Expire stale reservations durably before checking the cap.
    WITH expired AS (
        UPDATE public.kdj_outbound_daily_reservations
        SET state='EXPIRED',updated_at=pg_catalog.now()
        WHERE business_date=v_date AND state='RESERVED' AND expires_at<=pg_catalog.now()
        RETURNING outbound_kind
    )
    UPDATE public.kdj_outbound_daily_counters c
    SET scheduled_outbound_reserved=GREATEST(0,c.scheduled_outbound_reserved-(SELECT count(*)::integer FROM expired)),
        fu_campaign_reserved=GREATEST(0,c.fu_campaign_reserved-(SELECT count(*)::integer FROM expired e WHERE e.outbound_kind='FU_CAMPAIGN')),
        updated_at=pg_catalog.now()
    WHERE c.business_date=v_date;
    SELECT * INTO v_counter FROM public.kdj_outbound_daily_counters
    WHERE business_date=v_date FOR UPDATE;

    SELECT * INTO v_existing FROM public.kdj_outbound_daily_reservations
    WHERE reservation_id=p_reservation_id FOR UPDATE;
    IF FOUND AND v_existing.state IN ('SENT','UNKNOWN') THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'reserved',false,'already_final',true,'state',v_existing.state);
    ELSIF FOUND AND v_existing.state='RESERVED' AND v_existing.expires_at>pg_catalog.now() THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'reserved',true,'idempotent',true,'business_date',v_existing.business_date);
    END IF;

    v_fu_limit := COALESCE(p_fu_daily_limit,30);
    v_total_limit := p_total_daily_limit;
    IF v_counter.scheduled_outbound_sent + v_counter.scheduled_outbound_reserved >= v_total_limit THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'reserved',false,'reason','TOTAL_DAILY_OUTBOUND_LIMIT');
    END IF;
    IF p_is_fu_campaign AND v_counter.fu_campaign_sent + v_counter.fu_campaign_reserved >= v_fu_limit THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'reserved',false,'reason','FU_DAILY_LIMIT');
    END IF;

    INSERT INTO public.kdj_outbound_daily_reservations(
        reservation_id,business_date,outbound_kind,reference_id,state,expires_at
    ) VALUES(
        p_reservation_id,v_date,p_outbound_kind,p_reference_id,'RESERVED',
        pg_catalog.now()+pg_catalog.make_interval(secs=>p_lease_seconds)
    )
    ON CONFLICT(reservation_id) DO UPDATE SET
        business_date=EXCLUDED.business_date,outbound_kind=EXCLUDED.outbound_kind,
        reference_id=EXCLUDED.reference_id,state='RESERVED',expires_at=EXCLUDED.expires_at,
        updated_at=pg_catalog.now();

    UPDATE public.kdj_outbound_daily_counters SET
        scheduled_outbound_reserved=scheduled_outbound_reserved+1,
        fu_campaign_reserved=fu_campaign_reserved+CASE WHEN p_is_fu_campaign THEN 1 ELSE 0 END,
        updated_at=pg_catalog.now()
    WHERE business_date=v_date;

    RETURN pg_catalog.jsonb_build_object('success',true,'reserved',true,'business_date',v_date);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_finalize_scheduled_outbound(
    p_reservation_id uuid,
    p_outcome text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
    v_row public.kdj_outbound_daily_reservations%ROWTYPE;
BEGIN
    IF p_reservation_id IS NULL OR p_outcome NOT IN ('SENT','UNKNOWN','RELEASE') THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='INVALID_OUTBOUND_RESERVATION_FINALIZATION';
    END IF;
    SELECT * INTO v_row FROM public.kdj_outbound_daily_reservations
    WHERE reservation_id=p_reservation_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('success',false,'reason','RESERVATION_NOT_FOUND');
    END IF;
    IF v_row.state IN ('SENT','UNKNOWN','RELEASED','EXPIRED') THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'already_final',true,'state',v_row.state);
    END IF;

    UPDATE public.kdj_outbound_daily_reservations
    SET state=CASE p_outcome WHEN 'SENT' THEN 'SENT' WHEN 'UNKNOWN' THEN 'UNKNOWN' ELSE 'RELEASED' END,
        updated_at=pg_catalog.now()
    WHERE reservation_id=p_reservation_id;

    UPDATE public.kdj_outbound_daily_counters c
    SET scheduled_outbound_reserved=GREATEST(0,c.scheduled_outbound_reserved-1),
        fu_campaign_reserved=GREATEST(0,c.fu_campaign_reserved-CASE WHEN v_row.outbound_kind='FU_CAMPAIGN' THEN 1 ELSE 0 END),
        scheduled_outbound_sent=scheduled_outbound_sent+CASE WHEN p_outcome IN ('SENT','UNKNOWN') THEN 1 ELSE 0 END,
        fu_campaign_sent=fu_campaign_sent+CASE WHEN p_outcome IN ('SENT','UNKNOWN') AND v_row.outbound_kind='FU_CAMPAIGN' THEN 1 ELSE 0 END,
        updated_at=pg_catalog.now()
    WHERE business_date=v_row.business_date;

    RETURN pg_catalog.jsonb_build_object('success',true,'state',p_outcome,'business_date',v_row.business_date);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_is_followup_wweb_eligible(p_phone_local text,p_sequence_id uuid,p_step smallint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.kdj_followup_profiles p
        JOIN public.kdj_lead_qualifications q ON q.phone_local=p.phone_local
        JOIN public.kdj_followup_conversation_state c ON c.phone_local=p.phone_local
        WHERE p.phone_local=p_phone_local
          AND p.sequence_id=p_sequence_id
          AND p.sequence_status='ACTIVE'
          AND p.consent_granted IS TRUE
          AND p.consent_text_version IN ('KDJ-WA-FU-2.0','KDJ-WA-FU-3.0')
          AND p.consented_at IS NOT NULL
          AND p.opted_out_at IS NULL
          AND p.admin_stopped_at IS NULL
          AND p.last_inbound_at IS NOT NULL
          AND p.last_inbound_at<=pg_catalog.now()-interval '30 minutes'
          AND q.qualification_status='CONFIRMED'
          AND q.confirmed_category='DINGIN'
          AND q.confirmed_operational_status='NORMAL'
          AND c.conversation_status='IDLE'
          AND c.session_snapshot->>'state'='ai_mode'
          AND c.last_inbound_at>=p.last_inbound_at
          AND c.last_activity_at<=pg_catalog.now()-interval '30 minutes'
          AND EXISTS (
              SELECT 1 FROM public.pendaftar d
              WHERE d.no_wa=ANY(private.kdj_supported_phone_aliases(p.phone_local))
                AND d.chat_handler='BOT'
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.pendaftar d
              WHERE d.no_wa=ANY(private.kdj_supported_phone_aliases(p.phone_local))
                AND (
                    d.chat_handler<>'BOT'
                    OR (COALESCE(pg_catalog.btrim(d.status_pendaftaran),'')<>'' AND pg_catalog.lower(pg_catalog.btrim(d.status_pendaftaran)) NOT IN ('draft','leads baru','lead baru'))
                    OR COALESCE(pg_catalog.btrim(d.nama_lengkap),'')<>''
                    OR COALESCE(pg_catalog.btrim(d.pilihan_kampus),'')<>''
                    OR COALESCE(pg_catalog.btrim(d.pilihan_jurusan),'')<>''
                    OR COALESCE(pg_catalog.btrim(d.no_paspor),'')<>''
                    OR COALESCE(pg_catalog.btrim(d.tempat_lahir),'')<>''
                    OR d.tanggal_lahir IS NOT NULL
                    OR COALESCE(pg_catalog.btrim(d.alamat_lengkap),'')<>''
                    OR COALESCE(pg_catalog.btrim(d.asal_sekolah),'')<>''
                    OR d.tahun_lulus IS NOT NULL
                    OR EXISTS (SELECT 1 FROM public.dokumen_pendaftar x WHERE x.pendaftar_id=d.id)
                )
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.jadwal_konsultasi b
              WHERE b.no_wa IN (p.phone_local,'62'||pg_catalog.substr(p.phone_local,2))
                AND b.status='Terjadwal' AND b.jadwal_pilihan>=pg_catalog.now()
          )
    );
$function$;

CREATE OR REPLACE FUNCTION public.kdj_followup_wweb_claim_next(
    p_worker_id text,
    p_lease_seconds integer DEFAULT 180
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
    v_gate public.kdj_followup_wweb_gate%ROWTYPE;
    v_controls public.kdj_system_controls%ROWTYPE;
    v_job public.kdj_followup_jobs%ROWTYPE;
    v_local timestamp := pg_catalog.now() AT TIME ZONE 'Asia/Jakarta';
    v_reserved jsonb;
    v_claim_token uuid := pg_catalog.gen_random_uuid();
    v_expired_claim_token uuid;
BEGIN
    IF p_worker_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_worker_id)) NOT BETWEEN 1 AND 120
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 600 THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='INVALID_WWEB_CLAIM_ARGUMENT';
    END IF;
    SELECT * INTO v_gate FROM public.kdj_followup_wweb_gate WHERE id=1 FOR UPDATE;
    IF NOT FOUND OR v_gate.delivery_enabled IS NOT TRUE OR v_gate.circuit_breaker_tripped_at IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'claimed',false,'reason','WWEB_GATE_OFF_OR_CIRCUIT_BREAKER');
    END IF;
    SELECT * INTO v_controls FROM public.kdj_system_controls WHERE id=1;
    IF NOT FOUND OR v_controls.global_safe_mode IS TRUE OR v_controls.safe_mode_outbound IS TRUE
       OR EXISTS (
          SELECT 1 FROM pg_catalog.unnest(COALESCE(v_controls.paused_modules,ARRAY[]::text[])) u(module_name)
          WHERE pg_catalog.lower(pg_catalog.btrim(u.module_name)) IN ('whatsapp_outbound','outbound','followup','followups','fu','bot','whatsapp')
       ) THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'claimed',false,'reason','OUTBOUND_SAFE_MODE_OR_MODULE_PAUSED');
    END IF;
    IF EXTRACT(ISODOW FROM v_local) NOT BETWEEN 1 AND 5
       OR v_local::time < time '09:00' OR v_local::time >= time '17:00'
       OR EXISTS (SELECT 1 FROM public.kdj_holiday_calendar h WHERE h.holiday_date=v_local::date AND h.is_active IS TRUE) THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'claimed',false,'reason','OUTSIDE_BUSINESS_WINDOW');
    END IF;

    -- Recover only leases where no network call could have started.
    FOR v_expired_claim_token IN
        UPDATE public.kdj_followup_jobs
        SET status='SCHEDULED',dispatch_lane=NULL,claim_token=NULL,claimed_by=NULL,claimed_at=NULL,
            lease_expires_at=NULL,updated_at=pg_catalog.now(),
            last_error='WORKER_LEASE_EXPIRED_BEFORE_SEND; safely re-queued.'
        WHERE status='PROCESSING' AND dispatch_lane IN ('WWEB','MANUAL')
          AND lease_expires_at<=pg_catalog.now() AND send_started_at IS NULL
        RETURNING claim_token
    LOOP
        PERFORM public.kdj_finalize_scheduled_outbound(v_expired_claim_token,'RELEASE');
    END LOOP;
    WITH expired_unknown AS (
        UPDATE public.kdj_followup_jobs
        SET status='UNKNOWN',lease_expires_at=NULL,stop_reason='DELIVERY_UNKNOWN',
            last_error_code='LEASE_EXPIRED_AFTER_SEND_START',
            last_error_message='Lease expired after SEND_STARTED; manual reconciliation required.',
            updated_at=pg_catalog.now()
        WHERE status='PROCESSING' AND dispatch_lane IN ('WWEB','MANUAL')
          AND lease_expires_at<=pg_catalog.now() AND send_started_at IS NOT NULL
        RETURNING phone_local,sequence_id
    )
    UPDATE public.kdj_followup_profiles p
    SET sequence_status='STOPPED',stop_reason='DELIVERY_UNKNOWN',updated_at=pg_catalog.now()
    WHERE EXISTS (SELECT 1 FROM expired_unknown e WHERE e.phone_local=p.phone_local AND e.sequence_id=p.sequence_id);
    FOR v_expired_claim_token IN
        SELECT claim_token FROM public.kdj_followup_jobs
        WHERE status='UNKNOWN' AND dispatch_lane IN ('WWEB','MANUAL')
          AND send_started_at IS NOT NULL AND sent_at IS NULL
          AND reconciled_at IS NULL AND claim_token IS NOT NULL
    LOOP
        PERFORM public.kdj_finalize_scheduled_outbound(v_expired_claim_token,'UNKNOWN');
    END LOOP;

    SELECT * INTO v_job
    FROM public.kdj_followup_jobs j
    WHERE j.status='SCHEDULED'
      AND j.due_at<=pg_catalog.now()
      AND j.attempt_count<3
      AND (j.dispatch_lane IS NULL OR j.dispatch_lane='WWEB')
      AND (
          j.step=1 OR EXISTS (
              SELECT 1 FROM public.kdj_followup_jobs prev
              WHERE prev.sequence_id=j.sequence_id AND prev.step=j.step-1 AND prev.status='SENT'
          )
      )
      AND public.kdj_is_followup_wweb_eligible(j.phone_local,j.sequence_id,j.step)
    ORDER BY j.due_at,j.created_at
    LIMIT 1
    FOR UPDATE OF j SKIP LOCKED;
    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'claimed',false,'reason','NO_ELIGIBLE_DUE_JOB');
    END IF;

    v_reserved := public.kdj_reserve_scheduled_outbound(
        v_claim_token,'FU_CAMPAIGN',v_job.id::text||':'||v_claim_token::text,true,v_gate.daily_fu_limit,
        v_gate.daily_total_outbound_limit,p_lease_seconds
    );
    IF COALESCE((v_reserved->>'reserved')::boolean,false) IS NOT TRUE THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'claimed',false,'reason',COALESCE(v_reserved->>'reason','DAILY_QUOTA_REACHED'));
    END IF;

    UPDATE public.kdj_followup_jobs
    SET status='PROCESSING',dispatch_lane='WWEB',claim_token=v_claim_token,
        claimed_by=p_worker_id,claimed_at=pg_catalog.now(),
        lease_expires_at=pg_catalog.now()+pg_catalog.make_interval(secs=>p_lease_seconds),
        send_started_at=NULL,attempt_count=attempt_count+1,updated_at=pg_catalog.now()
    WHERE id=v_job.id RETURNING * INTO v_job;

    RETURN pg_catalog.jsonb_build_object(
        'success',true,'claimed',true,'job',
        pg_catalog.jsonb_build_object('job_id',v_job.id,'phone_local',v_job.phone_local,
            'sequence_id',v_job.sequence_id,'step',v_job.step,'due_at',v_job.due_at,
            'claim_token',v_job.claim_token,'dispatch_lane',v_job.dispatch_lane,
            'min_delay_seconds',v_gate.min_delay_seconds,'max_delay_seconds',v_gate.max_delay_seconds)
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_followup_wweb_mark_send_started(p_job_id uuid,p_claim_token uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
    v_job public.kdj_followup_jobs%ROWTYPE;
    v_gate public.kdj_followup_wweb_gate%ROWTYPE;
    v_controls public.kdj_system_controls%ROWTYPE;
    v_local timestamp := pg_catalog.now() AT TIME ZONE 'Asia/Jakarta';
BEGIN
    IF p_job_id IS NULL OR p_claim_token IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='INVALID_WWEB_SEND_START';
    END IF;
    SELECT * INTO v_job FROM public.kdj_followup_jobs WHERE id=p_job_id;
    IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('success',false,'reason','JOB_NOT_FOUND'); END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_job.phone_local,0));
    SELECT * INTO v_job FROM public.kdj_followup_jobs WHERE id=p_job_id FOR UPDATE;
    IF NOT FOUND OR v_job.status<>'PROCESSING' OR v_job.claim_token IS DISTINCT FROM p_claim_token
       OR (v_job.dispatch_lane IS DISTINCT FROM 'WWEB' AND v_job.dispatch_lane IS DISTINCT FROM 'MANUAL')
       OR v_job.send_started_at IS NOT NULL OR v_job.lease_expires_at<=pg_catalog.now()
       OR NOT EXISTS (SELECT 1 FROM public.kdj_outbound_daily_reservations r
           WHERE r.reservation_id=p_claim_token AND r.state='RESERVED' AND r.expires_at>pg_catalog.now()) THEN
        RETURN pg_catalog.jsonb_build_object('success',false,'reason','CLAIM_NOT_ACTIVE');
    END IF;
    SELECT * INTO v_gate FROM public.kdj_followup_wweb_gate WHERE id=1;
    IF NOT FOUND OR v_gate.delivery_enabled IS NOT TRUE OR v_gate.circuit_breaker_tripped_at IS NOT NULL
       OR EXTRACT(ISODOW FROM v_local) NOT BETWEEN 1 AND 5 OR v_local::time<time '09:00' OR v_local::time>=time '17:00'
       OR EXISTS(SELECT 1 FROM public.kdj_holiday_calendar h WHERE h.holiday_date=v_local::date AND h.is_active) THEN
        RETURN pg_catalog.jsonb_build_object('success',false,'reason','WWEB_GATE_OR_BUSINESS_WINDOW_CHANGED');
    END IF;
    SELECT * INTO v_controls FROM public.kdj_system_controls WHERE id=1;
    IF NOT FOUND OR v_controls.global_safe_mode IS TRUE OR v_controls.safe_mode_outbound IS TRUE
       OR EXISTS(SELECT 1 FROM pg_catalog.unnest(COALESCE(v_controls.paused_modules,ARRAY[]::text[])) u(module_name)
          WHERE pg_catalog.lower(pg_catalog.btrim(u.module_name)) IN ('whatsapp_outbound','outbound','followup','followups','fu','bot','whatsapp')) THEN
        RETURN pg_catalog.jsonb_build_object('success',false,'reason','OUTBOUND_SAFE_MODE_OR_MODULE_PAUSED');
    END IF;
    IF NOT public.kdj_is_followup_wweb_eligible(v_job.phone_local,v_job.sequence_id,v_job.step) THEN
        UPDATE public.kdj_followup_jobs SET status='CANCELLED',stop_reason='ELIGIBILITY_REVOKED_BEFORE_SEND',
            lease_expires_at=NULL,updated_at=pg_catalog.now() WHERE id=p_job_id;
        PERFORM public.kdj_finalize_scheduled_outbound(v_job.claim_token,'RELEASE');
        RETURN pg_catalog.jsonb_build_object('success',false,'reason','ELIGIBILITY_REVOKED_BEFORE_SEND');
    END IF;
    UPDATE public.kdj_followup_jobs SET send_started_at=pg_catalog.now(),updated_at=pg_catalog.now()
    WHERE id=p_job_id;
    RETURN pg_catalog.jsonb_build_object('success',true,'job_id',p_job_id,'send_started_at',pg_catalog.now());
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_followup_wweb_complete(
    p_job_id uuid,p_claim_token uuid,p_outcome text,
    p_provider_message_id text DEFAULT NULL,p_error_code text DEFAULT NULL,p_error_message text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
    v_job public.kdj_followup_jobs%ROWTYPE;
    v_gate public.kdj_followup_wweb_gate%ROWTYPE;
    v_failures integer;
    v_next_step smallint;
    v_next_at timestamptz;
BEGIN
    IF p_job_id IS NULL OR p_claim_token IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('SENT','FAILED','UNKNOWN')
       OR (p_outcome='SENT' AND (p_provider_message_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_provider_message_id)) NOT BETWEEN 1 AND 240))
       OR (p_outcome IN ('FAILED','UNKNOWN') AND p_error_code IS NULL) THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='INVALID_WWEB_COMPLETION';
    END IF;
    SELECT * INTO v_job FROM public.kdj_followup_jobs WHERE id=p_job_id;
    IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('success',false,'reason','JOB_NOT_FOUND'); END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_job.phone_local,0));
    UPDATE public.kdj_followup_jobs
    SET status=p_outcome,sent_at=CASE WHEN p_outcome='SENT' THEN pg_catalog.now() ELSE sent_at END,
        provider_message_id=CASE WHEN p_outcome='SENT' THEN p_provider_message_id ELSE provider_message_id END,
        last_error_code=CASE WHEN p_outcome='SENT' THEN NULL ELSE pg_catalog.left(p_error_code,120) END,
        last_error_message=CASE WHEN p_outcome='SENT' THEN NULL ELSE pg_catalog.left(p_error_message,1000) END,
        last_error=CASE WHEN p_outcome='SENT' THEN NULL ELSE pg_catalog.left(COALESCE(p_error_message,p_error_code),1000) END,
        dispatch_lane=CASE WHEN p_outcome='FAILED' THEN NULL ELSE dispatch_lane END,
        lease_expires_at=NULL,updated_at=pg_catalog.now()
    WHERE id=p_job_id AND status='PROCESSING' AND dispatch_lane IN ('WWEB','MANUAL')
      AND claim_token=p_claim_token
      AND ((p_outcome='FAILED' AND send_started_at IS NULL)
           OR (p_outcome IN ('SENT','UNKNOWN') AND send_started_at IS NOT NULL))
    RETURNING * INTO v_job;
    IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('success',false,'reason','CLAIM_OR_OUTCOME_STATE_MISMATCH'); END IF;

    IF p_outcome='SENT' THEN
        PERFORM public.kdj_finalize_scheduled_outbound(v_job.claim_token,'SENT');
        UPDATE public.kdj_followup_wweb_gate
        SET consecutive_failures=0,updated_at=pg_catalog.now() WHERE id=1;
        v_next_step:=CASE v_job.step WHEN 1 THEN 2 WHEN 2 THEN 3 ELSE NULL END;
        IF v_next_step IS NOT NULL THEN
            v_next_at:=public.kdj_next_business_window_wib(
                v_job.sent_at + CASE WHEN v_job.step=1 THEN interval '2 days' ELSE interval '4 days' END
            );
            UPDATE public.kdj_followup_jobs next_job
            SET due_at=v_next_at,status='SCHEDULED',dispatch_lane=NULL,updated_at=pg_catalog.now()
            WHERE next_job.sequence_id=v_job.sequence_id AND next_job.step=v_next_step
              AND next_job.status IN ('HELD_COMPLIANCE','SCHEDULED')
              AND EXISTS (SELECT 1 FROM public.kdj_followup_jobs prev
                  WHERE prev.sequence_id=v_job.sequence_id AND prev.step=v_job.step AND prev.status='SENT');
        ELSE
            UPDATE public.kdj_followup_profiles SET sequence_status='COMPLETED',stop_reason=NULL,updated_at=pg_catalog.now()
            WHERE phone_local=v_job.phone_local AND sequence_id=v_job.sequence_id AND sequence_status='ACTIVE';
        END IF;
        BEGIN
            INSERT INTO public.kdj_conversation_messages(
                pendaftar_id,phone_local,direction,actor_type,message_type,body,delivery_status,
                provider_message_id,created_at
            )
            SELECT d.id,v_job.phone_local,'OUTBOUND','BOT','TEXT',
                CASE v_job.step WHEN 1 THEN 'Follow-up H+1' WHEN 2 THEN 'Follow-up H+3' ELSE 'Follow-up H+7' END,
                'SENT',p_provider_message_id,pg_catalog.now()
            FROM public.pendaftar d
            WHERE d.no_wa=ANY(private.kdj_supported_phone_aliases(v_job.phone_local))
            ORDER BY d.created_at DESC LIMIT 1
            ON CONFLICT(provider_message_id) DO NOTHING;
        EXCEPTION WHEN undefined_table OR undefined_column THEN
            NULL;
        END;
    ELSE
        PERFORM public.kdj_finalize_scheduled_outbound(v_job.claim_token,CASE WHEN p_outcome='UNKNOWN' THEN 'UNKNOWN' ELSE 'RELEASE' END);
        UPDATE public.kdj_followup_wweb_gate
        SET consecutive_failures=consecutive_failures+1,updated_at=pg_catalog.now()
        WHERE id=1 RETURNING consecutive_failures INTO v_failures;
        IF p_outcome='UNKNOWN' THEN
            UPDATE public.kdj_followup_profiles SET sequence_status='STOPPED',stop_reason='DELIVERY_UNKNOWN',updated_at=pg_catalog.now()
            WHERE phone_local=v_job.phone_local AND sequence_id=v_job.sequence_id;
            UPDATE public.kdj_followup_jobs SET status='CANCELLED',stop_reason='DELIVERY_UNKNOWN',updated_at=pg_catalog.now()
            WHERE sequence_id=v_job.sequence_id AND id<>v_job.id AND status IN ('HELD_COMPLIANCE','SCHEDULED','PROCESSING');
        END IF;
        IF v_failures>=3 THEN
            UPDATE public.kdj_followup_wweb_gate
            SET delivery_enabled=false,circuit_breaker_tripped_at=COALESCE(circuit_breaker_tripped_at,pg_catalog.now()),
                circuit_breaker_reason='THREE_CONSECUTIVE_WWEB_FAILURES',updated_at=pg_catalog.now()
            WHERE id=1;
            INSERT INTO public.kdj_followup_wweb_events(event_type,job_id,reason,details)
            VALUES('CIRCUIT_BREAKER_TRIPPED',v_job.id,'Three consecutive WhatsApp Web send failures.',
                pg_catalog.jsonb_build_object('consecutive_failures',v_failures,'outcome',p_outcome));
        END IF;
        IF p_outcome='FAILED' AND v_job.attempt_count>=3 THEN
            UPDATE public.kdj_followup_jobs SET status='FAILED',stop_reason='DELIVERY_FAILED',updated_at=pg_catalog.now()
            WHERE id=v_job.id;
            UPDATE public.kdj_followup_profiles SET sequence_status='STOPPED',stop_reason='DELIVERY_FAILED',updated_at=pg_catalog.now()
            WHERE phone_local=v_job.phone_local AND sequence_id=v_job.sequence_id;
        END IF;
    END IF;
    RETURN pg_catalog.jsonb_build_object('success',true,'job_id',v_job.id,'status',p_outcome,'sent_at',v_job.sent_at);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_update_followup_wweb_gate(
    p_actor_admin_id uuid,p_delivery_enabled boolean,p_daily_fu_limit integer,
    p_reset_circuit_breaker boolean,p_reason text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_admin public.admins%ROWTYPE; v_gate public.kdj_followup_wweb_gate%ROWTYPE;
BEGIN
    SELECT * INTO v_admin FROM public.admins WHERE id=p_actor_admin_id AND is_active IS TRUE AND disabled_at IS NULL;
    IF NOT FOUND OR v_admin.role<>'Super Admin' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='SUPER_ADMIN_REQUIRED'; END IF;
    IF p_delivery_enabled IS NULL OR p_daily_fu_limit IS NULL OR p_daily_fu_limit NOT BETWEEN 1 AND 30
       OR p_reset_circuit_breaker IS NULL OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason))<3
       OR (p_reset_circuit_breaker IS FALSE AND EXISTS(SELECT 1 FROM public.kdj_followup_wweb_gate WHERE id=1 AND circuit_breaker_tripped_at IS NOT NULL AND p_delivery_enabled IS TRUE)) THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='INVALID_WWEB_GATE_UPDATE_OR_BREAKER_RESET_REQUIRED';
    END IF;
    SELECT * INTO v_gate FROM public.kdj_followup_wweb_gate WHERE id=1 FOR UPDATE;
    UPDATE public.kdj_followup_wweb_gate SET
        delivery_enabled=CASE WHEN p_reset_circuit_breaker THEN p_delivery_enabled ELSE p_delivery_enabled AND circuit_breaker_tripped_at IS NULL END,
        daily_fu_limit=p_daily_fu_limit,
        consecutive_failures=CASE WHEN p_reset_circuit_breaker THEN 0 ELSE consecutive_failures END,
        circuit_breaker_tripped_at=CASE WHEN p_reset_circuit_breaker THEN NULL ELSE circuit_breaker_tripped_at END,
        circuit_breaker_reason=CASE WHEN p_reset_circuit_breaker THEN NULL ELSE circuit_breaker_reason END,
        updated_by_admin_id=p_actor_admin_id,updated_at=pg_catalog.now()
    WHERE id=1 RETURNING * INTO v_gate;
    INSERT INTO public.kdj_followup_wweb_events(event_type,actor_admin_id,reason,details)
    VALUES(CASE WHEN p_reset_circuit_breaker THEN 'CIRCUIT_BREAKER_RESET' ELSE 'GATE_UPDATED' END,
        p_actor_admin_id,p_reason,pg_catalog.jsonb_build_object('delivery_enabled',v_gate.delivery_enabled,'daily_fu_limit',v_gate.daily_fu_limit));
    RETURN pg_catalog.jsonb_build_object('success',true,'gate',pg_catalog.to_jsonb(v_gate));
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_upsert_holiday_calendar(
    p_actor_admin_id uuid,p_action text,p_holiday_date date,p_label text DEFAULT NULL,p_is_active boolean DEFAULT true
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_admin public.admins%ROWTYPE;
BEGIN
    SELECT * INTO v_admin FROM public.admins WHERE id=p_actor_admin_id AND is_active IS TRUE AND disabled_at IS NULL;
    IF NOT FOUND OR v_admin.role<>'Super Admin' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='SUPER_ADMIN_REQUIRED'; END IF;
    IF p_action NOT IN ('UPSERT','DELETE') OR p_holiday_date IS NULL
       OR (p_action='UPSERT' AND (p_label IS NULL OR pg_catalog.length(pg_catalog.btrim(p_label)) NOT BETWEEN 1 AND 160))
       OR p_is_active IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='INVALID_HOLIDAY_CALENDAR_ACTION';
    END IF;
    IF p_action='DELETE' THEN
        DELETE FROM public.kdj_holiday_calendar WHERE holiday_date=p_holiday_date;
        INSERT INTO public.kdj_followup_wweb_events(event_type,actor_admin_id,holiday_date,reason)
        VALUES('HOLIDAY_DELETED',p_actor_admin_id,p_holiday_date,'Holiday removed by Super Admin.');
        RETURN pg_catalog.jsonb_build_object('success',true,'deleted',true,'holiday_date',p_holiday_date);
    END IF;
    INSERT INTO public.kdj_holiday_calendar(holiday_date,label,is_active,created_by_admin_id,updated_by_admin_id)
    VALUES(p_holiday_date,pg_catalog.btrim(p_label),p_is_active,p_actor_admin_id,p_actor_admin_id)
    ON CONFLICT(holiday_date) DO UPDATE SET label=EXCLUDED.label,is_active=EXCLUDED.is_active,
        updated_by_admin_id=EXCLUDED.updated_by_admin_id,updated_at=pg_catalog.now();
    INSERT INTO public.kdj_followup_wweb_events(event_type,actor_admin_id,holiday_date,reason,details)
    VALUES('HOLIDAY_UPSERTED',p_actor_admin_id,p_holiday_date,'Holiday calendar upserted.',
        pg_catalog.jsonb_build_object('label',p_label,'is_active',p_is_active));
    RETURN pg_catalog.jsonb_build_object('success',true,'holiday_date',p_holiday_date,'label',p_label,'is_active',p_is_active);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_followup_manual_send(p_job_id uuid,p_actor_admin_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_admin public.admins%ROWTYPE; v_job public.kdj_followup_jobs%ROWTYPE;
    v_gate public.kdj_followup_wweb_gate%ROWTYPE; v_reserved jsonb;
    v_claim_token uuid := pg_catalog.gen_random_uuid();
BEGIN
    SELECT * INTO v_admin FROM public.admins WHERE id=p_actor_admin_id AND is_active IS TRUE AND disabled_at IS NULL;
    IF NOT FOUND OR v_admin.role<>'Super Admin' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='SUPER_ADMIN_REQUIRED'; END IF;
    SELECT * INTO v_gate FROM public.kdj_followup_wweb_gate WHERE id=1;
    IF NOT FOUND OR v_gate.delivery_enabled IS NOT TRUE OR v_gate.circuit_breaker_tripped_at IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object('success',false,'reason','WWEB_GATE_OFF_OR_CIRCUIT_BREAKER');
    END IF;
    SELECT * INTO v_job FROM public.kdj_followup_jobs WHERE id=p_job_id;
    IF NOT FOUND OR v_job.status NOT IN ('SCHEDULED','FAILED') OR v_job.send_started_at IS NOT NULL
       OR v_job.dispatch_lane IS NOT NULL OR NOT public.kdj_is_followup_wweb_eligible(v_job.phone_local,v_job.sequence_id,v_job.step) THEN
        RETURN pg_catalog.jsonb_build_object('success',false,'reason','JOB_NOT_MANUALLY_ELIGIBLE');
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_job.phone_local,0));
    SELECT * INTO v_job FROM public.kdj_followup_jobs WHERE id=p_job_id FOR UPDATE;
    IF v_job.status NOT IN ('SCHEDULED','FAILED') OR v_job.dispatch_lane IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object('success',false,'reason','JOB_ALREADY_CLAIMED');
    END IF;
    v_reserved:=public.kdj_reserve_scheduled_outbound(v_claim_token,'FU_CAMPAIGN',v_job.id::text||':'||v_claim_token::text,true,
        v_gate.daily_fu_limit,v_gate.daily_total_outbound_limit,180);
    IF COALESCE((v_reserved->>'reserved')::boolean,false) IS NOT TRUE THEN
        RETURN pg_catalog.jsonb_build_object('success',false,'reason',COALESCE(v_reserved->>'reason','DAILY_QUOTA_REACHED'));
    END IF;
    UPDATE public.kdj_followup_jobs SET status='PROCESSING',dispatch_lane='MANUAL',
        claim_token=v_claim_token,claimed_by='admin:'||p_actor_admin_id::text,
        claimed_at=pg_catalog.now(),lease_expires_at=pg_catalog.now()+interval '3 minutes',
        send_started_at=NULL,attempt_count=attempt_count+1,updated_at=pg_catalog.now()
    WHERE id=p_job_id RETURNING * INTO v_job;
    INSERT INTO public.kdj_followup_wweb_events(event_type,actor_admin_id,job_id,reason)
    VALUES('MANUAL_SEND_RESERVED',p_actor_admin_id,p_job_id,'Manual WWeb send authorized by Super Admin.');
    RETURN pg_catalog.jsonb_build_object('success',true,'job',pg_catalog.jsonb_build_object(
        'job_id',v_job.id,'phone_local',v_job.phone_local,'sequence_id',v_job.sequence_id,
        'step',v_job.step,'claim_token',v_job.claim_token,'dispatch_lane','MANUAL',
        'min_delay_seconds',v_gate.min_delay_seconds,'max_delay_seconds',v_gate.max_delay_seconds));
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_reconcile_followup_job(
    p_job_id uuid,p_actor_admin_id uuid,p_action text,p_reason text,p_provider_message_id text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_admin public.admins%ROWTYPE; v_job public.kdj_followup_jobs%ROWTYPE;
    v_next_step smallint; v_next_at timestamptz;
BEGIN
    SELECT * INTO v_admin FROM public.admins WHERE id=p_actor_admin_id AND is_active IS TRUE AND disabled_at IS NULL;
    IF NOT FOUND OR v_admin.role<>'Super Admin' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='SUPER_ADMIN_REQUIRED'; END IF;
    IF p_action NOT IN ('MARK_SENT','MARK_FAILED_RETRYABLE','CANCEL_SEQUENCE')
       OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason))<3
       OR (p_action='MARK_SENT' AND (p_provider_message_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_provider_message_id)) NOT BETWEEN 1 AND 240)) THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='INVALID_FOLLOWUP_RECONCILIATION';
    END IF;
    SELECT * INTO v_job FROM public.kdj_followup_jobs WHERE id=p_job_id FOR UPDATE;
    IF NOT FOUND OR v_job.status<>'UNKNOWN' THEN
        RETURN pg_catalog.jsonb_build_object('success',false,'reason','UNKNOWN_JOB_REQUIRED');
    END IF;
    IF p_action='MARK_SENT' THEN
        UPDATE public.kdj_followup_jobs SET status='SENT',sent_at=COALESCE(sent_at,pg_catalog.now()),
            provider_message_id=p_provider_message_id,lease_expires_at=NULL,
            reconciled_by_admin_id=p_actor_admin_id,reconciled_at=pg_catalog.now(),reconcile_note=p_reason,
            last_error_code=NULL,last_error_message=NULL,updated_at=pg_catalog.now()
        WHERE id=p_job_id RETURNING * INTO v_job;
        PERFORM public.kdj_finalize_scheduled_outbound(v_job.claim_token,'SENT');
        v_next_step:=CASE v_job.step WHEN 1 THEN 2 WHEN 2 THEN 3 ELSE NULL END;
        IF v_next_step IS NOT NULL THEN
            v_next_at:=public.kdj_next_business_window_wib(v_job.sent_at+CASE WHEN v_job.step=1 THEN interval '2 days' ELSE interval '4 days' END);
            UPDATE public.kdj_followup_jobs SET status='SCHEDULED',due_at=v_next_at,dispatch_lane=NULL,updated_at=pg_catalog.now()
            WHERE sequence_id=v_job.sequence_id AND step=v_next_step AND status IN ('CANCELLED','HELD_COMPLIANCE','SCHEDULED');
            UPDATE public.kdj_followup_profiles SET sequence_status='ACTIVE',stop_reason=NULL,updated_at=pg_catalog.now()
            WHERE phone_local=v_job.phone_local AND sequence_id=v_job.sequence_id;
        ELSE
            UPDATE public.kdj_followup_profiles SET sequence_status='COMPLETED',stop_reason=NULL,updated_at=pg_catalog.now()
            WHERE phone_local=v_job.phone_local AND sequence_id=v_job.sequence_id;
        END IF;
        INSERT INTO public.kdj_followup_wweb_events(event_type,actor_admin_id,job_id,reason,details)
        VALUES('RECONCILED_MARK_SENT',p_actor_admin_id,p_job_id,p_reason,pg_catalog.jsonb_build_object('provider_message_id',p_provider_message_id));
    ELSIF p_action='MARK_FAILED_RETRYABLE' THEN
        PERFORM public.kdj_finalize_scheduled_outbound(v_job.claim_token,'RELEASE');
        UPDATE public.kdj_followup_jobs SET status='SCHEDULED',due_at=public.kdj_next_business_window_wib(pg_catalog.now()),
            dispatch_lane=NULL,claim_token=NULL,claimed_by=NULL,claimed_at=NULL,lease_expires_at=NULL,
            send_started_at=NULL,reconciled_by_admin_id=p_actor_admin_id,reconciled_at=pg_catalog.now(),
            reconcile_note=p_reason,last_error_code='MANUAL_RETRY_APPROVED',last_error_message=p_reason,
            updated_at=pg_catalog.now()
        WHERE id=p_job_id;
        UPDATE public.kdj_followup_profiles SET sequence_status='ACTIVE',stop_reason=NULL,updated_at=pg_catalog.now()
        WHERE phone_local=v_job.phone_local AND sequence_id=v_job.sequence_id AND consent_granted IS TRUE AND opted_out_at IS NULL;
        UPDATE public.kdj_followup_jobs SET status='SCHEDULED',stop_reason=NULL,dispatch_lane=NULL,updated_at=pg_catalog.now()
        WHERE sequence_id=v_job.sequence_id AND step>v_job.step AND status='CANCELLED' AND stop_reason='DELIVERY_UNKNOWN';
        INSERT INTO public.kdj_followup_wweb_events(event_type,actor_admin_id,job_id,reason)
        VALUES('RECONCILED_MARK_FAILED_RETRYABLE',p_actor_admin_id,p_job_id,p_reason);
    ELSE
        UPDATE public.kdj_followup_jobs SET status='CANCELLED',stop_reason='ADMIN_CANCELLED_UNKNOWN',
            reconciled_by_admin_id=p_actor_admin_id,reconciled_at=pg_catalog.now(),reconcile_note=p_reason,updated_at=pg_catalog.now()
        WHERE sequence_id=v_job.sequence_id AND status IN ('UNKNOWN','SCHEDULED','HELD_COMPLIANCE','PROCESSING');
        UPDATE public.kdj_followup_profiles SET sequence_status='STOPPED',stop_reason='ADMIN_CANCELLED_UNKNOWN',updated_at=pg_catalog.now()
        WHERE phone_local=v_job.phone_local AND sequence_id=v_job.sequence_id;
        PERFORM public.kdj_finalize_scheduled_outbound(v_job.claim_token,'UNKNOWN');
        INSERT INTO public.kdj_followup_wweb_events(event_type,actor_admin_id,job_id,reason)
        VALUES('RECONCILED_CANCEL_SEQUENCE',p_actor_admin_id,p_job_id,p_reason);
    END IF;
    RETURN pg_catalog.jsonb_build_object('success',true,'action',p_action,'job_id',p_job_id,'sent_at',v_job.sent_at);
END;
$function$;

-- Guarded patch: Cloud and WWeb share the same job row lock. Cloud can claim only
-- NULL/CLOUD lane; WWeb claims only NULL/WWEB. The Cloud release gate remains unchanged.
DO $cloud_lane_guard$
DECLARE
    v_oid oid := 'public.kdj_claim_followup_cloud_jobs(text,integer,integer,integer)'::pg_catalog.regprocedure;
    v_before text;
    v_after text;
    v_owner oid;
    v_acl aclitem[];
    v_proconfig text[];
    v_security boolean;
    v_needle text := $needle$WHERE j.status = 'SCHEDULED'
          AND j.due_at <= pg_catalog.now()$needle$;
    v_replacement text := $replacement$WHERE j.status = 'SCHEDULED'
          AND (j.dispatch_lane IS NULL OR j.dispatch_lane = 'CLOUD')
          AND j.due_at <= pg_catalog.now()$replacement$;
    v_set_needle text := $needle$SET status = 'PROCESSING',
            claim_token = pg_catalog.gen_random_uuid(),$needle$;
    v_set_replacement text := $replacement$SET status = 'PROCESSING',
            dispatch_lane = 'CLOUD',
            claim_token = pg_catalog.gen_random_uuid(),$replacement$;
    v_expired_needle text := $needle$SET status = 'SCHEDULED',
        claim_token = NULL, claimed_by = NULL, claimed_at = NULL,$needle$;
    v_expired_replacement text := $replacement$SET status = 'SCHEDULED',
        dispatch_lane = NULL,
        claim_token = NULL, claimed_by = NULL, claimed_at = NULL,$replacement$;
BEGIN
    SELECT p.proowner,p.proacl,p.proconfig,p.prosecdef
    INTO v_owner,v_acl,v_proconfig,v_security
    FROM pg_catalog.pg_proc p WHERE p.oid=v_oid;
    IF NOT FOUND OR v_security IS DISTINCT FROM true OR NOT ('search_path=""'=ANY(COALESCE(v_proconfig,ARRAY[]::text[]))) THEN
        RAISE EXCEPTION 'D-05d Cloud claim guard: expected SECURITY DEFINER and empty search_path function.';
    END IF;
    v_before:=pg_catalog.pg_get_functiondef(v_oid);
    v_before := pg_catalog.replace(v_before, E'\r\n', E'\n');
    IF pg_catalog.length(v_before)-pg_catalog.length(pg_catalog.replace(v_before,v_needle,'')) <> pg_catalog.length(v_needle)
       OR pg_catalog.length(v_before)-pg_catalog.length(pg_catalog.replace(v_before,v_set_needle,'')) <> pg_catalog.length(v_set_needle)
       OR pg_catalog.length(v_before)-pg_catalog.length(pg_catalog.replace(v_before,v_expired_needle,'')) <> pg_catalog.length(v_expired_needle) THEN
        RAISE EXCEPTION 'D-05d Cloud claim guard: source anchors are not unique; inspect function before patching.';
    END IF;
    v_after:=pg_catalog.replace(v_before,v_needle,v_replacement);
    v_after:=pg_catalog.replace(v_after,v_set_needle,v_set_replacement);
    v_after:=pg_catalog.replace(v_after,v_expired_needle,v_expired_replacement);
    EXECUTE v_after;
    IF (SELECT p.proowner FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_owner
       OR (SELECT p.proacl FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_acl
       OR (SELECT p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_proconfig
       OR (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_security THEN
        RAISE EXCEPTION 'D-05d Cloud claim guard: owner/ACL/security metadata changed unexpectedly.';
    END IF;
END;
$cloud_lane_guard$;

-- Guarded consent compatibility patch for both existing Cloud RPCs.
-- Historical v2 evidence stays unchanged; v3 becomes the current standard.
DO $cloud_consent_compat_guard$
DECLARE
    v_oid oid;
    v_name text;
    v_before text;
    v_after text;
    v_owner oid;
    v_acl aclitem[];
    v_proconfig text[];
    v_security boolean;
    v_needle text := $needle$AND p.consent_text_version = 'KDJ-WA-FU-2.0'$needle$;
    v_replacement text := $replacement$AND p.consent_text_version IN ('KDJ-WA-FU-2.0','KDJ-WA-FU-3.0')$replacement$;
BEGIN
    FOREACH v_name IN ARRAY ARRAY[
        'public.kdj_claim_followup_cloud_jobs(text,integer,integer,integer)',
        'public.kdj_mark_followup_cloud_send_started(uuid,uuid,text,text,text)'
    ] LOOP
        v_oid := v_name::pg_catalog.regprocedure;
        SELECT p.proowner,p.proacl,p.proconfig,p.prosecdef
        INTO v_owner,v_acl,v_proconfig,v_security
        FROM pg_catalog.pg_proc p WHERE p.oid=v_oid;
        IF NOT FOUND OR v_security IS DISTINCT FROM true
           OR NOT ('search_path=""'=ANY(COALESCE(v_proconfig,ARRAY[]::text[]))) THEN
            RAISE EXCEPTION 'D-05d consent guard: % must remain SECURITY DEFINER with empty search_path.',v_name;
        END IF;
        v_before:=pg_catalog.pg_get_functiondef(v_oid);
    v_before := pg_catalog.replace(v_before, E'\r\n', E'\n');
        IF pg_catalog.length(v_before)-pg_catalog.length(pg_catalog.replace(v_before,v_needle,'')) <> pg_catalog.length(v_needle) THEN
            RAISE EXCEPTION 'D-05d consent guard: expected exactly one v2 eligibility predicate in %.',v_name;
        END IF;
        v_after:=pg_catalog.replace(v_before,v_needle,v_replacement);
        EXECUTE v_after;
        IF (SELECT p.proowner FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_owner
           OR (SELECT p.proacl FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_acl
           OR (SELECT p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_proconfig
           OR (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_security THEN
            RAISE EXCEPTION 'D-05d consent guard: owner/ACL/security metadata changed for %.',v_name;
        END IF;
    END LOOP;
END;
$cloud_consent_compat_guard$;

-- Atomically account consent prompts against the durable combined outbound cap.
DO $consent_prompt_quota_guard$
DECLARE
    v_oid oid := 'public.kdj_finish_followup_consent_prompt_v3(text,uuid,text,text,text)'::pg_catalog.regprocedure;
    v_before text;
    v_after text;
    v_owner oid;
    v_acl aclitem[];
    v_proconfig text[];
    v_security boolean;
    v_needle text := $needle$GET DIAGNOSTICS v_rows=ROW_COUNT;$needle$;
    v_replacement text := $replacement$GET DIAGNOSTICS v_rows=ROW_COUNT;
    IF v_rows=1 THEN
        PERFORM public.kdj_finalize_scheduled_outbound(
            p_claim_token,
            CASE p_outcome WHEN 'SENT' THEN 'SENT' WHEN 'UNKNOWN' THEN 'UNKNOWN' ELSE 'RELEASE' END
        );
    END IF;$replacement$;
BEGIN
    SELECT p.proowner,p.proacl,p.proconfig,p.prosecdef
    INTO v_owner,v_acl,v_proconfig,v_security
    FROM pg_catalog.pg_proc p WHERE p.oid=v_oid;
    IF NOT FOUND OR v_security IS DISTINCT FROM true
       OR NOT ('search_path=""'=ANY(COALESCE(v_proconfig,ARRAY[]::text[]))) THEN
        RAISE EXCEPTION 'D-05d consent quota guard: consent finish RPC security metadata is unexpected.';
    END IF;
    v_before:=pg_catalog.pg_get_functiondef(v_oid);
    v_before := pg_catalog.replace(v_before, E'\r\n', E'\n');
    IF pg_catalog.length(v_before)-pg_catalog.length(pg_catalog.replace(v_before,v_needle,'')) <> pg_catalog.length(v_needle) THEN
        RAISE EXCEPTION 'D-05d consent quota guard: expected one ROW_COUNT anchor.';
    END IF;
    v_after:=pg_catalog.replace(v_before,v_needle,v_replacement);
    EXECUTE v_after;
    IF (SELECT p.proowner FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_owner
       OR (SELECT p.proacl FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_acl
       OR (SELECT p.proconfig FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_proconfig
       OR (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM v_security THEN
        RAISE EXCEPTION 'D-05d consent quota guard: owner/ACL/security metadata changed.';
    END IF;
END;
$consent_prompt_quota_guard$;

REVOKE ALL ON FUNCTION public.kdj_next_business_window_wib(timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_reserve_scheduled_outbound(uuid,text,text,boolean,integer,integer,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_finalize_scheduled_outbound(uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_is_followup_wweb_eligible(text,uuid,smallint) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_followup_wweb_claim_next(text,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_followup_wweb_mark_send_started(uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_followup_wweb_complete(uuid,uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_update_followup_wweb_gate(uuid,boolean,integer,boolean,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_upsert_holiday_calendar(uuid,text,date,text,boolean) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_followup_manual_send(uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_reconcile_followup_job(uuid,uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_next_business_window_wib(timestamptz) TO postgres,service_role;
GRANT EXECUTE ON FUNCTION public.kdj_reserve_scheduled_outbound(uuid,text,text,boolean,integer,integer,integer) TO postgres,service_role;
GRANT EXECUTE ON FUNCTION public.kdj_finalize_scheduled_outbound(uuid,text) TO postgres,service_role;
GRANT EXECUTE ON FUNCTION public.kdj_is_followup_wweb_eligible(text,uuid,smallint) TO postgres,service_role;
GRANT EXECUTE ON FUNCTION public.kdj_followup_wweb_claim_next(text,integer) TO postgres,service_role;
GRANT EXECUTE ON FUNCTION public.kdj_followup_wweb_mark_send_started(uuid,uuid) TO postgres,service_role;
GRANT EXECUTE ON FUNCTION public.kdj_followup_wweb_complete(uuid,uuid,text,text,text,text) TO postgres,service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_update_followup_wweb_gate(uuid,boolean,integer,boolean,text) TO postgres,service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_upsert_holiday_calendar(uuid,text,date,text,boolean) TO postgres,service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_followup_manual_send(uuid,uuid) TO postgres,service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_reconcile_followup_job(uuid,uuid,text,text,text) TO postgres,service_role;

COMMIT;
