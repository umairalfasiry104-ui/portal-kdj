-- D-03a2: H-45 full-settlement enforcement with audited per-order exceptions.
-- Additive only. Does not modify registration fees, package eligibility, or batch RBAC.
BEGIN;

CREATE TABLE public.kdj_departure_h45_exceptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id) ON DELETE RESTRICT,
    bound_confirmed_departure_date date NOT NULL,
    exception_due_date date NOT NULL,
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
    approved_by_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
    approved_by_role text NOT NULL CHECK (approved_by_role IN ('Super Admin', 'Admin Keuangan')),
    approved_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (
        status IN ('ACTIVE', 'SUPERSEDED', 'REVOKED', 'INVALIDATED_BY_DATE_CHANGE')
    ),
    revoked_at timestamptz,
    invalidated_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT kdj_departure_h45_exception_due_not_before_bound_check
        CHECK (exception_due_date IS NOT NULL)
);

CREATE UNIQUE INDEX kdj_departure_h45_exception_one_active_per_order_idx
    ON public.kdj_departure_h45_exceptions(order_id)
    WHERE status = 'ACTIVE';

CREATE INDEX kdj_departure_h45_exception_order_history_idx
    ON public.kdj_departure_h45_exceptions(order_id, approved_at DESC);

ALTER TABLE public.kdj_departure_payment_events
    ADD COLUMN h45_exception_id uuid
    REFERENCES public.kdj_departure_h45_exceptions(id) ON DELETE RESTRICT;

ALTER TABLE public.kdj_departure_payment_events
    DROP CONSTRAINT IF EXISTS kdj_departure_payment_events_event_type_check;

ALTER TABLE public.kdj_departure_payment_events
    ADD CONSTRAINT kdj_departure_payment_events_event_type_check CHECK (event_type IN (
        'PACKAGE_SELECTED',
        'INSTALLMENT_SUBMITTED',
        'INSTALLMENT_VERIFIED',
        'INSTALLMENT_REJECTED',
        'PACKAGE_FULLY_PAID',
        'H45_EXCEPTION_APPROVED',
        'H45_EXCEPTION_SUPERSEDED',
        'H45_EXCEPTION_REVOKED',
        'H45_EXCEPTION_INVALIDATED_BY_DATE_CHANGE'
    ));

ALTER TABLE public.kdj_departure_h45_exceptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_departure_h45_exceptions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.kdj_departure_h45_exceptions TO service_role;
REVOKE ALL ON TABLE public.kdj_departure_h45_exceptions FROM service_role;
GRANT SELECT ON TABLE public.kdj_departure_h45_exceptions TO service_role;

