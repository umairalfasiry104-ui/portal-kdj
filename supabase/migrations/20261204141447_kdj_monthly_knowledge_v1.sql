-- Monthly promo knowledge management. This migration is intentionally separate
-- from permanent Bot knowledge and existing applicant/payment tables.

CREATE TABLE public.kdj_monthly_knowledge (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title text NOT NULL,
    starts_on date NOT NULL,
    ends_on date NOT NULL,
    target_departure_month date,
    discount_amount_idr bigint,
    content text NOT NULL,
    status text NOT NULL DEFAULT 'DRAFT',
    published_at timestamptz,
    created_by_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
    updated_by_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT kdj_monthly_knowledge_title_length CHECK (length(btrim(title)) BETWEEN 1 AND 160),
    CONSTRAINT kdj_monthly_knowledge_content_length CHECK (length(btrim(content)) BETWEEN 1 AND 30000),
    CONSTRAINT kdj_monthly_knowledge_valid_period CHECK (ends_on >= starts_on),
    CONSTRAINT kdj_monthly_knowledge_departure_month_start CHECK (
        target_departure_month IS NULL OR EXTRACT(DAY FROM target_departure_month) = 1
    ),
    CONSTRAINT kdj_monthly_knowledge_discount_nonnegative CHECK (
        discount_amount_idr IS NULL OR discount_amount_idr >= 0
    ),
    CONSTRAINT kdj_monthly_knowledge_status CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED'))
);

CREATE INDEX kdj_monthly_knowledge_status_period_idx
    ON public.kdj_monthly_knowledge (status, starts_on, ends_on);

CREATE TABLE public.kdj_monthly_knowledge_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    knowledge_id uuid NOT NULL REFERENCES public.kdj_monthly_knowledge(id) ON DELETE RESTRICT,
    actor_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
    event_type text NOT NULL CHECK (event_type IN ('CREATE', 'UPDATE', 'PUBLISH', 'ARCHIVE')),
    previous_snapshot jsonb,
    new_snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX kdj_monthly_knowledge_events_history_idx
    ON public.kdj_monthly_knowledge_events (knowledge_id, created_at DESC);

