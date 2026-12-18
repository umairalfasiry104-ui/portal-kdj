BEGIN;

CREATE TABLE IF NOT EXISTS public.kdj_departure_h45_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id) ON DELETE RESTRICT,
  pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
  confirmed_departure_date date NOT NULL,
  original_h45_deadline date NOT NULL,
  approved_due_date date NOT NULL,
  special_schedule text NOT NULL CHECK (length(btrim(special_schedule)) BETWEEN 5 AND 1000),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 1000),
  status text NOT NULL DEFAULT 'APPROVED'
    CHECK (status IN ('APPROVED', 'SUPERSEDED', 'REVOKED')),
  approved_by uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
  approved_role text NOT NULL
    CHECK (approved_role IN ('Super Admin', 'Admin Keuangan')),
  approved_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kdj_departure_h45_exception_due_date_check
    CHECK (approved_due_date > original_h45_deadline AND approved_due_date < confirmed_departure_date)
);

CREATE UNIQUE INDEX IF NOT EXISTS kdj_departure_h45_one_approved_exception_idx
  ON public.kdj_departure_h45_exceptions(order_id)
  WHERE status = 'APPROVED';

CREATE INDEX IF NOT EXISTS kdj_departure_h45_exceptions_order_history_idx
  ON public.kdj_departure_h45_exceptions(order_id, approved_at DESC);

CREATE TABLE IF NOT EXISTS public.kdj_departure_h45_exception_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exception_id uuid REFERENCES public.kdj_departure_h45_exceptions(id) ON DELETE RESTRICT,
  order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id) ON DELETE RESTRICT,
  pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN ('APPROVED', 'SUPERSEDED', 'REVOKED')),
  actor_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  reason text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kdj_departure_h45_exception_events_order_idx
  ON public.kdj_departure_h45_exception_events(order_id, created_at DESC);

ALTER TABLE public.kdj_departure_h45_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_departure_h45_exception_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.kdj_departure_h45_exceptions
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.kdj_departure_h45_exception_events
  FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.kdj_departure_h45_exceptions
  FROM service_role;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.kdj_departure_h45_exception_events
  FROM service_role;