-- Admin approval/update. Replacing an active exception keeps its history and logs
-- a SUPERSEDED event before inserting the new dated approval.
CREATE OR REPLACE FUNCTION public.kdj_admin_set_departure_h45_exception(
    p_order_id uuid,
    p_exception_due_date date,
    p_reason text,
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_order public.kdj_departure_orders%ROWTYPE;
    v_batch public.kdj_departure_batches%ROWTYPE;
    v_old public.kdj_departure_h45_exceptions%ROWTYPE;
    v_exception public.kdj_departure_h45_exceptions%ROWTYPE;
    v_today_wib date := (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date;
BEGIN
    IF p_order_id IS NULL OR p_actor_admin_id IS NULL OR p_exception_due_date IS NULL
       OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_H45_EXCEPTION_PARAMETERS';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Keuangan')
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'H45_EXCEPTION_ADMIN_ROLE_REQUIRED';
    END IF;

    IF p_exception_due_date < v_today_wib THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'H45_EXCEPTION_DUE_DATE_IN_PAST';
    END IF;

    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;

    IF v_order.departure_batch_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'H45_EXCEPTION_CONFIRMED_BATCH_REQUIRED';
    END IF;

    SELECT * INTO v_batch
    FROM public.kdj_departure_batches
    WHERE id = v_order.departure_batch_id
    FOR SHARE;

    IF NOT FOUND OR v_batch.status <> 'CONFIRMED'
       OR v_batch.confirmed_departure_date IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'H45_EXCEPTION_CONFIRMED_BATCH_REQUIRED';
    END IF;

    FOR v_old IN
        SELECT * FROM public.kdj_departure_h45_exceptions
        WHERE order_id = v_order.id AND status = 'ACTIVE'
        FOR UPDATE
    LOOP
        UPDATE public.kdj_departure_h45_exceptions
        SET status = 'SUPERSEDED'
        WHERE id = v_old.id;

        INSERT INTO public.kdj_departure_payment_events (
            order_id, installment_id, pendaftar_id, event_type, actor_type,
            actor_admin_id, h45_exception_id, note
        )
        VALUES (
            v_order.id, NULL, v_order.pendaftar_id, 'H45_EXCEPTION_SUPERSEDED',
            'ADMIN', v_admin.id, v_old.id,
            'Exception H-45 sebelumnya digantikan dengan persetujuan baru.'
        );
    END LOOP;

    INSERT INTO public.kdj_departure_h45_exceptions (
        order_id, bound_confirmed_departure_date, exception_due_date,
        reason, approved_by_admin_id, approved_by_role, approved_at, status
    )
    VALUES (
        v_order.id, v_batch.confirmed_departure_date, p_exception_due_date,
        pg_catalog.btrim(p_reason), v_admin.id, v_admin.role, pg_catalog.now(), 'ACTIVE'
    )
    RETURNING * INTO v_exception;

    INSERT INTO public.kdj_departure_payment_events (
        order_id, installment_id, pendaftar_id, event_type, actor_type,
        actor_admin_id, h45_exception_id, note
    )
    VALUES (
        v_order.id, NULL, v_order.pendaftar_id, 'H45_EXCEPTION_APPROVED',
        'ADMIN', v_admin.id, v_exception.id,
        'Exception H-45 disetujui oleh ' || v_admin.role ||
        ' sampai ' || v_exception.exception_due_date::text ||
        '. Alasan: ' || pg_catalog.btrim(p_reason)
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'exception', pg_catalog.to_jsonb(v_exception),
        'confirmed_departure_date', v_batch.confirmed_departure_date
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_revoke_departure_h45_exception(
    p_order_id uuid,
    p_reason text,
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_order public.kdj_departure_orders%ROWTYPE;
    v_exception public.kdj_departure_h45_exceptions%ROWTYPE;
BEGIN
    IF p_order_id IS NULL OR p_actor_admin_id IS NULL
       OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_H45_EXCEPTION_PARAMETERS';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Keuangan')
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'H45_EXCEPTION_ADMIN_ROLE_REQUIRED';
    END IF;

    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;

    SELECT * INTO v_exception
    FROM public.kdj_departure_h45_exceptions
    WHERE order_id = v_order.id AND status = 'ACTIVE'
    ORDER BY approved_at DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'H45_EXCEPTION_NOT_ACTIVE';
    END IF;

    UPDATE public.kdj_departure_h45_exceptions
    SET status = 'REVOKED', revoked_at = pg_catalog.now()
    WHERE id = v_exception.id
    RETURNING * INTO v_exception;

    INSERT INTO public.kdj_departure_payment_events (
        order_id, installment_id, pendaftar_id, event_type, actor_type,
        actor_admin_id, h45_exception_id, note
    )
    VALUES (
        v_order.id, NULL, v_order.pendaftar_id, 'H45_EXCEPTION_REVOKED',
        'ADMIN', v_admin.id, v_exception.id,
        'Exception H-45 dicabut oleh ' || v_admin.role ||
        '. Alasan: ' || pg_catalog.btrim(p_reason)
    );

    RETURN pg_catalog.jsonb_build_object('success', true, 'exception', pg_catalog.to_jsonb(v_exception));
END;
$function$;

-- Guard and replace the H-45 read model. Only confirmed final dates are
-- authoritative; estimate-only/unconfirmed batches never restrict payments.
DO $patch_h45_status$
DECLARE
    v_oid oid := 'public.kdj_get_departure_h45_followup_status(uuid)'::regprocedure;
    v_definition text;
    v_before_owner oid;
    v_before_acl aclitem[];
    v_before_config text[];
    v_before_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
    v_new_definition constant text := $newdef$
CREATE OR REPLACE FUNCTION public.kdj_get_departure_h45_followup_status(p_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_order public.kdj_departure_orders%ROWTYPE;
    v_batch public.kdj_departure_batches%ROWTYPE;
    v_exception public.kdj_departure_h45_exceptions%ROWTYPE;
    v_today_wib date := (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date;
    v_h45_due_date date;
    v_days_until_departure integer;
    v_exception_status text := 'NONE';
    v_exception_active boolean := false;
BEGIN
    IF p_order_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_DEPARTURE_ORDER_ID';
    END IF;

    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE id = p_order_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;

    IF v_order.departure_batch_id IS NULL THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'h45_followup_determinable', false,
            'code', 'DEPARTURE_BATCH_NOT_ASSIGNED',
            'departure_month', NULL, 'estimated_departure_date', NULL,
            'confirmed_departure_date', NULL, 'h45_trigger_date', NULL,
            'h45_due_date', NULL, 'days_until_departure', NULL,
            'h45_followup_triggered', NULL, 'payment_restriction_applies', false,
            'h45_exception_active', false, 'h45_exception_status', 'NONE',
            'h45_exception_due_date', NULL,
            'h45_exception_bound_confirmed_departure_date', NULL
        );
    END IF;

    SELECT * INTO v_batch
    FROM public.kdj_departure_batches
    WHERE id = v_order.departure_batch_id;

    IF NOT FOUND OR v_batch.status IN ('CANCELLED', 'CLOSED') THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'h45_followup_determinable', false,
            'code', 'DEPARTURE_BATCH_UNAVAILABLE',
            'departure_month', NULL, 'estimated_departure_date', NULL,
            'confirmed_departure_date', NULL, 'h45_trigger_date', NULL,
            'h45_due_date', NULL, 'days_until_departure', NULL,
            'h45_followup_triggered', NULL, 'payment_restriction_applies', false,
            'h45_exception_active', false, 'h45_exception_status', 'NONE',
            'h45_exception_due_date', NULL,
            'h45_exception_bound_confirmed_departure_date', NULL
        );
    END IF;

    IF v_batch.confirmed_departure_date IS NULL OR v_batch.status <> 'CONFIRMED' THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'h45_followup_determinable', false,
            'code', 'DEPARTURE_DATE_NOT_CONFIRMED',
            'departure_month', v_batch.departure_month,
            'estimated_departure_date', v_batch.estimated_departure_date,
            'confirmed_departure_date', NULL, 'h45_trigger_date', NULL,
            'h45_due_date', NULL, 'days_until_departure', NULL,
            'h45_followup_triggered', NULL, 'payment_restriction_applies', false,
            'h45_exception_active', false, 'h45_exception_status', 'NONE',
            'h45_exception_due_date', NULL,
            'h45_exception_bound_confirmed_departure_date', NULL
        );
    END IF;

    v_h45_due_date := v_batch.confirmed_departure_date - 45;
    v_days_until_departure := v_batch.confirmed_departure_date - v_today_wib;

    SELECT * INTO v_exception
    FROM public.kdj_departure_h45_exceptions
    WHERE order_id = v_order.id
    ORDER BY approved_at DESC
    LIMIT 1;

    IF FOUND THEN
        v_exception_status := v_exception.status;
        IF v_exception.bound_confirmed_departure_date IS DISTINCT FROM v_batch.confirmed_departure_date THEN
            v_exception_status := 'INVALIDATED_BY_DATE_CHANGE';
        ELSIF v_exception.status = 'ACTIVE' AND v_today_wib > v_exception.exception_due_date THEN
            v_exception_status := 'EXPIRED';
        ELSIF v_exception.status = 'ACTIVE' AND v_today_wib <= v_exception.exception_due_date THEN
            v_exception_active := true;
        END IF;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'h45_followup_determinable', true,
        'code', 'OK', 'departure_month', v_batch.departure_month,
        'estimated_departure_date', v_batch.estimated_departure_date,
        'confirmed_departure_date', v_batch.confirmed_departure_date,
        'h45_trigger_date', v_h45_due_date,
        'h45_due_date', v_h45_due_date,
        'days_until_departure', v_days_until_departure,
        'h45_followup_triggered', v_days_until_departure <= 45,
        'payment_restriction_applies', (v_today_wib > v_h45_due_date AND NOT v_exception_active),
        'h45_exception_active', v_exception_active,
        'h45_exception_status', v_exception_status,
        'h45_exception_due_date', CASE WHEN v_exception.id IS NULL THEN NULL ELSE v_exception.exception_due_date END,
        'h45_exception_bound_confirmed_departure_date',
            CASE WHEN v_exception.id IS NULL THEN NULL ELSE v_exception.bound_confirmed_departure_date END
    );
