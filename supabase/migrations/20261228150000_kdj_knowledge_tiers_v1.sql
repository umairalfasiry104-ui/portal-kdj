-- D-05c: two-tier knowledge, immutable versions, rollback, and Bot read models.
-- Additive only. Do not modify prior migrations or transactional discount calculations.

BEGIN;

ALTER TABLE public.kdj_monthly_knowledge
    ADD COLUMN knowledge_tier text NOT NULL DEFAULT 'TEMPORARY',
    ADD COLUMN version_number integer NOT NULL DEFAULT 1,
    ADD COLUMN snapshot_hash text;

ALTER TABLE public.kdj_monthly_knowledge
    ALTER COLUMN starts_on DROP NOT NULL,
    ALTER COLUMN ends_on DROP NOT NULL;

ALTER TABLE public.kdj_monthly_knowledge
    DROP CONSTRAINT IF EXISTS kdj_monthly_knowledge_valid_period,
    DROP CONSTRAINT IF EXISTS kdj_monthly_knowledge_status;

ALTER TABLE public.kdj_monthly_knowledge
    ADD CONSTRAINT kdj_monthly_knowledge_tier_check
        CHECK (knowledge_tier IN ('PERMANENT', 'TEMPORARY')),
    ADD CONSTRAINT kdj_monthly_knowledge_version_check
        CHECK (version_number >= 1),
    ADD CONSTRAINT kdj_monthly_knowledge_snapshot_hash_check
        CHECK (snapshot_hash IS NULL OR snapshot_hash ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT kdj_monthly_knowledge_valid_period
        CHECK (
            (knowledge_tier = 'PERMANENT'
                AND (starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on))
            OR
            (knowledge_tier = 'TEMPORARY'
                AND starts_on IS NOT NULL
                AND ends_on IS NOT NULL
                AND ends_on >= starts_on)
        ),
    ADD CONSTRAINT kdj_monthly_knowledge_status
        CHECK (status IN ('DRAFT', 'REVIEW', 'PUBLISHED', 'EXPIRED', 'ARCHIVED'));

CREATE INDEX kdj_monthly_knowledge_tier_status_period_idx
    ON public.kdj_monthly_knowledge (knowledge_tier, status, starts_on, ends_on);

ALTER TABLE public.kdj_monthly_knowledge_events
    DROP CONSTRAINT IF EXISTS kdj_monthly_knowledge_events_event_type_check,
    ALTER COLUMN actor_admin_id DROP NOT NULL,
    ADD COLUMN actor_type text NOT NULL DEFAULT 'ADMIN';

ALTER TABLE public.kdj_monthly_knowledge_events
    ADD CONSTRAINT kdj_monthly_knowledge_events_actor_type_check
        CHECK (
            (actor_type = 'ADMIN' AND actor_admin_id IS NOT NULL)
            OR (actor_type = 'SYSTEM' AND actor_admin_id IS NULL)
        ),
    ADD CONSTRAINT kdj_monthly_knowledge_events_event_type_check
        CHECK (event_type IN ('CREATE', 'UPDATE', 'REVIEW', 'PUBLISH', 'ARCHIVE', 'EXPIRE', 'ROLLBACK'));

CREATE TABLE public.kdj_knowledge_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    knowledge_id uuid NOT NULL REFERENCES public.kdj_monthly_knowledge(id) ON DELETE RESTRICT,
    version_number integer NOT NULL CHECK (version_number >= 1),
    snapshot jsonb NOT NULL,
    snapshot_hash text NOT NULL CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
    change_type text NOT NULL CHECK (
        change_type IN ('CREATE', 'UPDATE', 'REVIEW', 'PUBLISH', 'ARCHIVE', 'EXPIRE', 'ROLLBACK')
    ),
    actor_type text NOT NULL DEFAULT 'ADMIN' CHECK (actor_type IN ('ADMIN', 'SYSTEM')),
    actor_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT kdj_knowledge_versions_actor_check CHECK (
        (actor_type = 'ADMIN' AND actor_admin_id IS NOT NULL)
        OR (actor_type = 'SYSTEM' AND actor_admin_id IS NULL)
    ),
    CONSTRAINT kdj_knowledge_versions_unique_version UNIQUE (knowledge_id, version_number)
);