ALTER TABLE public.kdj_monthly_knowledge ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_monthly_knowledge_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.kdj_monthly_knowledge FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.kdj_monthly_knowledge_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.kdj_monthly_knowledge TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.kdj_monthly_knowledge_events TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_save_monthly_knowledge(
    p_action text,
    p_knowledge_id uuid,
    p_payload jsonb,
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
    v_before public.kdj_monthly_knowledge%ROWTYPE;
    v_after public.kdj_monthly_knowledge%ROWTYPE;
    v_title text;
    v_starts_on date;
    v_ends_on date;
    v_target_departure_month date;
    v_discount_amount_idr bigint;
    v_content text;
    v_today_jakarta date := timezone('Asia/Jakarta', now())::date;
BEGIN
    IF p_action NOT IN ('CREATE', 'UPDATE', 'PUBLISH', 'ARCHIVE') THEN
        RAISE EXCEPTION 'Unsupported monthly knowledge action'
            USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.admins AS a
        WHERE a.id = p_actor_admin_id
          AND a.role = 'Super Admin'
          AND a.is_active = true
    ) THEN
        RAISE EXCEPTION 'Only an active Super Admin may manage monthly knowledge'
            USING ERRCODE = '42501';
    END IF;

    IF p_action IN ('CREATE', 'UPDATE') THEN
        v_title := NULLIF(btrim(p_payload ->> 'title'), '');
        v_content := NULLIF(btrim(p_payload ->> 'content'), '');
        v_starts_on := (p_payload ->> 'starts_on')::date;
        v_ends_on := (p_payload ->> 'ends_on')::date;
        v_target_departure_month := NULLIF(p_payload ->> 'target_departure_month', '')::date;
        v_discount_amount_idr := NULLIF(p_payload ->> 'discount_amount_idr', '')::bigint;

        IF v_title IS NULL OR length(v_title) > 160
           OR v_content IS NULL OR length(v_content) > 30000
           OR v_starts_on IS NULL OR v_ends_on IS NULL
           OR v_ends_on < v_starts_on
           OR (v_target_departure_month IS NOT NULL
               AND EXTRACT(DAY FROM v_target_departure_month) <> 1)
           OR (v_discount_amount_idr IS NOT NULL AND v_discount_amount_idr < 0) THEN
            RAISE EXCEPTION 'Invalid monthly knowledge content or period'
                USING ERRCODE = '22023';
        END IF;
    END IF;

    IF p_action = 'CREATE' THEN
        INSERT INTO public.kdj_monthly_knowledge (
            title, starts_on, ends_on, target_departure_month,
            discount_amount_idr, content, status,
            created_by_admin_id, updated_by_admin_id
        )
        VALUES (
            v_title, v_starts_on, v_ends_on, v_target_departure_month,
            v_discount_amount_idr, v_content, 'DRAFT',
            p_actor_admin_id, p_actor_admin_id
        )
        RETURNING * INTO v_after;

    ELSIF p_action = 'UPDATE' THEN
        SELECT * INTO v_before
        FROM public.kdj_monthly_knowledge
        WHERE id = p_knowledge_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Monthly knowledge not found' USING ERRCODE = 'P0002';
        END IF;

        IF v_before.status = 'ARCHIVED' THEN
            RAISE EXCEPTION 'Archived monthly knowledge cannot be edited'
                USING ERRCODE = '22023';
        END IF;

        UPDATE public.kdj_monthly_knowledge
        SET title = v_title,
            starts_on = v_starts_on,
            ends_on = v_ends_on,
            target_departure_month = v_target_departure_month,
            discount_amount_idr = v_discount_amount_idr,
            content = v_content,
            updated_by_admin_id = p_actor_admin_id,
            updated_at = now()
        WHERE id = p_knowledge_id
        RETURNING * INTO v_after;

    ELSIF p_action = 'PUBLISH' THEN
        SELECT * INTO v_before
        FROM public.kdj_monthly_knowledge
        WHERE id = p_knowledge_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Monthly knowledge not found' USING ERRCODE = 'P0002';
        END IF;

        IF v_before.status = 'ARCHIVED' OR v_before.ends_on < v_today_jakarta THEN
            RAISE EXCEPTION 'Archived or expired monthly knowledge cannot be published'
                USING ERRCODE = '22023';
        END IF;

        UPDATE public.kdj_monthly_knowledge
        SET status = 'PUBLISHED',
            published_at = COALESCE(published_at, now()),
            updated_by_admin_id = p_actor_admin_id,
            updated_at = now()
        WHERE id = p_knowledge_id
        RETURNING * INTO v_after;

    ELSE
        SELECT * INTO v_before
        FROM public.kdj_monthly_knowledge
        WHERE id = p_knowledge_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Monthly knowledge not found' USING ERRCODE = 'P0002';
        END IF;

        IF v_before.status = 'ARCHIVED' THEN
            RAISE EXCEPTION 'Monthly knowledge is already archived'
                USING ERRCODE = '22023';
        END IF;

        UPDATE public.kdj_monthly_knowledge
        SET status = 'ARCHIVED',
            updated_by_admin_id = p_actor_admin_id,
            updated_at = now()
        WHERE id = p_knowledge_id
        RETURNING * INTO v_after;
    END IF;

    INSERT INTO public.kdj_monthly_knowledge_events (
        knowledge_id, actor_admin_id, event_type, previous_snapshot, new_snapshot
    )
    VALUES (
        v_after.id,
        p_actor_admin_id,
        p_action,
        CASE WHEN p_action = 'CREATE' THEN NULL ELSE to_jsonb(v_before) END,
        to_jsonb(v_after)
    );

    RETURN jsonb_build_object('success', true, 'knowledge', to_jsonb(v_after));
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_save_monthly_knowledge(text, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_save_monthly_knowledge(text, uuid, jsonb, uuid) TO service_role;