END;
$function$;
$newdef$;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;

    IF v_definition IS NULL
       OR pg_catalog.strpos(v_definition, '''payment_restriction_applies'', false') = 0
       OR pg_catalog.strpos(v_definition, 'v_batch.confirmed_departure_date - 45') = 0
       OR v_before_security IS NOT TRUE
       OR NOT EXISTS (
            SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
            WHERE cfg = 'search_path=""'
       ) THEN
        RAISE EXCEPTION 'D-03a2: latest H-45 read-model source/security metadata mismatch';
    END IF;

    EXECUTE v_new_definition;

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03a2: H-45 read-model owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_h45_status$;

-- Submission-time enforcement only. The review RPC remains unchanged so proofs
-- timely submitted on/before H-45 can still be reviewed after the date passes.
DO $patch_departure_installment_submit$
DECLARE
    v_oid oid := 'public.kdj_submit_departure_installment(uuid,integer,text,text,text,bigint,text)'::regprocedure;
    v_definition text;
    v_before_owner oid;
    v_before_acl aclitem[];
    v_before_config text[];
    v_before_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
    v_new_definition constant text := $newdef$
CREATE OR REPLACE FUNCTION public.kdj_submit_departure_installment(
    p_pendaftar_id uuid,
    p_amount_idr integer,
    p_object_path text,
    p_original_filename text,
    p_mime_type text,
    p_size_bytes bigint,
    p_sha256 text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_order public.kdj_departure_orders%ROWTYPE;
    v_batch public.kdj_departure_batches%ROWTYPE;
    v_exception public.kdj_departure_h45_exceptions%ROWTYPE;
    v_has_pending boolean;
    v_next_no integer;
    v_inst public.kdj_departure_installments%ROWTYPE;
    v_today_wib date := (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date;
    v_h45_due_date date;
    v_exception_valid boolean := false;
BEGIN
    IF p_amount_idr IS NULL OR p_amount_idr <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_INSTALLMENT_AMOUNT';
    END IF;

    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE pendaftar_id = p_pendaftar_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;

    IF v_order.payment_status = 'PAID' OR v_order.remaining_amount_idr <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ORDER_ALREADY_FULLY_PAID';
    END IF;

    IF p_amount_idr > v_order.remaining_amount_idr THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INSTALLMENT_EXCEEDS_REMAINING_AMOUNT';
    END IF;

    IF v_order.departure_batch_id IS NOT NULL THEN
        SELECT * INTO v_batch
        FROM public.kdj_departure_batches
        WHERE id = v_order.departure_batch_id;

        IF FOUND AND v_batch.status = 'CONFIRMED'
           AND v_batch.confirmed_departure_date IS NOT NULL THEN
            v_h45_due_date := v_batch.confirmed_departure_date - 45;

            SELECT * INTO v_exception
            FROM public.kdj_departure_h45_exceptions
            WHERE order_id = v_order.id
              AND status = 'ACTIVE'
              AND bound_confirmed_departure_date = v_batch.confirmed_departure_date
            ORDER BY approved_at DESC
            LIMIT 1;

            v_exception_valid := FOUND
                AND v_today_wib <= v_exception.exception_due_date;

            IF v_today_wib > v_h45_due_date
               AND NOT v_exception_valid
               AND p_amount_idr <> v_order.remaining_amount_idr THEN
                RAISE EXCEPTION USING
                    ERRCODE = '22023',
                    MESSAGE = 'H45_FULL_PAYMENT_REQUIRED';
            END IF;
        END IF;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.kdj_departure_installments
        WHERE order_id = v_order.id AND status = 'PENDING_VERIFICATION'
    ) INTO v_has_pending;

    IF v_has_pending IS TRUE THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'HAS_PENDING_INSTALLMENT_UNDER_REVIEW';
    END IF;

    SELECT COALESCE(MAX(installment_no), 0) + 1
    INTO v_next_no
    FROM public.kdj_departure_installments
    WHERE order_id = v_order.id;

    INSERT INTO public.kdj_departure_installments (
        order_id, pendaftar_id, installment_no, amount_idr,
        object_path, original_filename, mime_type, size_bytes, sha256,
        status, submitted_at
    )
    VALUES (
        v_order.id, p_pendaftar_id, v_next_no, p_amount_idr,
        p_object_path, p_original_filename, p_mime_type, p_size_bytes, p_sha256,
        'PENDING_VERIFICATION', pg_catalog.now()
    )
    RETURNING * INTO v_inst;

    INSERT INTO public.kdj_departure_payment_events (
        order_id, installment_id, pendaftar_id, event_type,
        amount_idr, previous_paid_amount_idr, new_paid_amount_idr, remaining_amount_idr,
        actor_type, note
    )
    VALUES (
        v_order.id, v_inst.id, p_pendaftar_id, 'INSTALLMENT_SUBMITTED',
        p_amount_idr, v_order.paid_amount_idr, v_order.paid_amount_idr, v_order.remaining_amount_idr,
        'STUDENT', 'Pengajuan cicilan ke-' || v_next_no || ' sebesar Rp ' || p_amount_idr
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'installment', pg_catalog.to_jsonb(v_inst),
        'order', pg_catalog.to_jsonb(v_order)
    );
END;
$function$;
$newdef$;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;

    IF v_definition IS NULL
       OR pg_catalog.strpos(v_definition, 'HAS_PENDING_INSTALLMENT_UNDER_REVIEW') = 0
       OR pg_catalog.strpos(v_definition, 'INSTALLMENT_EXCEEDS_REMAINING_AMOUNT') = 0
       OR v_before_security IS NOT TRUE
       OR NOT EXISTS (
            SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
            WHERE cfg = 'search_path=""'
       ) THEN
        RAISE EXCEPTION 'D-03a2: installment submit source/security metadata mismatch';
    END IF;

    EXECUTE v_new_definition;

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03a2: installment submit owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_departure_installment_submit$;

-- Keep batch-date management Super Admin-only. Only an actual final-date change
-- invalidates exceptions bound to the previous confirmed date.
DO $patch_departure_batch_date_change$
DECLARE
    v_oid oid := 'public.kdj_admin_change_departure_batch_date(uuid,date,text,uuid)'::regprocedure;
    v_definition text;
    v_marker constant text := 'RETURNING * INTO v_batch;';
    v_replacement constant text := $replacement$
RETURNING * INTO v_batch;

    WITH invalidated AS (
        UPDATE public.kdj_departure_h45_exceptions AS exception
        SET status = 'INVALIDATED_BY_DATE_CHANGE',
            invalidated_at = pg_catalog.now()
        FROM public.kdj_departure_orders AS departure_order
        WHERE departure_order.id = exception.order_id
          AND departure_order.departure_batch_id = p_batch_id
          AND exception.status = 'ACTIVE'
          AND exception.bound_confirmed_departure_date = v_previous_date
        RETURNING exception.id, exception.order_id
    )
    INSERT INTO public.kdj_departure_payment_events (
        order_id, installment_id, pendaftar_id, event_type, actor_type,
        actor_admin_id, h45_exception_id, note
    )
    SELECT
        invalidated.order_id, NULL, departure_order.pendaftar_id,
        'H45_EXCEPTION_INVALIDATED_BY_DATE_CHANGE', 'ADMIN',
        v_admin.id, invalidated.id,
        'Exception H-45 perlu ditinjau ulang karena tanggal final batch berubah dari ' ||
        v_previous_date::text || ' menjadi ' || v_batch.confirmed_departure_date::text || '.'
    FROM invalidated
    JOIN public.kdj_departure_orders AS departure_order
      ON departure_order.id = invalidated.order_id;
$replacement$;
    v_before_owner oid;
    v_before_acl aclitem[];
    v_before_config text[];
    v_before_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;

    IF v_definition IS NULL
       OR pg_catalog.strpos(v_definition, 'v_previous_date := v_batch.confirmed_departure_date') = 0
       OR pg_catalog.strpos(v_definition, 'SET confirmed_departure_date = p_new_confirmed_departure_date') = 0
       OR pg_catalog.strpos(v_definition, 'role = ''Super Admin''') = 0
       OR v_before_security IS NOT TRUE
       OR NOT EXISTS (
            SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
            WHERE cfg = 'search_path=""'
       ) THEN
        RAISE EXCEPTION 'D-03a2: batch date-change source/security/role mismatch';
    END IF;

    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_marker, '')))
       / pg_catalog.length(v_marker) <> 1 THEN
        RAISE EXCEPTION 'D-03a2: batch date-change patch marker missing or ambiguous';
    END IF;

    v_definition := pg_catalog.replace(v_definition, v_marker, v_replacement);
    EXECUTE v_definition;

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03a2: batch date-change owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_departure_batch_date_change$;

REVOKE ALL ON FUNCTION public.kdj_admin_set_departure_h45_exception(uuid,date,text,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_revoke_departure_h45_exception(uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_set_departure_h45_exception(uuid,date,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_revoke_departure_h45_exception(uuid,text,uuid) TO service_role;

COMMIT;