CREATE INDEX kdj_knowledge_versions_history_idx
    ON public.kdj_knowledge_versions (knowledge_id, version_number DESC);

ALTER TABLE public.kdj_knowledge_versions ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.kdj_reject_knowledge_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'KNOWLEDGE_HISTORY_IMMUTABLE';
END;
$function$;

CREATE TRIGGER trg_kdj_monthly_knowledge_events_immutable
BEFORE UPDATE OR DELETE ON public.kdj_monthly_knowledge_events
FOR EACH ROW EXECUTE FUNCTION public.kdj_reject_knowledge_history_mutation();

CREATE TRIGGER trg_kdj_knowledge_versions_immutable
BEFORE UPDATE OR DELETE ON public.kdj_knowledge_versions
FOR EACH ROW EXECUTE FUNCTION public.kdj_reject_knowledge_history_mutation();

CREATE OR REPLACE FUNCTION public.kdj_prevent_monthly_knowledge_hard_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'KNOWLEDGE_HARD_DELETE_FORBIDDEN';
END;
$function$;

CREATE TRIGGER trg_kdj_monthly_knowledge_no_hard_delete
BEFORE DELETE ON public.kdj_monthly_knowledge
FOR EACH ROW EXECUTE FUNCTION public.kdj_prevent_monthly_knowledge_hard_delete();