GRANT SELECT ON TABLE public.kdj_departure_h45_exceptions TO service_role;
GRANT SELECT ON TABLE public.kdj_departure_h45_exception_events TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_get_departure_payment_policy(
  p_order_id uuid
)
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
  v_today date := (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_days_until_departure integer;
  v_h45_deadline date;
  v_exception_exists boolean := false;
  v_has_confirmed_date boolean := false;
  v_full_balance_required boolean := false;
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

  IF v_order.departure_batch_id IS NOT NULL THEN
    SELECT * INTO v_batch
    FROM public.kdj_departure_batches
    WHERE id = v_order.departure_batch_id
      AND status = 'CONFIRMED'
      AND confirmed_departure_date IS NOT NULL;

    v_has_confirmed_date := FOUND;
  END IF;

  IF v_has_confirmed_date THEN
    v_days_until_departure := v_batch.confirmed_departure_date - v_today;
    v_h45_deadline := v_batch.confirmed_departure_date - 45;

    SELECT * INTO v_exception
    FROM public.kdj_departure_h45_exceptions
    WHERE order_id = v_order.id
      AND status = 'APPROVED'
    ORDER BY approved_at DESC
    LIMIT 1;

    v_exception_exists := FOUND;

    -- A special schedule permits partial installments only strictly before
    -- its approved due date. On the due date, the full outstanding balance
    -- must be submitted, consistent with H-45's normal settlement rule.
    v_full_balance_required :=
      v_days_until_departure <= 45
      AND (
        NOT v_exception_exists
        OR v_today >= v_exception.approved_due_date
      );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'confirmed_departure_date', CASE WHEN v_batch.id IS NULL THEN NULL ELSE v_batch.confirmed_departure_date END,
    'days_until_departure', v_days_until_departure,
    'h45_deadline', v_h45_deadline,
    'full_balance_required', v_full_balance_required,
    'required_payment_amount_idr', CASE WHEN v_full_balance_required THEN v_order.remaining_amount_idr ELSE NULL END,
    'remaining_amount_idr', v_order.remaining_amount_idr,
    'exception_active', v_exception_exists AND v_today <= v_exception.approved_due_date,
    'exception_expired', v_exception_exists AND v_today > v_exception.approved_due_date,
    'exception_due_date', CASE WHEN v_exception_exists THEN v_exception.approved_due_date ELSE NULL END,
    'exception_special_schedule', CASE WHEN v_exception_exists AND v_today <= v_exception.approved_due_date THEN v_exception.special_schedule ELSE NULL END,
    'exception_approved_at', CASE WHEN v_exception_exists THEN v_exception.approved_at ELSE NULL END,
    'policy_code', CASE
      WHEN v_batch.id IS NULL THEN 'FINAL_DEPARTURE_DATE_NOT_CONFIRMED'
      WHEN v_full_balance_required THEN 'FULL_BALANCE_REQUIRED'
      WHEN v_exception_exists AND v_today < v_exception.approved_due_date THEN 'APPROVED_SPECIAL_SCHEDULE'
      ELSE 'FLEXIBLE_INSTALLMENTS'
    END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_enforce_departure_h45_payment_policy()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_order public.kdj_departure_orders%ROWTYPE;
  v_batch public.kdj_departure_batches%ROWTYPE;
  v_exception public.kdj_departure_h45_exceptions%ROWTYPE;
  v_today date := (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_days_until_departure integer;
  v_exception_found boolean := false;
BEGIN
  SELECT * INTO v_order
  FROM public.kdj_departure_orders
  WHERE id = NEW.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
  END IF;

  IF NEW.pendaftar_id IS DISTINCT FROM v_order.pendaftar_id THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'INSTALLMENT_APPLICANT_ORDER_MISMATCH';
  END IF;

  IF NEW.amount_idr IS NULL OR NEW.amount_idr <= 0
     OR v_order.remaining_amount_idr <= 0
     OR NEW.amount_idr > v_order.remaining_amount_idr THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INSTALLMENT_EXCEEDS_REMAINING_AMOUNT';
  END IF;

  IF v_order.departure_batch_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_batch
  FROM public.kdj_departure_batches
  WHERE id = v_order.departure_batch_id
    AND status = 'CONFIRMED'
    AND confirmed_departure_date IS NOT NULL;

  IF NOT FOUND THEN
    -- H-45 is not calculated from a month-only or estimated date.
    RETURN NEW;
  END IF;

  v_days_until_departure := v_batch.confirmed_departure_date - v_today;
  IF v_days_until_departure > 45 THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_exception
  FROM public.kdj_departure_h45_exceptions
  WHERE order_id = v_order.id
    AND status = 'APPROVED'
  ORDER BY approved_at DESC
  LIMIT 1;

  v_exception_found := FOUND;

  IF v_exception_found AND v_today < v_exception.approved_due_date THEN
    RETURN NEW;
  END IF;

  IF NEW.amount_idr <> v_order.remaining_amount_idr THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      MESSAGE = 'H45_FULL_BALANCE_REQUIRED',
      DETAIL = 'After H-45, or after an approved exception due date, the submitted payment must equal the full outstanding package balance.';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_kdj_enforce_departure_h45_payment_policy
  ON public.kdj_departure_installments;
CREATE TRIGGER trg_kdj_enforce_departure_h45_payment_policy
  BEFORE INSERT OR UPDATE OF order_id, pendaftar_id, amount_idr
  ON public.kdj_departure_installments
  FOR EACH ROW
  EXECUTE FUNCTION public.kdj_enforce_departure_h45_payment_policy();

CREATE OR REPLACE FUNCTION public.kdj_admin_manage_departure_h45_exception(
  p_order_id uuid,
  p_actor_admin_id uuid,
  p_actor_session_version integer,
  p_action text,
  p_new_due_date date DEFAULT NULL,
  p_special_schedule text DEFAULT NULL,
  p_reason text DEFAULT NULL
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
  v_previous public.kdj_departure_h45_exceptions%ROWTYPE;
  v_exception public.kdj_departure_h45_exceptions%ROWTYPE;
  v_action text := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_action, '')));
  v_reason text := pg_catalog.btrim(COALESCE(p_reason, ''));
  v_schedule text := pg_catalog.btrim(COALESCE(p_special_schedule, ''));
  v_today date := (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_deadline date;
BEGIN
  IF p_order_id IS NULL OR p_actor_admin_id IS NULL
     OR p_actor_session_version IS NULL OR p_actor_session_version < 1
     OR v_action NOT IN ('APPROVE', 'REVOKE')
     OR pg_catalog.length(v_reason) NOT BETWEEN 5 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_H45_EXCEPTION_PAYLOAD';
  END IF;

  SELECT * INTO v_admin
  FROM public.admins
  WHERE id = p_actor_admin_id
    AND is_active IS TRUE
    AND disabled_at IS NULL
    AND session_version = p_actor_session_version
    AND role IN ('Super Admin', 'Admin Keuangan')
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'H45_EXCEPTION_APPROVAL_REQUIRES_FINANCE_OR_SUPER_ADMIN';
  END IF;

  IF v_admin.role = 'Admin Keuangan'
     AND EXISTS (
       SELECT 1
       FROM public.admin_permission_overrides
       WHERE admin_id = v_admin.id
         AND permission = 'pendaftar.finance.h45_exception.approve'
         AND is_allowed IS FALSE
     ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'H45_EXCEPTION_PERMISSION_DENIED';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_order_id::text, 45045)
  );

  SELECT * INTO v_order
  FROM public.kdj_departure_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
  END IF;

  SELECT * INTO v_batch
  FROM public.kdj_departure_batches
  WHERE id = v_order.departure_batch_id
    AND status = 'CONFIRMED'
    AND confirmed_departure_date IS NOT NULL
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CONFIRMED_DEPARTURE_DATE_REQUIRED_FOR_H45_EXCEPTION';
  END IF;

  v_deadline := v_batch.confirmed_departure_date - 45;

  SELECT * INTO v_previous
  FROM public.kdj_departure_h45_exceptions
  WHERE order_id = v_order.id
    AND status = 'APPROVED'
  ORDER BY approved_at DESC
  LIMIT 1
  FOR UPDATE;

  IF v_action = 'REVOKE' THEN
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'ACTIVE_H45_EXCEPTION_NOT_FOUND';
    END IF;

    UPDATE public.kdj_departure_h45_exceptions
    SET status = 'REVOKED', updated_at = pg_catalog.now()
    WHERE id = v_previous.id
    RETURNING * INTO v_previous;

    INSERT INTO public.kdj_departure_h45_exception_events (
      exception_id, order_id, pendaftar_id, event_type,
      actor_admin_id, actor_role, reason, details
    )
    VALUES (
      v_previous.id, v_order.id, v_order.pendaftar_id, 'REVOKED',
      v_admin.id, v_admin.role, v_reason,
      pg_catalog.jsonb_build_object('approved_due_date', v_previous.approved_due_date)
    );

    RETURN pg_catalog.jsonb_build_object(
      'success', true,
      'action', 'REVOKE',
      'exception', pg_catalog.to_jsonb(v_previous)
    );
  END IF;

  IF p_new_due_date IS NULL
     OR p_new_due_date <= v_deadline
     OR p_new_due_date >= v_batch.confirmed_departure_date
     OR p_new_due_date < v_today
     OR pg_catalog.length(v_schedule) NOT BETWEEN 5 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_H45_EXCEPTION_SCHEDULE';
  END IF;

  IF FOUND THEN
    UPDATE public.kdj_departure_h45_exceptions
    SET status = 'SUPERSEDED', updated_at = pg_catalog.now()
    WHERE id = v_previous.id;

    INSERT INTO public.kdj_departure_h45_exception_events (
      exception_id, order_id, pendaftar_id, event_type,
      actor_admin_id, actor_role, reason, details
    )
    VALUES (
      v_previous.id, v_order.id, v_order.pendaftar_id, 'SUPERSEDED',
      v_admin.id, v_admin.role, v_reason,
      pg_catalog.jsonb_build_object('new_approved_due_date', p_new_due_date)
    );
  END IF;

  INSERT INTO public.kdj_departure_h45_exceptions (
    order_id, pendaftar_id, confirmed_departure_date, original_h45_deadline,
    approved_due_date, special_schedule, reason, status, approved_by, approved_role
  )
  VALUES (
    v_order.id, v_order.pendaftar_id, v_batch.confirmed_departure_date, v_deadline,
    p_new_due_date, v_schedule, v_reason, 'APPROVED', v_admin.id, v_admin.role
  )
  RETURNING * INTO v_exception;

  INSERT INTO public.kdj_departure_h45_exception_events (
    exception_id, order_id, pendaftar_id, event_type,
    actor_admin_id, actor_role, reason, details
  )
  VALUES (
    v_exception.id, v_order.id, v_order.pendaftar_id, 'APPROVED',
    v_admin.id, v_admin.role, v_reason,
    pg_catalog.jsonb_build_object(
      'confirmed_departure_date', v_batch.confirmed_departure_date,
      'original_h45_deadline', v_deadline,
      'approved_due_date', p_new_due_date,
      'special_schedule', v_schedule
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'action', 'APPROVE',
    'exception', pg_catalog.to_jsonb(v_exception)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_get_departure_payment_policy(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_enforce_departure_h45_payment_policy()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_manage_departure_h45_exception(uuid, uuid, integer, text, date, text, text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_get_departure_payment_policy(uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_manage_departure_h45_exception(uuid, uuid, integer, text, date, text, text)
  TO service_role;

COMMIT;