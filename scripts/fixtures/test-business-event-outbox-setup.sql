DO $roles$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='postgres') THEN CREATE ROLE postgres SUPERUSER; END IF;
END; $roles$;

CREATE TABLE public.admins(id uuid PRIMARY KEY,role text NOT NULL,is_active boolean NOT NULL DEFAULT true,disabled_at timestamptz);
INSERT INTO public.admins(id,role) VALUES
    ('90000000-0000-4000-8000-000000000001','Super Admin'),
    ('90000000-0000-4000-8000-000000000002','Admin Verifikator'),
    ('90000000-0000-4000-8000-000000000003','Admin Konsultan'),
    ('90000000-0000-4000-8000-000000000004','Admin Keuangan'),
    ('90000000-0000-4000-8000-000000000005','Admin Viewer');

CREATE TABLE public.pendaftar(id uuid PRIMARY KEY,no_wa text,created_at timestamptz DEFAULT now());
CREATE TABLE public.kdj_student_progress_document_events(
    id uuid PRIMARY KEY,pendaftar_id uuid REFERENCES public.pendaftar(id),event_type text
);
CREATE TABLE public.kdj_departure_payment_events(
    id uuid PRIMARY KEY,pendaftar_id uuid REFERENCES public.pendaftar(id),event_type text
);
CREATE TABLE public.kdj_system_controls(
    id smallint PRIMARY KEY,global_safe_mode boolean DEFAULT false,
    safe_mode_outbound boolean DEFAULT false,paused_modules text[] DEFAULT ARRAY[]::text[]
);
INSERT INTO public.kdj_system_controls(id) VALUES(1);

CREATE TABLE public.kdj_followup_wweb_gate(
    id smallint PRIMARY KEY,delivery_enabled boolean DEFAULT false,circuit_breaker_tripped_at timestamptz,
    circuit_breaker_reason text,circuit_breaker_threshold integer DEFAULT 3,
    consecutive_failures integer DEFAULT 0,updated_at timestamptz DEFAULT now()
);
INSERT INTO public.kdj_followup_wweb_gate(id,delivery_enabled) VALUES(1,false);

CREATE TABLE public.kdj_outbound_daily_counters(
    business_date date PRIMARY KEY,scheduled_outbound_reserved integer DEFAULT 0,scheduled_outbound_sent integer DEFAULT 0
);
CREATE TABLE public.kdj_outbound_daily_reservations(
    reservation_id uuid PRIMARY KEY,business_date date,outbound_kind text,reference_id text,
    state text,expires_at timestamptz,updated_at timestamptz DEFAULT now()
);

CREATE FUNCTION public.kdj_reserve_scheduled_outbound(
    p_reservation_id uuid,p_outbound_kind text,p_reference_id text,
    p_is_fu_campaign boolean DEFAULT false,p_fu_daily_limit integer DEFAULT NULL,
    p_total_daily_limit integer DEFAULT 60,p_lease_seconds integer DEFAULT 180
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $reserve$
DECLARE
    v_date date := (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date;
    v_count integer;
BEGIN
    INSERT INTO public.kdj_outbound_daily_counters(business_date) VALUES(v_date) ON CONFLICT DO NOTHING;
    SELECT scheduled_outbound_sent+scheduled_outbound_reserved INTO v_count
    FROM public.kdj_outbound_daily_counters WHERE business_date=v_date FOR UPDATE;
    IF v_count>=p_total_daily_limit THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'reserved',false,'reason','TOTAL_DAILY_OUTBOUND_LIMIT');
    END IF;
    INSERT INTO public.kdj_outbound_daily_reservations(
        reservation_id,business_date,outbound_kind,reference_id,state,expires_at
    ) VALUES(
        p_reservation_id,v_date,p_outbound_kind,p_reference_id,'RESERVED',
        pg_catalog.now()+pg_catalog.make_interval(secs=>p_lease_seconds)
    );
    UPDATE public.kdj_outbound_daily_counters
    SET scheduled_outbound_reserved=scheduled_outbound_reserved+1 WHERE business_date=v_date;
    RETURN pg_catalog.jsonb_build_object('success',true,'reserved',true,'business_date',v_date);
END; $reserve$;

CREATE FUNCTION public.kdj_finalize_scheduled_outbound(p_reservation_id uuid,p_outcome text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $finalize$
DECLARE
    v_row public.kdj_outbound_daily_reservations%ROWTYPE;
BEGIN
    SELECT * INTO v_row FROM public.kdj_outbound_daily_reservations
    WHERE reservation_id=p_reservation_id FOR UPDATE;
    IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('success',false); END IF;
    UPDATE public.kdj_outbound_daily_reservations
    SET state=CASE p_outcome WHEN 'SENT' THEN 'SENT' WHEN 'UNKNOWN' THEN 'UNKNOWN' ELSE 'RELEASED' END
    WHERE reservation_id=p_reservation_id;
    UPDATE public.kdj_outbound_daily_counters
    SET scheduled_outbound_reserved=GREATEST(0,scheduled_outbound_reserved-1),
        scheduled_outbound_sent=scheduled_outbound_sent+CASE WHEN p_outcome IN ('SENT','UNKNOWN') THEN 1 ELSE 0 END
    WHERE business_date=v_row.business_date;
    RETURN pg_catalog.jsonb_build_object('success',true);
END; $finalize$;

CREATE FUNCTION public.kdj_admin_publish_student_progress_document(uuid,uuid,boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $source$
BEGIN
    -- INSERT INTO public.kdj_student_progress_document_events
    -- STUDENT_PROGRESS_DOCUMENT_ADMIN_REQUIRED
    RETURN '{}'::jsonb;
END; $source$;
CREATE FUNCTION public.kdj_admin_unpublish_student_progress_document(uuid,uuid,text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $source$
BEGIN
    -- INSERT INTO public.kdj_student_progress_document_events
    -- STUDENT_PROGRESS_DOCUMENT_ADMIN_REQUIRED
    RETURN '{}'::jsonb;
END; $source$;
CREATE FUNCTION public.kdj_admin_create_refund_request(uuid,text,text,text,integer,text,text,text,uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $source$
BEGIN
    -- INSERT INTO public.kdj_departure_payment_events
    -- REFUND_ADMIN_ROLE_REQUIRED
    -- FOR UPDATE
    RETURN '{}'::jsonb;
END; $source$;
CREATE FUNCTION public.kdj_admin_decide_refund_request(uuid,text,text,uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $source$
BEGIN
    -- INSERT INTO public.kdj_departure_payment_events
    -- REFUND_ADMIN_ROLE_REQUIRED
    -- FOR UPDATE
    RETURN '{}'::jsonb;
END; $source$;
CREATE FUNCTION public.kdj_admin_complete_refund_transfer(uuid,uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $source$
BEGIN
    -- INSERT INTO public.kdj_departure_payment_events
    -- REFUND_ADMIN_ROLE_REQUIRED
    -- FOR UPDATE
    RETURN '{}'::jsonb;
END; $source$;