CREATE OR REPLACE FUNCTION public.kdj_knowledge_snapshot_hash(p_snapshot jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = ''
AS $function$
    SELECT pg_catalog.encode(
        extensions.digest(
            pg_catalog.convert_to(p_snapshot::text, 'UTF8'),
            'sha256'
        ),
        'hex'
    )
$function$;

CREATE OR REPLACE FUNCTION public.kdj_build_knowledge_snapshot(p_knowledge_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT pg_catalog.jsonb_build_object(
        'knowledge_id', k.id,
        'title', k.title,
        'content', k.content,
        'knowledge_tier', k.knowledge_tier,
        'starts_on', k.starts_on,
        'ends_on', k.ends_on,
        'target_departure_month', k.target_departure_month,
        'discount_amount_idr', k.discount_amount_idr,
        'status', k.status,
        'version_number', k.version_number
    )
    FROM public.kdj_monthly_knowledge AS k
    WHERE k.id = p_knowledge_id
$function$;

-- Backfill version 1 for all existing promo rows. The column default deliberately
-- classifies every legacy row as TEMPORARY while preserving its original dates.
UPDATE public.kdj_monthly_knowledge AS k
SET snapshot_hash = public.kdj_knowledge_snapshot_hash(
    pg_catalog.jsonb_build_object(
        'knowledge_id', k.id,
        'title', k.title,
        'content', k.content,
        'knowledge_tier', k.knowledge_tier,
        'starts_on', k.starts_on,
        'ends_on', k.ends_on,
        'target_departure_month', k.target_departure_month,
        'discount_amount_idr', k.discount_amount_idr,
        'status', k.status,
        'version_number', k.version_number
    )
);

INSERT INTO public.kdj_knowledge_versions (
    knowledge_id, version_number, snapshot, snapshot_hash,
    change_type, actor_type, actor_admin_id, created_at
)
SELECT
    k.id,
    k.version_number,
    pg_catalog.jsonb_build_object(
        'knowledge_id', k.id,
        'title', k.title,
        'content', k.content,
        'knowledge_tier', k.knowledge_tier,
        'starts_on', k.starts_on,
        'ends_on', k.ends_on,
        'target_departure_month', k.target_departure_month,
        'discount_amount_idr', k.discount_amount_idr,
        'status', k.status,
        'version_number', k.version_number
    ),
    k.snapshot_hash,
    'CREATE',
    'ADMIN',
    k.updated_by_admin_id,
    k.created_at
FROM public.kdj_monthly_knowledge AS k;

-- Guard the existing RPC definition before replacing it. CREATE OR REPLACE below
-- preserves its existing owner and identity/ACL; only its execution security/body
-- is upgraded. No existing production function is reconstructed from an assumption.
DO $guard_existing_monthly_rpc$
DECLARE
    v_definition text;
BEGIN
    IF pg_catalog.to_regprocedure('public.kdj_save_monthly_knowledge(text,uuid,jsonb,uuid)') IS NULL THEN
        RAISE EXCEPTION 'D-05c guard failed: existing kdj_save_monthly_knowledge signature is missing';
    END IF;

    SELECT pg_catalog.pg_get_functiondef(
        'public.kdj_save_monthly_knowledge(text,uuid,jsonb,uuid)'::regprocedure
    ) INTO v_definition;

    IF v_definition NOT LIKE '%Only an active Super Admin may manage monthly knowledge%'
       OR v_definition NOT LIKE '%Unsupported monthly knowledge action%'
       OR v_definition NOT LIKE '%Monthly knowledge not found%' THEN
        RAISE EXCEPTION 'D-05c guard failed: existing monthly knowledge RPC shape differs; refusing replacement';
    END IF;
END;
$guard_existing_monthly_rpc$;

CREATE OR REPLACE FUNCTION public.kdj_save_monthly_knowledge(
    p_action text,
    p_knowledge_id uuid,
    p_payload jsonb,
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_before public.kdj_monthly_knowledge%ROWTYPE;
    v_after public.kdj_monthly_knowledge%ROWTYPE;
    v_before_snapshot jsonb;
    v_snapshot jsonb;
    v_title text;
    v_content text;
    v_tier text;
    v_starts_on date;
    v_ends_on date;
    v_departure_month date;
    v_discount bigint;
    v_hash text;
BEGIN
    IF p_action NOT IN ('CREATE', 'UPDATE') THEN
        RAISE EXCEPTION 'Unsupported monthly knowledge save action' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins AS a
    WHERE a.id = p_actor_admin_id
      AND a.role = 'Super Admin'
      AND a.is_active IS TRUE
      AND a.disabled_at IS NULL
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Only an active Super Admin may manage monthly knowledge'
            USING ERRCODE = '42501';
    END IF;

    IF p_action = 'UPDATE' THEN
        SELECT * INTO v_before
        FROM public.kdj_monthly_knowledge AS k
        WHERE k.id = p_knowledge_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Monthly knowledge not found' USING ERRCODE = 'P0002';
        END IF;
        IF v_before.status IN ('ARCHIVED', 'EXPIRED') THEN
            RAISE EXCEPTION 'Archived or expired knowledge cannot be edited' USING ERRCODE = '22023';
        END IF;
        v_before_snapshot := public.kdj_build_knowledge_snapshot(p_knowledge_id);
    END IF;

    v_title := NULLIF(pg_catalog.btrim(p_payload ->> 'title'), '');
    v_content := NULLIF(pg_catalog.btrim(p_payload ->> 'content'), '');
    v_tier := COALESCE(
        NULLIF(p_payload ->> 'knowledge_tier', ''),
        CASE WHEN p_action = 'UPDATE' THEN v_before.knowledge_tier ELSE 'TEMPORARY' END
    );
    v_starts_on := NULLIF(p_payload ->> 'starts_on', '')::date;
    v_ends_on := NULLIF(p_payload ->> 'ends_on', '')::date;
    v_departure_month := NULLIF(p_payload ->> 'target_departure_month', '')::date;
    v_discount := NULLIF(p_payload ->> 'discount_amount_idr', '')::bigint;

    IF v_title IS NULL OR pg_catalog.length(v_title) > 160
       OR v_content IS NULL OR pg_catalog.length(v_content) > 30000
       OR v_tier NOT IN ('PERMANENT', 'TEMPORARY')
       OR (v_tier = 'TEMPORARY'
           AND (v_starts_on IS NULL OR v_ends_on IS NULL OR v_ends_on < v_starts_on))
       OR (v_tier = 'PERMANENT'
           AND v_starts_on IS NOT NULL
           AND v_ends_on IS NOT NULL
           AND v_ends_on < v_starts_on)
       OR (v_departure_month IS NOT NULL AND EXTRACT(DAY FROM v_departure_month) <> 1)
       OR (v_discount IS NOT NULL AND v_discount < 0) THEN
        RAISE EXCEPTION 'Invalid monthly knowledge content, tier, period or metadata'
            USING ERRCODE = '22023';
    END IF;

    IF p_action = 'CREATE' THEN
        INSERT INTO public.kdj_monthly_knowledge (
            title, starts_on, ends_on, target_departure_month,
            discount_amount_idr, content, knowledge_tier, status,
            version_number, created_by_admin_id, updated_by_admin_id
        )
        VALUES (
            v_title, v_starts_on, v_ends_on, v_departure_month,
            v_discount, v_content, v_tier, 'DRAFT',
            1, p_actor_admin_id, p_actor_admin_id
        )
        RETURNING * INTO v_after;
    ELSE
        UPDATE public.kdj_monthly_knowledge
        SET title = v_title,
            starts_on = v_starts_on,
            ends_on = v_ends_on,
            target_departure_month = v_departure_month,
            discount_amount_idr = v_discount,
            content = v_content,
            knowledge_tier = v_tier,
            status = CASE WHEN status = 'PUBLISHED' THEN 'REVIEW' ELSE status END,
            version_number = version_number + 1,
            updated_by_admin_id = p_actor_admin_id,
            updated_at = pg_catalog.now()
        WHERE id = p_knowledge_id
        RETURNING * INTO v_after;
    END IF;

    v_snapshot := public.kdj_build_knowledge_snapshot(v_after.id);
    v_hash := public.kdj_knowledge_snapshot_hash(v_snapshot);

    UPDATE public.kdj_monthly_knowledge
    SET snapshot_hash = v_hash
    WHERE id = v_after.id
    RETURNING * INTO v_after;

    INSERT INTO public.kdj_knowledge_versions (
        knowledge_id, version_number, snapshot, snapshot_hash,
        change_type, actor_type, actor_admin_id
    )
    VALUES (
        v_after.id, v_after.version_number, v_snapshot, v_hash,
        p_action, 'ADMIN', p_actor_admin_id
    );

    INSERT INTO public.kdj_monthly_knowledge_events (
        knowledge_id, actor_admin_id, actor_type, event_type,
        previous_snapshot, new_snapshot
    )
    VALUES (
        v_after.id, p_actor_admin_id, 'ADMIN', p_action,
        v_before_snapshot, v_snapshot
    );

    RETURN pg_catalog.jsonb_build_object('success', true, 'knowledge', pg_catalog.to_jsonb(v_after));
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_transition_knowledge_status(
    p_knowledge_id uuid,
    p_target_status text,
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_before public.kdj_monthly_knowledge%ROWTYPE;
    v_after public.kdj_monthly_knowledge%ROWTYPE;
    v_before_snapshot jsonb;
    v_snapshot jsonb;
    v_hash text;
    v_event_type text;
BEGIN
    SELECT * INTO v_admin
    FROM public.admins AS a
    WHERE a.id = p_actor_admin_id
      AND a.role = 'Super Admin'
      AND a.is_active IS TRUE
      AND a.disabled_at IS NULL
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Only an active Super Admin may transition knowledge'
            USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_before
    FROM public.kdj_monthly_knowledge AS k
    WHERE k.id = p_knowledge_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Monthly knowledge not found' USING ERRCODE = 'P0002';
    END IF;

    IF NOT (
        (v_before.status = 'DRAFT' AND p_target_status = 'REVIEW')
        OR (v_before.status = 'REVIEW' AND p_target_status = 'PUBLISHED')
        OR (v_before.status = 'PUBLISHED' AND p_target_status = 'ARCHIVED')
    ) THEN
        RAISE EXCEPTION 'Invalid knowledge status transition: % -> %', v_before.status, p_target_status
            USING ERRCODE = '22023';
    END IF;

    IF p_target_status = 'PUBLISHED'
       AND v_before.knowledge_tier = 'TEMPORARY'
       AND v_before.ends_on < (pg_catalog.timezone('Asia/Jakarta', pg_catalog.now()))::date THEN
        RAISE EXCEPTION 'Expired temporary knowledge cannot be published' USING ERRCODE = '22023';
    END IF;

    v_before_snapshot := public.kdj_build_knowledge_snapshot(p_knowledge_id);
    UPDATE public.kdj_monthly_knowledge
    SET status = p_target_status,
        published_at = CASE
            WHEN p_target_status = 'PUBLISHED' THEN COALESCE(published_at, pg_catalog.now())
            ELSE published_at
        END,
        version_number = version_number + 1,
        updated_by_admin_id = p_actor_admin_id,
        updated_at = pg_catalog.now()
    WHERE id = p_knowledge_id
    RETURNING * INTO v_after;

    v_snapshot := public.kdj_build_knowledge_snapshot(v_after.id);
    v_hash := public.kdj_knowledge_snapshot_hash(v_snapshot);
    UPDATE public.kdj_monthly_knowledge
    SET snapshot_hash = v_hash
    WHERE id = v_after.id
    RETURNING * INTO v_after;

    v_event_type := CASE p_target_status
        WHEN 'REVIEW' THEN 'REVIEW'
        WHEN 'PUBLISHED' THEN 'PUBLISH'
        WHEN 'ARCHIVED' THEN 'ARCHIVE'
    END;

    INSERT INTO public.kdj_knowledge_versions (
        knowledge_id, version_number, snapshot, snapshot_hash,
        change_type, actor_type, actor_admin_id
    )
    VALUES (
        v_after.id, v_after.version_number, v_snapshot, v_hash,
        v_event_type, 'ADMIN', p_actor_admin_id
    );

    INSERT INTO public.kdj_monthly_knowledge_events (
        knowledge_id, actor_admin_id, actor_type, event_type,
        previous_snapshot, new_snapshot
    )
    VALUES (
        v_after.id, p_actor_admin_id, 'ADMIN', v_event_type,
        v_before_snapshot, v_snapshot
    );

    RETURN pg_catalog.jsonb_build_object('success', true, 'knowledge', pg_catalog.to_jsonb(v_after));
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_expire_temporary_knowledge()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_before public.kdj_monthly_knowledge%ROWTYPE;
    v_after public.kdj_monthly_knowledge%ROWTYPE;
    v_before_snapshot jsonb;
    v_snapshot jsonb;
    v_hash text;
    v_count integer := 0;
    v_today date := (pg_catalog.timezone('Asia/Jakarta', pg_catalog.now()))::date;
BEGIN
    FOR v_before IN
        SELECT *
        FROM public.kdj_monthly_knowledge AS k
        WHERE k.knowledge_tier = 'TEMPORARY'
          AND k.status = 'PUBLISHED'
          AND k.ends_on < v_today
        ORDER BY k.id
        FOR UPDATE
    LOOP
        v_before_snapshot := public.kdj_build_knowledge_snapshot(v_before.id);

        UPDATE public.kdj_monthly_knowledge
        SET status = 'EXPIRED',
            version_number = version_number + 1,
            updated_at = pg_catalog.now()
        WHERE id = v_before.id
        RETURNING * INTO v_after;

        v_snapshot := public.kdj_build_knowledge_snapshot(v_after.id);
        v_hash := public.kdj_knowledge_snapshot_hash(v_snapshot);

        UPDATE public.kdj_monthly_knowledge
        SET snapshot_hash = v_hash
        WHERE id = v_after.id
        RETURNING * INTO v_after;

        INSERT INTO public.kdj_knowledge_versions (
            knowledge_id, version_number, snapshot, snapshot_hash,
            change_type, actor_type, actor_admin_id
        )
        VALUES (
            v_after.id, v_after.version_number, v_snapshot, v_hash,
            'EXPIRE', 'SYSTEM', NULL
        );

        INSERT INTO public.kdj_monthly_knowledge_events (
            knowledge_id, actor_admin_id, actor_type, event_type,
            previous_snapshot, new_snapshot
        )
        VALUES (
            v_after.id, NULL, 'SYSTEM', 'EXPIRE',
            v_before_snapshot, v_snapshot
        );

        v_count := v_count + 1;
    END LOOP;

    RETURN pg_catalog.jsonb_build_object('success', true, 'expired_count', v_count, 'today_wib', v_today);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_rollback_knowledge_version(
    p_knowledge_id uuid,
    p_target_version_number integer,
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_before public.kdj_monthly_knowledge%ROWTYPE;
    v_after public.kdj_monthly_knowledge%ROWTYPE;
    v_target jsonb;
    v_before_snapshot jsonb;
    v_snapshot jsonb;
    v_hash text;
    v_next_version integer;
    v_tier text;
    v_starts_on date;
    v_ends_on date;
BEGIN
    SELECT * INTO v_admin
    FROM public.admins AS a
    WHERE a.id = p_actor_admin_id
      AND a.role = 'Super Admin'
      AND a.is_active IS TRUE
      AND a.disabled_at IS NULL
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Only an active Super Admin may rollback knowledge'
            USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_before
    FROM public.kdj_monthly_knowledge AS k
    WHERE k.id = p_knowledge_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Monthly knowledge not found' USING ERRCODE = 'P0002';
    END IF;

    SELECT v.snapshot INTO v_target
    FROM public.kdj_knowledge_versions AS v
    WHERE v.knowledge_id = p_knowledge_id
      AND v.version_number = p_target_version_number;

    IF v_target IS NULL THEN
        RAISE EXCEPTION 'Knowledge version not found' USING ERRCODE = 'P0002';
    END IF;

    v_tier := v_target ->> 'knowledge_tier';
    v_starts_on := NULLIF(v_target ->> 'starts_on', '')::date;
    v_ends_on := NULLIF(v_target ->> 'ends_on', '')::date;

    IF v_tier = 'TEMPORARY'
       AND (v_starts_on IS NULL OR v_ends_on IS NULL OR v_ends_on < v_starts_on) THEN
        RAISE EXCEPTION 'Historical temporary knowledge period is invalid' USING ERRCODE = '22023';
    END IF;

    v_before_snapshot := public.kdj_build_knowledge_snapshot(p_knowledge_id);
    SELECT COALESCE(pg_catalog.max(version_number), 0) + 1
    INTO v_next_version
    FROM public.kdj_knowledge_versions
    WHERE knowledge_id = p_knowledge_id;

    UPDATE public.kdj_monthly_knowledge
    SET title = v_target ->> 'title',
        content = v_target ->> 'content',
        knowledge_tier = v_tier,
        starts_on = v_starts_on,
        ends_on = v_ends_on,
        target_departure_month = NULLIF(v_target ->> 'target_departure_month', '')::date,
        discount_amount_idr = NULLIF(v_target ->> 'discount_amount_idr', '')::bigint,
        status = 'DRAFT',
        published_at = NULL,
        version_number = v_next_version,
        updated_by_admin_id = p_actor_admin_id,
        updated_at = pg_catalog.now()
    WHERE id = p_knowledge_id
    RETURNING * INTO v_after;

    v_snapshot := public.kdj_build_knowledge_snapshot(v_after.id);
    v_hash := public.kdj_knowledge_snapshot_hash(v_snapshot);

    UPDATE public.kdj_monthly_knowledge
    SET snapshot_hash = v_hash
    WHERE id = v_after.id
    RETURNING * INTO v_after;

    INSERT INTO public.kdj_knowledge_versions (
        knowledge_id, version_number, snapshot, snapshot_hash,
        change_type, actor_type, actor_admin_id
    )
    VALUES (
        v_after.id, v_after.version_number, v_snapshot, v_hash,
        'ROLLBACK', 'ADMIN', p_actor_admin_id
    );

    INSERT INTO public.kdj_monthly_knowledge_events (
        knowledge_id, actor_admin_id, actor_type, event_type,
        previous_snapshot, new_snapshot
    )
    VALUES (
        v_after.id, p_actor_admin_id, 'ADMIN', 'ROLLBACK',
        v_before_snapshot, v_snapshot
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'knowledge', pg_catalog.to_jsonb(v_after),
        'restored_from_version', p_target_version_number,
        'created_version', v_after.version_number
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_get_bot_knowledge_context()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_today date := (pg_catalog.timezone('Asia/Jakarta', pg_catalog.now()))::date;
    v_permanent jsonb;
    v_temporary jsonb;
BEGIN
    -- This sweep only changes expired TEMPORARY records and appends a version/event.
    PERFORM public.kdj_expire_temporary_knowledge();

    SELECT COALESCE(
        pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
                'title', k.title,
                'content', k.content,
                'knowledge_tier', k.knowledge_tier,
                'status', k.status,
                'target_departure_month', k.target_departure_month,
                'discount_amount_idr', k.discount_amount_idr,
                'version_number', k.version_number,
                'snapshot_hash', k.snapshot_hash
            ) ORDER BY k.updated_at DESC, k.id
        ),
        '[]'::jsonb
    )
    INTO v_permanent
    FROM public.kdj_monthly_knowledge AS k
    WHERE k.status = 'PUBLISHED'
      AND k.knowledge_tier = 'PERMANENT';

    SELECT COALESCE(
        pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
                'title', k.title,
                'content', k.content,
                'knowledge_tier', k.knowledge_tier,
                'status', k.status,
                'starts_on', k.starts_on,
                'ends_on', k.ends_on,
                'target_departure_month', k.target_departure_month,
                'discount_amount_idr', k.discount_amount_idr,
                'version_number', k.version_number,
                'snapshot_hash', k.snapshot_hash
            ) ORDER BY k.starts_on DESC, k.updated_at DESC, k.id
        ),
        '[]'::jsonb
    )
    INTO v_temporary
    FROM public.kdj_monthly_knowledge AS k
    WHERE k.status = 'PUBLISHED'
      AND k.knowledge_tier = 'TEMPORARY'
      AND k.starts_on <= v_today
      AND k.ends_on >= v_today;

    RETURN pg_catalog.jsonb_build_object(
        'today_wib', v_today,
        'permanent', v_permanent,
        'temporary', v_temporary
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_get_bot_master_data_context()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT pg_catalog.jsonb_build_object(
        'registration_fee', pg_catalog.jsonb_build_object(
            'amount_idr', 2000000,
            'refund_policy', 'NON_REFUNDABLE'
        ),
        'packages', COALESCE((
            SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                    'name', p.name,
                    'base_price_idr', p.base_price_idr,
                    'is_platinum', p.is_platinum,
                    'includes_ticket_visa', p.includes_ticket_visa,
                    'description', pg_catalog.left(p.description, 500),
                    'eligibility', COALESCE((
                        SELECT pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                                'campus', e.campus,
                                'major', e.major,
                                'all_majors', e.all_majors
                            ) ORDER BY e.campus, e.major
                        )
                        FROM public.kdj_departure_package_eligibility AS e
                        WHERE e.package_id = p.id
                    ), '[]'::jsonb)
                ) ORDER BY p.sort_order, p.name
            )
            FROM public.kdj_departure_packages AS p
            WHERE p.is_active IS TRUE
        ), '[]'::jsonb),
        'campus_eligibility', (
            SELECT COALESCE(
                pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                        'campus', c.campus,
                        'active_packages', COALESCE((
                            SELECT pg_catalog.jsonb_agg(
                                pg_catalog.jsonb_build_object(
                                    'package_name', p.name,
                                    'major', e.major,
                                    'all_majors', e.all_majors
                                ) ORDER BY p.sort_order, p.name, e.major
                            )
                            FROM public.kdj_departure_package_eligibility AS e
                            JOIN public.kdj_departure_packages AS p
                              ON p.id = e.package_id
                            WHERE e.campus = c.campus
                              AND p.is_active IS TRUE
                        ), '[]'::jsonb)
                    ) ORDER BY c.campus
                ),
                '[]'::jsonb
            )
            FROM (
                VALUES
                    ('University of Jordan'::text),
                    ('Yarmouk University'::text),
                    ('WISE University'::text),
                    ('WISE Online'::text),
                    ('Markaz Lughah (WISE University)'::text)
            ) AS c(campus)
        ),
        'general_promos', COALESCE((
            SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                    'code', r.code,
                    'period_month', r.period_month,
                    'registration_discount_amount_idr', r.registration_discount_amount_idr,
                    'platinum_extra_discount_amount_idr', r.platinum_extra_discount_amount_idr,
                    'valid_until', r.valid_until
                ) ORDER BY r.valid_until, r.code
            )
            FROM public.referral_codes AS r
            WHERE r.code_type = 'GENERAL_PROMO'
              AND r.is_active IS TRUE
              AND r.valid_from <= (pg_catalog.timezone('Asia/Jakarta', pg_catalog.now()))::date
              AND r.valid_until >= (pg_catalog.timezone('Asia/Jakarta', pg_catalog.now()))::date
              AND (r.quota_limit IS NULL OR r.quota_used < r.quota_limit)
        ), '[]'::jsonb),
        'promo_final_verification_required', true,
        'promo_verification_note', 'Validitas kode promo dan sisa kuota selalu diverifikasi kembali saat pendaftaran dikirim melalui Portal.'
    )
$function$;

-- Preserve the existing Super Admin-only mutation boundary. service_role receives
-- SELECT only; all writes go through the audited SECURITY DEFINER RPCs.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.kdj_monthly_knowledge FROM service_role;
GRANT SELECT ON TABLE public.kdj_monthly_knowledge TO service_role;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.kdj_monthly_knowledge_events FROM service_role;
GRANT SELECT ON TABLE public.kdj_monthly_knowledge_events TO service_role;
REVOKE ALL ON TABLE public.kdj_knowledge_versions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.kdj_knowledge_versions TO service_role;

REVOKE ALL ON FUNCTION public.kdj_knowledge_snapshot_hash(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kdj_build_knowledge_snapshot(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kdj_reject_knowledge_history_mutation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kdj_prevent_monthly_knowledge_hard_delete() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.kdj_save_monthly_knowledge(text, uuid, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_save_monthly_knowledge(text, uuid, jsonb, uuid) TO postgres, service_role;

REVOKE ALL ON FUNCTION public.kdj_transition_knowledge_status(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_transition_knowledge_status(uuid, text, uuid) TO postgres, service_role;

REVOKE ALL ON FUNCTION public.kdj_expire_temporary_knowledge() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_expire_temporary_knowledge() TO postgres, service_role;

REVOKE ALL ON FUNCTION public.kdj_rollback_knowledge_version(uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_rollback_knowledge_version(uuid, integer, uuid) TO postgres, service_role;

REVOKE ALL ON FUNCTION public.kdj_get_bot_knowledge_context() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_get_bot_knowledge_context() TO postgres, service_role;

REVOKE ALL ON FUNCTION public.kdj_get_bot_master_data_context() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_get_bot_master_data_context() TO postgres, service_role;

COMMIT;
