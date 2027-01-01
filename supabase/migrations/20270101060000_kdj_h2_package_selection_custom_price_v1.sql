-- H2 package selection, referral rule snapshots, and per-applicant General pricing.
-- Additive and backward-compatible: legacy referral and invoice columns remain available.
BEGIN;

ALTER TABLE public.referral_codes
  ADD COLUMN IF NOT EXISTS target_scope text,
  ADD COLUMN IF NOT EXISTS registration_discount_type text,
  ADD COLUMN IF NOT EXISTS registration_discount_value numeric(12,2),
  ADD COLUMN IF NOT EXISTS departure_discount_type text,
  ADD COLUMN IF NOT EXISTS departure_discount_value numeric(12,2),
  ADD COLUMN IF NOT EXISTS departure_discount_apply_to text;

-- Precise legacy conversion: a legacy Platinum amount is never widened to ALL.
UPDATE public.referral_codes
SET registration_discount_type = COALESCE(registration_discount_type, 'FIXED'),
    registration_discount_value = COALESCE(registration_discount_value, registration_discount_amount_idr),
    departure_discount_type = COALESCE(departure_discount_type, 'FIXED'),
    departure_discount_value = COALESCE(departure_discount_value, platinum_extra_discount_amount_idr),
    departure_discount_apply_to = COALESCE(
      departure_discount_apply_to,
      CASE WHEN platinum_extra_discount_amount_idr > 0 THEN 'PLATINUM_ONLY' ELSE 'ALL' END
    ),
    target_scope = COALESCE(
      target_scope,
      CASE
        WHEN registration_discount_amount_idr > 0 AND platinum_extra_discount_amount_idr > 0 THEN 'BOTH'
        WHEN platinum_extra_discount_amount_idr > 0 THEN 'DEPARTURE_ONLY'
        ELSE 'REGISTRATION_ONLY'
      END
    )
WHERE target_scope IS NULL OR registration_discount_type IS NULL
   OR registration_discount_value IS NULL OR departure_discount_type IS NULL
   OR departure_discount_value IS NULL OR departure_discount_apply_to IS NULL;

ALTER TABLE public.referral_codes
  ALTER COLUMN target_scope SET DEFAULT 'BOTH',
  ALTER COLUMN target_scope SET NOT NULL,
  ALTER COLUMN registration_discount_type SET DEFAULT 'FIXED',
  ALTER COLUMN registration_discount_type SET NOT NULL,
  ALTER COLUMN registration_discount_value SET DEFAULT 500000,
  ALTER COLUMN registration_discount_value SET NOT NULL,
  ALTER COLUMN departure_discount_type SET DEFAULT 'FIXED',
  ALTER COLUMN departure_discount_type SET NOT NULL,
  ALTER COLUMN departure_discount_value SET DEFAULT 2000000,
  ALTER COLUMN departure_discount_value SET NOT NULL,
  ALTER COLUMN departure_discount_apply_to SET DEFAULT 'PLATINUM_ONLY',
  ALTER COLUMN departure_discount_apply_to SET NOT NULL;

DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.referral_codes'::regclass AND conname = 'kdj_referral_target_scope_check') THEN
    ALTER TABLE public.referral_codes ADD CONSTRAINT kdj_referral_target_scope_check
      CHECK (target_scope IN ('REGISTRATION_ONLY', 'DEPARTURE_ONLY', 'BOTH'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.referral_codes'::regclass AND conname = 'kdj_referral_registration_discount_type_check') THEN
    ALTER TABLE public.referral_codes ADD CONSTRAINT kdj_referral_registration_discount_type_check
      CHECK (registration_discount_type IN ('FIXED', 'PERCENT'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.referral_codes'::regclass AND conname = 'kdj_referral_registration_discount_value_check') THEN
    ALTER TABLE public.referral_codes ADD CONSTRAINT kdj_referral_registration_discount_value_check
      CHECK (registration_discount_value >= 0 AND (registration_discount_type <> 'PERCENT' OR registration_discount_value <= 100));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.referral_codes'::regclass AND conname = 'kdj_referral_departure_discount_type_check') THEN
    ALTER TABLE public.referral_codes ADD CONSTRAINT kdj_referral_departure_discount_type_check
      CHECK (departure_discount_type IN ('FIXED', 'PERCENT'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.referral_codes'::regclass AND conname = 'kdj_referral_departure_discount_value_check') THEN
    ALTER TABLE public.referral_codes ADD CONSTRAINT kdj_referral_departure_discount_value_check
      CHECK (departure_discount_value >= 0 AND (departure_discount_type <> 'PERCENT' OR departure_discount_value <= 100));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.referral_codes'::regclass AND conname = 'kdj_referral_departure_discount_apply_to_check') THEN
    ALTER TABLE public.referral_codes ADD CONSTRAINT kdj_referral_departure_discount_apply_to_check
      CHECK (departure_discount_apply_to IN ('ALL', 'PLATINUM_ONLY'));
  END IF;
END;
$constraints$;

-- Preserve old app writes while the migration is applied before the app merge.
CREATE OR REPLACE FUNCTION public.kdj_sync_legacy_referral_configuration()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.registration_discount_type := 'FIXED';
    NEW.registration_discount_value := NEW.registration_discount_amount_idr;
    NEW.departure_discount_type := 'FIXED';
    NEW.departure_discount_value := NEW.platinum_extra_discount_amount_idr;
    NEW.departure_discount_apply_to := CASE
      WHEN NEW.platinum_extra_discount_amount_idr > 0 THEN 'PLATINUM_ONLY' ELSE 'ALL' END;
    NEW.target_scope := CASE
      WHEN NEW.registration_discount_amount_idr > 0 AND NEW.platinum_extra_discount_amount_idr > 0 THEN 'BOTH'
      WHEN NEW.platinum_extra_discount_amount_idr > 0 THEN 'DEPARTURE_ONLY'
      ELSE 'REGISTRATION_ONLY' END;
  ELSE
    IF NEW.registration_discount_amount_idr IS DISTINCT FROM OLD.registration_discount_amount_idr
       AND NEW.registration_discount_type IS NOT DISTINCT FROM OLD.registration_discount_type
       AND NEW.registration_discount_value IS NOT DISTINCT FROM OLD.registration_discount_value THEN
      NEW.registration_discount_type := 'FIXED';
      NEW.registration_discount_value := NEW.registration_discount_amount_idr;
    END IF;
    IF NEW.platinum_extra_discount_amount_idr IS DISTINCT FROM OLD.platinum_extra_discount_amount_idr
       AND NEW.departure_discount_type IS NOT DISTINCT FROM OLD.departure_discount_type
       AND NEW.departure_discount_value IS NOT DISTINCT FROM OLD.departure_discount_value THEN
      NEW.departure_discount_type := 'FIXED';
      NEW.departure_discount_value := NEW.platinum_extra_discount_amount_idr;
      NEW.departure_discount_apply_to := CASE
        WHEN NEW.platinum_extra_discount_amount_idr > 0 THEN 'PLATINUM_ONLY' ELSE 'ALL' END;
    END IF;
    IF (NEW.registration_discount_amount_idr IS DISTINCT FROM OLD.registration_discount_amount_idr
       OR NEW.platinum_extra_discount_amount_idr IS DISTINCT FROM OLD.platinum_extra_discount_amount_idr)
       AND NEW.target_scope IS NOT DISTINCT FROM OLD.target_scope
       AND NEW.registration_discount_type IS NOT DISTINCT FROM OLD.registration_discount_type
       AND NEW.registration_discount_value IS NOT DISTINCT FROM OLD.registration_discount_value
       AND NEW.departure_discount_type IS NOT DISTINCT FROM OLD.departure_discount_type
       AND NEW.departure_discount_value IS NOT DISTINCT FROM OLD.departure_discount_value
       AND NEW.departure_discount_apply_to IS NOT DISTINCT FROM OLD.departure_discount_apply_to THEN
      NEW.target_scope := CASE
        WHEN NEW.registration_discount_amount_idr > 0 AND NEW.platinum_extra_discount_amount_idr > 0 THEN 'BOTH'
        WHEN NEW.platinum_extra_discount_amount_idr > 0 THEN 'DEPARTURE_ONLY'
        ELSE 'REGISTRATION_ONLY' END;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_kdj_sync_legacy_referral_configuration ON public.referral_codes;
CREATE TRIGGER trg_kdj_sync_legacy_referral_configuration
BEFORE INSERT OR UPDATE OF registration_discount_amount_idr, platinum_extra_discount_amount_idr
ON public.referral_codes
FOR EACH ROW EXECUTE FUNCTION public.kdj_sync_legacy_referral_configuration();

ALTER TABLE public.kdj_departure_orders
  ALTER COLUMN package_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS package_kind text NOT NULL DEFAULT 'REGULAR',
  ADD COLUMN IF NOT EXISTS package_name_snapshot text;

UPDATE public.kdj_departure_orders
SET package_name_snapshot = package_name
WHERE package_name_snapshot IS NULL;

DO $order_constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.kdj_departure_orders'::regclass AND conname = 'kdj_departure_order_package_kind_check') THEN
    ALTER TABLE public.kdj_departure_orders ADD CONSTRAINT kdj_departure_order_package_kind_check
      CHECK (
        (package_kind = 'REGULAR' AND package_id IS NOT NULL)
        OR (package_kind = 'JURUSAN_UMUM' AND package_id IS NULL)
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'public.kdj_departure_orders'::regclass AND conname = 'kdj_departure_order_package_name_snapshot_check') THEN
    ALTER TABLE public.kdj_departure_orders ADD CONSTRAINT kdj_departure_order_package_name_snapshot_check
      CHECK (NULLIF(pg_catalog.btrim(COALESCE(package_name_snapshot, package_name)), '') IS NOT NULL);
  END IF;
END;
$order_constraints$;

CREATE TABLE IF NOT EXISTS public.kdj_departure_package_selections (
  pendaftar_id uuid PRIMARY KEY REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
  selection_kind text NOT NULL CHECK (selection_kind IN ('REGULAR', 'JURUSAN_UMUM')),
  package_id text REFERENCES public.kdj_departure_packages(id) ON DELETE RESTRICT,
  campus_snapshot text NOT NULL,
  major_snapshot text,
  package_name_snapshot text NOT NULL,
  base_amount_idr integer CHECK (base_amount_idr IS NULL OR base_amount_idr > 0),
  custom_price_idr integer CHECK (custom_price_idr IS NULL OR custom_price_idr > 0),
  custom_price_set_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
  custom_price_set_at timestamptz,
  departure_discount_amount_idr integer NOT NULL DEFAULT 0 CHECK (departure_discount_amount_idr >= 0),
  net_amount_idr integer CHECK (net_amount_idr IS NULL OR net_amount_idr > 0),
  referral_code_id uuid REFERENCES public.referral_codes(id) ON DELETE RESTRICT,
  referral_code_snapshot text,
  referral_target_scope_snapshot text CHECK (referral_target_scope_snapshot IS NULL OR referral_target_scope_snapshot IN ('REGISTRATION_ONLY', 'DEPARTURE_ONLY', 'BOTH')),
  referral_discount_type_snapshot text CHECK (referral_discount_type_snapshot IS NULL OR referral_discount_type_snapshot IN ('FIXED', 'PERCENT')),
  referral_discount_value_snapshot numeric(12,2) CHECK (referral_discount_value_snapshot IS NULL OR referral_discount_value_snapshot >= 0),
  referral_discount_apply_to_snapshot text CHECK (referral_discount_apply_to_snapshot IS NULL OR referral_discount_apply_to_snapshot IN ('ALL', 'PLATINUM_ONLY')),
  registration_discount_amount_snapshot_idr integer NOT NULL DEFAULT 0 CHECK (registration_discount_amount_snapshot_idr >= 0),
  selected_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT kdj_departure_selection_kind_package_check CHECK (
    (selection_kind = 'REGULAR' AND package_id IS NOT NULL AND base_amount_idr > 0 AND custom_price_idr IS NULL)
    OR (selection_kind = 'JURUSAN_UMUM' AND package_id IS NULL AND base_amount_idr IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.kdj_departure_package_price_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
  previous_custom_price_idr integer CHECK (previous_custom_price_idr IS NULL OR previous_custom_price_idr > 0),
  new_custom_price_idr integer NOT NULL CHECK (new_custom_price_idr > 0),
  actor_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.kdj_departure_package_selections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_departure_package_price_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_departure_package_selections FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.kdj_departure_package_price_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.kdj_departure_package_selections TO service_role;
GRANT SELECT ON TABLE public.kdj_departure_package_price_events TO service_role;

REVOKE ALL ON FUNCTION public.kdj_sync_legacy_referral_configuration() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_sync_legacy_referral_configuration() TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_update_referral_code_scopes(
  p_code_id uuid,
  p_target_scope text,
  p_registration_discount_type text,
  p_registration_discount_value numeric,
  p_departure_discount_type text,
  p_departure_discount_value numeric,
  p_departure_discount_apply_to text,
  p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_role text;
  v_before jsonb;
  v_after jsonb;
  v_registration_legacy integer;
  v_platinum_legacy integer;
BEGIN
  SELECT role INTO v_role
  FROM public.admins
  WHERE id = p_actor_admin_id AND is_active IS TRUE AND disabled_at IS NULL;
  IF v_role IS DISTINCT FROM 'Super Admin' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'REFERRAL_CODE_SUPER_ADMIN_REQUIRED';
  END IF;
  IF p_target_scope IS NULL OR p_target_scope NOT IN ('REGISTRATION_ONLY', 'DEPARTURE_ONLY', 'BOTH')
     OR p_registration_discount_type IS NULL OR p_registration_discount_type NOT IN ('FIXED', 'PERCENT')
     OR p_departure_discount_type IS NULL OR p_departure_discount_type NOT IN ('FIXED', 'PERCENT')
     OR p_departure_discount_apply_to IS NULL OR p_departure_discount_apply_to NOT IN ('ALL', 'PLATINUM_ONLY')
     OR p_registration_discount_value IS NULL OR p_registration_discount_value < 0
     OR p_departure_discount_value IS NULL OR p_departure_discount_value < 0
     OR (p_registration_discount_type = 'PERCENT' AND p_registration_discount_value > 100)
     OR (p_departure_discount_type = 'PERCENT' AND p_departure_discount_value > 100)
     OR (p_registration_discount_type = 'FIXED' AND p_registration_discount_value <> pg_catalog.trunc(p_registration_discount_value))
     OR (p_departure_discount_type = 'FIXED' AND p_departure_discount_value <> pg_catalog.trunc(p_departure_discount_value)) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_REFERRAL_DISCOUNT_CONFIGURATION';
  END IF;

  v_registration_legacy := CASE
    WHEN p_target_scope IN ('REGISTRATION_ONLY', 'BOTH') THEN
      CASE WHEN p_registration_discount_type = 'PERCENT'
        THEN pg_catalog.round(2000000 * p_registration_discount_value / 100)::integer
        ELSE pg_catalog.round(p_registration_discount_value)::integer END
    ELSE 0 END;
  v_registration_legacy := LEAST(v_registration_legacy, 1999999);
  v_platinum_legacy := CASE
    WHEN p_target_scope IN ('DEPARTURE_ONLY', 'BOTH')
      AND p_departure_discount_apply_to = 'PLATINUM_ONLY'
      AND p_departure_discount_type = 'FIXED'
      THEN pg_catalog.round(p_departure_discount_value)::integer
    ELSE 0 END;

  SELECT pg_catalog.to_jsonb(r) INTO v_before FROM public.referral_codes AS r WHERE r.id = p_code_id FOR UPDATE;
  IF v_before IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REFERRAL_CODE_NOT_FOUND';
  END IF;

  UPDATE public.referral_codes
  SET target_scope = p_target_scope,
      registration_discount_type = p_registration_discount_type,
      registration_discount_value = p_registration_discount_value,
      departure_discount_type = p_departure_discount_type,
      departure_discount_value = p_departure_discount_value,
      departure_discount_apply_to = p_departure_discount_apply_to,
      registration_discount_amount_idr = v_registration_legacy,
      platinum_extra_discount_amount_idr = v_platinum_legacy,
      updated_by_admin_id = p_actor_admin_id,
      updated_at = pg_catalog.now()
  WHERE id = p_code_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REFERRAL_CODE_NOT_FOUND';
  END IF;
  SELECT pg_catalog.to_jsonb(r) INTO v_after FROM public.referral_codes AS r WHERE r.id = p_code_id;
  INSERT INTO public.kdj_referral_code_events (referral_code_id, actor_admin_id, event_type, reason, previous_snapshot, new_snapshot)
  VALUES (p_code_id, p_actor_admin_id, 'UPDATED', 'Perubahan target dan aturan diskon referral.', v_before, v_after);
  RETURN pg_catalog.jsonb_build_object('success', true, 'id', p_code_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_update_referral_code_scopes(uuid,text,text,numeric,text,numeric,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_update_referral_code_scopes(uuid,text,text,numeric,text,numeric,text,uuid) TO service_role;

-- Percentage and scope configuration is snapshotted by the H2 selection RPC.
-- Registration invoices retain the historical positive-invoice floor.
DO $patch_registration_referral_scope$
DECLARE
  v_oid oid := 'public.kdj_start_registration_payment(uuid,text)'::regprocedure;
  v_definition text;
  v_old text := $old$        v_registration_discount_idr := v_referral.registration_discount_amount_idr;
        v_platinum_extra_discount_idr := v_referral.platinum_extra_discount_amount_idr;$old$;
  v_new text := $new$        IF v_referral.target_scope IN ('REGISTRATION_ONLY', 'BOTH') THEN
            v_registration_discount_idr := CASE
                WHEN v_referral.registration_discount_type = 'PERCENT'
                    THEN LEAST(pg_catalog.round(v_base_amount_idr * v_referral.registration_discount_value / 100)::integer, v_base_amount_idr - 1)
                ELSE pg_catalog.round(v_referral.registration_discount_value)::integer
            END;
        ELSE
            v_registration_discount_idr := 0;
        END IF;
        IF v_referral.target_scope IN ('DEPARTURE_ONLY', 'BOTH')
           AND v_referral.departure_discount_apply_to = 'PLATINUM_ONLY'
           AND v_referral.departure_discount_type = 'FIXED' THEN
            v_platinum_extra_discount_idr := pg_catalog.round(v_referral.departure_discount_value)::integer;
        ELSE
            v_platinum_extra_discount_idr := 0;
        END IF;$new$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  v_definition := pg_catalog.replace(pg_catalog.replace(v_definition, E'\r\n', E'\n'), E'\r', E'\n');
  v_old := pg_catalog.replace(pg_catalog.replace(v_old, E'\r\n', E'\n'), E'\r', E'\n');
  v_new := pg_catalog.replace(pg_catalog.replace(v_new, E'\r\n', E'\n'), E'\r', E'\n');
  IF v_definition IS NULL OR pg_catalog.strpos(v_definition, v_old) = 0 THEN
    IF pg_catalog.strpos(COALESCE(v_definition, ''), v_new) = 0 THEN
      RAISE EXCEPTION 'H2 migration: registration referral source anchor changed';
    END IF;
  ELSE
    v_definition := pg_catalog.replace(v_definition, v_old, v_new);
    EXECUTE v_definition;
  END IF;
END;
$patch_registration_referral_scope$;

CREATE OR REPLACE FUNCTION public.kdj_student_save_h2_package_selection(
  p_pendaftar_id uuid,
  p_selection_kind text,
  p_package_id text DEFAULT NULL,
  p_referral_code text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_student public.pendaftar%ROWTYPE;
  v_package public.kdj_departure_packages%ROWTYPE;
  v_referral public.referral_codes%ROWTYPE;
  v_payment public.kdj_registration_payments%ROWTYPE;
  v_existing public.kdj_departure_package_selections%ROWTYPE;
  v_order public.kdj_departure_orders%ROWTYPE;
  v_referral_id uuid;
  v_code text;
  v_base integer;
  v_discount integer := 0;
  v_net integer;
  v_redeemed boolean := false;
  v_locked boolean := false;
BEGIN
  IF p_pendaftar_id IS NULL OR p_selection_kind NOT IN ('REGULAR', 'JURUSAN_UMUM') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_H2_PACKAGE_SELECTION';
  END IF;

  SELECT * INTO v_student FROM public.pendaftar WHERE id = p_pendaftar_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND'; END IF;
  IF NULLIF(pg_catalog.btrim(v_student.pilihan_kampus), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'H2_CAMPUS_REQUIRED';
  END IF;

  SELECT * INTO v_payment
  FROM public.kdj_registration_payments
  WHERE pendaftar_id = p_pendaftar_id
  FOR UPDATE;
  v_redeemed := FOUND AND v_payment.referral_code_id IS NOT NULL;
  SELECT * INTO v_existing FROM public.kdj_departure_package_selections WHERE pendaftar_id = p_pendaftar_id;
  IF v_redeemed AND p_referral_code IS NOT NULL
     AND pg_catalog.upper(pg_catalog.btrim(p_referral_code)) IS DISTINCT FROM v_payment.referral_code_snapshot THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_SNAPSHOT_ALREADY_LOCKED';
  END IF;

  IF p_selection_kind = 'JURUSAN_UMUM' THEN
    IF pg_catalog.lower(pg_catalog.btrim(COALESCE(v_student.pilihan_jurusan, ''))) <> 'umum'
       OR v_student.pilihan_kampus = 'Markaz Lughah (WISE University)'
       OR p_package_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'JURUSAN_UMUM_SELECTION_NOT_ALLOWED';
    END IF;
    v_base := NULL;
  ELSE
    IF pg_catalog.lower(pg_catalog.btrim(COALESCE(v_student.pilihan_jurusan, ''))) = 'umum'
       OR (v_student.pilihan_kampus <> 'Markaz Lughah (WISE University)'
           AND NULLIF(pg_catalog.btrim(v_student.pilihan_jurusan), '') IS NULL)
       OR p_package_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'H2_MAJOR_AND_PACKAGE_REQUIRED';
    END IF;
    SELECT * INTO v_package
    FROM public.kdj_departure_packages
    WHERE id = p_package_id AND is_active IS TRUE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_FOUND_OR_INACTIVE'; END IF;
    IF NOT public.kdj_is_departure_package_eligible(p_package_id, v_student.pilihan_kampus, NULLIF(pg_catalog.btrim(v_student.pilihan_jurusan), '')) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR';
    END IF;
    v_base := v_package.base_price_idr;
  END IF;

  IF v_redeemed THEN
    v_referral_id := v_payment.referral_code_id;
    v_code := v_payment.referral_code_snapshot;
    SELECT * INTO v_referral FROM public.referral_codes WHERE id = v_referral_id;
    IF v_existing.referral_code_id = v_referral_id THEN
      v_referral.target_scope := v_existing.referral_target_scope_snapshot;
      v_referral.departure_discount_type := v_existing.referral_discount_type_snapshot;
      v_referral.departure_discount_value := v_existing.referral_discount_value_snapshot;
      v_referral.departure_discount_apply_to := v_existing.referral_discount_apply_to_snapshot;
    END IF;
  ELSIF v_existing.referral_code_id IS NOT NULL
     AND (NULLIF(pg_catalog.btrim(p_referral_code), '') IS NULL
          OR pg_catalog.upper(pg_catalog.btrim(p_referral_code)) = v_existing.referral_code_snapshot) THEN
    v_referral_id := v_existing.referral_code_id;
    v_code := v_existing.referral_code_snapshot;
    SELECT * INTO v_referral FROM public.referral_codes WHERE id = v_referral_id FOR UPDATE;
    v_referral.target_scope := v_existing.referral_target_scope_snapshot;
    v_referral.departure_discount_type := v_existing.referral_discount_type_snapshot;
    v_referral.departure_discount_value := v_existing.referral_discount_value_snapshot;
    v_referral.departure_discount_apply_to := v_existing.referral_discount_apply_to_snapshot;
  ELSIF NULLIF(pg_catalog.btrim(p_referral_code), '') IS NOT NULL THEN
    v_code := pg_catalog.upper(pg_catalog.btrim(p_referral_code));
    SELECT * INTO v_referral FROM public.referral_codes
    WHERE code = v_code FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_INVALID'; END IF;
    IF v_referral.is_active IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_INACTIVE'; END IF;
    IF (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date < v_referral.valid_from
       OR (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date > v_referral.valid_until THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_EXPIRED';
    END IF;
    IF v_referral.quota_limit IS NOT NULL AND v_referral.quota_used >= v_referral.quota_limit THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_QUOTA_EXHAUSTED';
    END IF;
    v_referral_id := v_referral.id;
  END IF;

  SELECT * INTO v_order FROM public.kdj_departure_orders
  WHERE pendaftar_id = p_pendaftar_id AND order_lifecycle_status = 'ACTIVE'
  FOR UPDATE;
  IF FOUND THEN
    SELECT EXISTS (
      SELECT 1 FROM public.kdj_financial_documents d
      WHERE d.departure_order_id = v_order.id AND d.document_type = 'INVOICE'
    ) OR EXISTS (
      SELECT 1 FROM public.kdj_departure_installments i WHERE i.order_id = v_order.id
    ) OR v_order.is_locked OR v_order.paid_amount_idr > 0 INTO v_locked;
    IF v_locked THEN
      IF v_existing.pendaftar_id IS NOT NULL
         AND v_existing.selection_kind = p_selection_kind
         AND v_existing.package_id IS NOT DISTINCT FROM p_package_id THEN
        RETURN pg_catalog.jsonb_build_object('success', true, 'locked', true, 'selection', pg_catalog.to_jsonb(v_existing));
      END IF;
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_SELECTION_LOCKED';
    END IF;
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ACTIVE_DEPARTURE_ORDER_ALREADY_EXISTS';
  END IF;

  IF v_referral_id IS NOT NULL THEN
    IF v_referral.id IS NULL THEN
      SELECT * INTO v_referral FROM public.referral_codes WHERE id = v_referral_id;
    END IF;
    IF v_referral.target_scope IN ('DEPARTURE_ONLY', 'BOTH')
       AND (v_referral.departure_discount_apply_to = 'ALL' OR v_package.is_platinum IS TRUE) THEN
      IF p_selection_kind = 'REGULAR' THEN
        v_discount := CASE
          WHEN v_referral.departure_discount_type = 'PERCENT'
            THEN pg_catalog.round(v_base * v_referral.departure_discount_value / 100)::integer
          ELSE pg_catalog.round(v_referral.departure_discount_value)::integer END;
      END IF;
    END IF;
  END IF;

  IF p_selection_kind = 'REGULAR' THEN
    IF v_referral.departure_discount_type = 'PERCENT' AND v_referral.departure_discount_value = 100 THEN
      v_discount := v_base - 1;
    END IF;
    IF v_discount >= v_base THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID';
    END IF;
    v_net := v_base - v_discount;
  ELSE
    v_net := NULL;
  END IF;

  INSERT INTO public.kdj_departure_package_selections (
    pendaftar_id, selection_kind, package_id, campus_snapshot, major_snapshot,
    package_name_snapshot, base_amount_idr, custom_price_idr,
    departure_discount_amount_idr, net_amount_idr, referral_code_id,
    referral_code_snapshot, referral_target_scope_snapshot,
    referral_discount_type_snapshot, referral_discount_value_snapshot,
    referral_discount_apply_to_snapshot, registration_discount_amount_snapshot_idr,
    selected_at, updated_at
  )
  VALUES (
    p_pendaftar_id, p_selection_kind, p_package_id, v_student.pilihan_kampus,
    NULLIF(pg_catalog.btrim(v_student.pilihan_jurusan), ''),
    CASE WHEN p_selection_kind = 'JURUSAN_UMUM' THEN 'Paket Khusus Jurusan Umum' ELSE v_package.name END,
    v_base, NULL, v_discount, v_net, v_referral_id, v_code,
    v_referral.target_scope, v_referral.departure_discount_type,
    v_referral.departure_discount_value, v_referral.departure_discount_apply_to,
    CASE WHEN v_existing.referral_code_id = v_referral_id THEN v_existing.registration_discount_amount_snapshot_idr
      WHEN v_referral.target_scope IN ('REGISTRATION_ONLY', 'BOTH') THEN
        CASE WHEN v_referral.registration_discount_type = 'PERCENT'
          THEN LEAST(pg_catalog.round(2000000 * v_referral.registration_discount_value / 100)::integer, 1999999)
          ELSE pg_catalog.round(v_referral.registration_discount_value)::integer END
      ELSE 0 END,
    pg_catalog.now(), pg_catalog.now()
  )
  ON CONFLICT (pendaftar_id) DO UPDATE SET
    selection_kind = EXCLUDED.selection_kind,
    package_id = EXCLUDED.package_id,
    campus_snapshot = EXCLUDED.campus_snapshot,
    major_snapshot = EXCLUDED.major_snapshot,
    package_name_snapshot = EXCLUDED.package_name_snapshot,
    base_amount_idr = EXCLUDED.base_amount_idr,
    custom_price_idr = CASE WHEN kdj_departure_package_selections.selection_kind = 'JURUSAN_UMUM' AND EXCLUDED.selection_kind = 'JURUSAN_UMUM' THEN kdj_departure_package_selections.custom_price_idr ELSE NULL END,
    custom_price_set_by_admin_id = CASE WHEN kdj_departure_package_selections.selection_kind = 'JURUSAN_UMUM' AND EXCLUDED.selection_kind = 'JURUSAN_UMUM' THEN kdj_departure_package_selections.custom_price_set_by_admin_id ELSE NULL END,
    custom_price_set_at = CASE WHEN kdj_departure_package_selections.selection_kind = 'JURUSAN_UMUM' AND EXCLUDED.selection_kind = 'JURUSAN_UMUM' THEN kdj_departure_package_selections.custom_price_set_at ELSE NULL END,
    departure_discount_amount_idr = CASE WHEN kdj_departure_package_selections.selection_kind = 'JURUSAN_UMUM' AND EXCLUDED.selection_kind = 'JURUSAN_UMUM' AND kdj_departure_package_selections.custom_price_idr IS NOT NULL THEN
      CASE WHEN EXCLUDED.referral_target_scope_snapshot IN ('DEPARTURE_ONLY', 'BOTH') AND EXCLUDED.referral_discount_apply_to_snapshot = 'ALL' THEN
        LEAST(CASE WHEN EXCLUDED.referral_discount_type_snapshot = 'PERCENT' THEN pg_catalog.round(kdj_departure_package_selections.custom_price_idr * EXCLUDED.referral_discount_value_snapshot / 100)::integer ELSE pg_catalog.round(EXCLUDED.referral_discount_value_snapshot)::integer END, kdj_departure_package_selections.custom_price_idr - 1)
      ELSE 0 END
      ELSE EXCLUDED.departure_discount_amount_idr END,
    net_amount_idr = CASE WHEN kdj_departure_package_selections.selection_kind = 'JURUSAN_UMUM' AND EXCLUDED.selection_kind = 'JURUSAN_UMUM' AND kdj_departure_package_selections.custom_price_idr IS NOT NULL THEN
      kdj_departure_package_selections.custom_price_idr - CASE WHEN EXCLUDED.referral_target_scope_snapshot IN ('DEPARTURE_ONLY', 'BOTH') AND EXCLUDED.referral_discount_apply_to_snapshot = 'ALL' THEN
        LEAST(CASE WHEN EXCLUDED.referral_discount_type_snapshot = 'PERCENT' THEN pg_catalog.round(kdj_departure_package_selections.custom_price_idr * EXCLUDED.referral_discount_value_snapshot / 100)::integer ELSE pg_catalog.round(EXCLUDED.referral_discount_value_snapshot)::integer END, kdj_departure_package_selections.custom_price_idr - 1)
      ELSE 0 END
      ELSE EXCLUDED.net_amount_idr END,
    referral_code_id = EXCLUDED.referral_code_id,
    referral_code_snapshot = EXCLUDED.referral_code_snapshot,
    referral_target_scope_snapshot = EXCLUDED.referral_target_scope_snapshot,
    referral_discount_type_snapshot = EXCLUDED.referral_discount_type_snapshot,
    referral_discount_value_snapshot = EXCLUDED.referral_discount_value_snapshot,
    referral_discount_apply_to_snapshot = EXCLUDED.referral_discount_apply_to_snapshot,
    registration_discount_amount_snapshot_idr = EXCLUDED.registration_discount_amount_snapshot_idr,
    updated_at = pg_catalog.now()
  RETURNING * INTO v_existing;

  RETURN pg_catalog.jsonb_build_object('success', true, 'locked', false, 'selection', pg_catalog.to_jsonb(v_existing));
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_student_save_h2_package_selection(uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_student_save_h2_package_selection(uuid,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_maybe_issue_departure_package_invoice(p_pendaftar_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_student public.pendaftar%ROWTYPE;
  v_payment public.kdj_registration_payments%ROWTYPE;
  v_selection public.kdj_departure_package_selections%ROWTYPE;
  v_order public.kdj_departure_orders%ROWTYPE;
  v_invoice_exists boolean;
  v_required_types text[];
  v_required_type text;
  v_doc_status text;
  v_base integer;
  v_discount integer;
  v_total integer;
  v_event_id uuid;
BEGIN
  IF p_pendaftar_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PENDAFTAR_ID';
  END IF;
  SELECT * INTO v_student FROM public.pendaftar WHERE id = p_pendaftar_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND'; END IF;
  IF v_student.status_pendaftaran IS DISTINCT FROM 'Approved' THEN
    RETURN pg_catalog.jsonb_build_object('success', true, 'issued', false, 'blocked_reason', 'APPLICATION_NOT_APPROVED');
  END IF;

  SELECT * INTO v_payment FROM public.kdj_registration_payments
  WHERE pendaftar_id = p_pendaftar_id FOR UPDATE;
  IF NOT FOUND OR v_payment.status IS DISTINCT FROM 'PAID' THEN
    RETURN pg_catalog.jsonb_build_object('success', true, 'issued', false, 'blocked_reason', 'REGISTRATION_PAYMENT_NOT_PAID');
  END IF;

  v_required_types := ARRAY['pasfoto', 'ijazah', 'transkrip', 'akta_kelahiran'];
  IF v_student.passport_status = 'SUDAH_ADA' THEN
    v_required_types := v_required_types || ARRAY['paspor'];
  ELSIF v_student.passport_status IS DISTINCT FROM 'BELUM_ADA' THEN
    RETURN pg_catalog.jsonb_build_object('success', true, 'issued', false, 'blocked_reason', 'PASSPORT_STATUS_UNRESOLVED');
  END IF;

  FOREACH v_required_type IN ARRAY v_required_types LOOP
    SELECT pg_catalog.lower(pg_catalog.btrim(document.status_dokumen))
    INTO v_doc_status
    FROM public.dokumen_pendaftar AS document
    WHERE document.pendaftar_id = p_pendaftar_id
      AND pg_catalog.lower(pg_catalog.replace(pg_catalog.replace(pg_catalog.btrim(document.jenis_dokumen), ' ', '_'), '-', '_')) = v_required_type
    ORDER BY document.created_at DESC, document.id DESC
    LIMIT 1;
    IF v_doc_status IS DISTINCT FROM 'approved' THEN
      RETURN pg_catalog.jsonb_build_object('success', true, 'issued', false, 'blocked_reason', 'REQUIRED_DOCUMENTS_NOT_APPROVED');
    END IF;
  END LOOP;

  SELECT * INTO v_selection FROM public.kdj_departure_package_selections
  WHERE pendaftar_id = p_pendaftar_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('success', true, 'issued', false, 'blocked_reason', 'H2_PACKAGE_SELECTION_REQUIRED');
  END IF;
  IF v_selection.campus_snapshot IS DISTINCT FROM v_student.pilihan_kampus
     OR v_selection.major_snapshot IS DISTINCT FROM NULLIF(pg_catalog.btrim(v_student.pilihan_jurusan), '') THEN
    RETURN pg_catalog.jsonb_build_object('success', true, 'issued', false, 'blocked_reason', 'H2_SELECTION_REQUIRES_REFRESH');
  END IF;

  IF v_selection.selection_kind = 'JURUSAN_UMUM' THEN
    IF v_selection.custom_price_idr IS NULL OR v_selection.custom_price_idr <= 0 THEN
      RETURN pg_catalog.jsonb_build_object('success', true, 'issued', false, 'blocked_reason', 'CUSTOM_PRICE_REQUIRED');
    END IF;
    v_base := v_selection.custom_price_idr;
  ELSE
    v_base := v_selection.base_amount_idr;
  END IF;
  v_discount := COALESCE(v_selection.departure_discount_amount_idr, 0);
  v_total := COALESCE(v_selection.net_amount_idr, v_base - v_discount);
  IF v_base IS NULL OR v_base <= 0 OR v_discount < 0 OR v_total <= 0 OR v_discount >= v_base THEN
    RETURN pg_catalog.jsonb_build_object('success', true, 'issued', false, 'blocked_reason', 'PACKAGE_PRICE_CONFIGURATION_INVALID');
  END IF;

  SELECT * INTO v_order FROM public.kdj_departure_orders
  WHERE pendaftar_id = p_pendaftar_id AND order_lifecycle_status = 'ACTIVE'
  FOR UPDATE;
  IF FOUND THEN
    SELECT EXISTS (
      SELECT 1 FROM public.kdj_financial_documents d
      WHERE d.departure_order_id = v_order.id AND d.document_type = 'INVOICE'
        AND d.status IN ('ISSUED', 'PAID')
    ) INTO v_invoice_exists;
    RETURN pg_catalog.jsonb_build_object(
      'success', true, 'issued', v_invoice_exists, 'already_exists', true,
      'order_id', v_order.id, 'blocked_reason', CASE WHEN v_invoice_exists THEN NULL ELSE 'ACTIVE_DEPARTURE_ORDER_ALREADY_EXISTS' END
    );
  END IF;

  INSERT INTO public.kdj_departure_orders (
    pendaftar_id, package_id, package_name, package_name_snapshot, package_kind,
    total_amount_idr, paid_amount_idr, remaining_amount_idr, payment_status,
    is_locked, base_amount_idr, discount_amount_idr, order_lifecycle_status
  )
  VALUES (
    p_pendaftar_id,
    CASE WHEN v_selection.selection_kind = 'REGULAR' THEN v_selection.package_id ELSE NULL END,
    v_selection.package_name_snapshot, v_selection.package_name_snapshot, v_selection.selection_kind,
    v_total, 0, v_total, 'UNPAID', false, v_base, v_discount, 'ACTIVE'
  )
  RETURNING * INTO v_order;

  INSERT INTO public.kdj_departure_payment_events (
    order_id, pendaftar_id, event_type, amount_idr,
    previous_paid_amount_idr, new_paid_amount_idr, remaining_amount_idr,
    actor_type, note
  )
  VALUES (
    v_order.id, pendaftar_id, 'PACKAGE_SELECTED', v_total,
    0, 0, v_total, 'SYSTEM', 'H2 package selection prerequisites satisfied; invoice is generated by the existing financial-document event ledger.'
  )
  RETURNING id INTO v_event_id;

  SELECT EXISTS (
    SELECT 1 FROM public.kdj_financial_documents d
    WHERE d.departure_order_id = v_order.id AND d.document_type = 'INVOICE'
      AND d.status IN ('ISSUED', 'PAID')
  ) INTO v_invoice_exists;
  RETURN pg_catalog.jsonb_build_object(
    'success', true, 'issued', v_invoice_exists, 'already_exists', false,
    'order_id', v_order.id, 'event_id', v_event_id, 'amount_idr', v_total
  );
EXCEPTION
  WHEN unique_violation THEN
    SELECT * INTO v_order FROM public.kdj_departure_orders
    WHERE pendaftar_id = p_pendaftar_id AND order_lifecycle_status = 'ACTIVE';
    IF FOUND THEN
      RETURN pg_catalog.jsonb_build_object('success', true, 'issued', false, 'already_exists', true, 'order_id', v_order.id);
    END IF;
    RAISE;
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_maybe_issue_departure_package_invoice(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_maybe_issue_departure_package_invoice(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_set_departure_custom_price(
  p_pendaftar_id uuid,
  p_custom_price_idr integer,
  p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_role text;
  v_selection public.kdj_departure_package_selections%ROWTYPE;
  v_order public.kdj_departure_orders%ROWTYPE;
  v_previous integer;
  v_discount integer := 0;
  v_net integer;
  v_issue_result jsonb;
BEGIN
  SELECT role INTO v_role FROM public.admins
  WHERE id = p_actor_admin_id AND is_active IS TRUE;
  IF v_role IS NULL OR v_role NOT IN ('Super Admin', 'Admin Keuangan') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'DEPARTURE_CUSTOM_PRICE_FINANCE_ROLE_REQUIRED';
  END IF;
  IF p_custom_price_idr IS NULL OR p_custom_price_idr <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CUSTOM_PRICE_MUST_BE_POSITIVE_INTEGER';
  END IF;

  SELECT * INTO v_selection FROM public.kdj_departure_package_selections
  WHERE pendaftar_id = p_pendaftar_id FOR UPDATE;
  IF NOT FOUND OR v_selection.selection_kind IS DISTINCT FROM 'JURUSAN_UMUM' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'JURUSAN_UMUM_SELECTION_REQUIRED';
  END IF;
  SELECT * INTO v_order FROM public.kdj_departure_orders
  WHERE pendaftar_id = p_pendaftar_id AND order_lifecycle_status = 'ACTIVE'
  FOR UPDATE;
  IF FOUND THEN
    IF v_order.is_locked OR v_order.paid_amount_idr > 0
       OR EXISTS (SELECT 1 FROM public.kdj_financial_documents d WHERE d.departure_order_id = v_order.id AND d.document_type = 'INVOICE' AND d.status IN ('ISSUED', 'PAID'))
       OR EXISTS (SELECT 1 FROM public.kdj_departure_installments i WHERE i.order_id = v_order.id) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'CUSTOM_PRICE_LOCKED_AFTER_INVOICE_OR_INSTALLMENT';
    END IF;
  END IF;

  v_previous := v_selection.custom_price_idr;
  IF v_selection.referral_target_scope_snapshot IN ('DEPARTURE_ONLY', 'BOTH')
     AND v_selection.referral_discount_apply_to_snapshot = 'ALL' THEN
    v_discount := CASE
      WHEN v_selection.referral_discount_type_snapshot = 'PERCENT'
        THEN pg_catalog.round(p_custom_price_idr * v_selection.referral_discount_value_snapshot / 100)::integer
      WHEN v_selection.referral_discount_type_snapshot = 'FIXED'
        THEN pg_catalog.round(v_selection.referral_discount_value_snapshot)::integer
      ELSE 0 END;
  END IF;
  IF v_discount >= p_custom_price_idr THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID';
  END IF;
  v_net := p_custom_price_idr - v_discount;

  UPDATE public.kdj_departure_package_selections
  SET custom_price_idr = p_custom_price_idr,
      custom_price_set_by_admin_id = p_actor_admin_id,
      custom_price_set_at = pg_catalog.now(),
      departure_discount_amount_idr = v_discount,
      net_amount_idr = v_net,
      updated_at = pg_catalog.now()
  WHERE pendaftar_id = p_pendaftar_id
  RETURNING * INTO v_selection;

  INSERT INTO public.kdj_departure_package_price_events (
    pendaftar_id, previous_custom_price_idr, new_custom_price_idr, actor_admin_id
  )
  VALUES (p_pendaftar_id, v_previous, p_custom_price_idr, p_actor_admin_id);

  v_issue_result := public.kdj_admin_maybe_issue_departure_package_invoice(p_pendaftar_id);
  RETURN pg_catalog.jsonb_build_object(
    'success', true, 'selection', pg_catalog.to_jsonb(v_selection),
    'invoice_result', v_issue_result
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_set_departure_custom_price(uuid,integer,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_set_departure_custom_price(uuid,integer,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_on_registration_payment_paid_h2()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.status = 'PAID' AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM public.kdj_admin_maybe_issue_departure_package_invoice(NEW.pendaftar_id);
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_kdj_registration_payment_paid_h2 ON public.kdj_registration_payments;
CREATE TRIGGER trg_kdj_registration_payment_paid_h2
AFTER UPDATE OF status ON public.kdj_registration_payments
FOR EACH ROW EXECUTE FUNCTION public.kdj_on_registration_payment_paid_h2();

REVOKE ALL ON FUNCTION public.kdj_on_registration_payment_paid_h2() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_on_registration_payment_paid_h2() TO service_role;
REVOKE ALL ON FUNCTION public.kdj_sync_legacy_referral_configuration() FROM PUBLIC, anon, authenticated;

-- The application invokes this RPC after H2 save, Admin's Berkas save, and the custom-price save.
-- Registration-payment PAID also invokes it through the trigger above.
DO $security_checks$
DECLARE
  v_function regprocedure;
  v_security boolean;
  v_config text[];
BEGIN
  FOREACH v_function IN ARRAY ARRAY[
    'public.kdj_student_save_h2_package_selection(uuid,text,text,text)'::regprocedure,
    'public.kdj_admin_set_departure_custom_price(uuid,integer,uuid)'::regprocedure,
    'public.kdj_admin_maybe_issue_departure_package_invoice(uuid)'::regprocedure,
    'public.kdj_admin_update_referral_code_scopes(uuid,text,text,numeric,text,numeric,text,uuid)'::regprocedure
  ] LOOP
    SELECT prosecdef, proconfig INTO v_security, v_config
    FROM pg_catalog.pg_proc WHERE oid = v_function;
    IF v_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_config, ARRAY[]::text[])) c WHERE c = 'search_path=""') THEN
      RAISE EXCEPTION 'H2 migration: unsafe function config for %', v_function;
    END IF;
  END LOOP;
END;
$security_checks$;


DO $patch_registration_markaz_major$
DECLARE
  v_oid oid := 'public.kdj_start_registration_payment(uuid,text)'::regprocedure;
  v_definition text;
  v_old text := $old$OR NULLIF(pg_catalog.btrim(v_pendaftar.pilihan_jurusan), '') IS NULL THEN$old$;
  v_new text := $new$OR (v_pendaftar.pilihan_kampus <> 'Markaz Lughah (WISE University)'
       AND NULLIF(pg_catalog.btrim(v_pendaftar.pilihan_jurusan), '') IS NULL) THEN$new$;
  v_live text := $live$OR (
       NULLIF(pg_catalog.btrim(v_pendaftar.pilihan_jurusan), '') IS NULL
       AND v_pendaftar.pilihan_kampus <> 'Markaz Lughah (WISE University)'
       ) THEN$live$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  v_definition := pg_catalog.replace(pg_catalog.replace(v_definition, E'\r\n', E'\n'), E'\r', E'\n');
  v_old := pg_catalog.replace(pg_catalog.replace(v_old, E'\r\n', E'\n'), E'\r', E'\n');
  v_new := pg_catalog.replace(pg_catalog.replace(v_new, E'\r\n', E'\n'), E'\r', E'\n');
  v_live := pg_catalog.replace(pg_catalog.replace(v_live, E'\r\n', E'\n'), E'\r', E'\n');
  IF pg_catalog.strpos(v_definition, v_old) > 0 THEN
    v_definition := pg_catalog.replace(v_definition, v_old, v_new);
    EXECUTE v_definition;
  ELSIF pg_catalog.strpos(v_definition, v_new) = 0
     AND pg_catalog.strpos(v_definition, v_live) = 0 THEN
    RAISE EXCEPTION 'H2 migration: Markaz major validation anchor changed';
  END IF;
END;
$patch_registration_markaz_major$;


-- Registration payment consumes the H2-snapshotted referral rule, not current dates/values.
DO $patch_registration_payment_h2_referral$
DECLARE
  v_oid oid := 'public.kdj_start_registration_payment(uuid,text)'::regprocedure;
  v_definition text;
  v_old_decl text := $decl_old$CREATE OR REPLACE FUNCTION public.kdj_start_registration_payment(p_pendaftar_id uuid, p_referral_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_pendaftar public.pendaftar%ROWTYPE;
    v_payment public.kdj_registration_payments%ROWTYPE;
    v_invoice_ref text;
$decl_old$ || E'    \n' || $decl_old$    v_inserted boolean := false;$decl_old$;
  v_new_decl text := $decl_new$CREATE OR REPLACE FUNCTION public.kdj_start_registration_payment(p_pendaftar_id uuid, p_referral_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_pendaftar public.pendaftar%ROWTYPE;
    v_payment public.kdj_registration_payments%ROWTYPE;
    v_invoice_ref text;
$decl_new$ || E'    \n' || $decl_new$    v_inserted boolean := false;
    v_h2_selection public.kdj_departure_package_selections%ROWTYPE;$decl_new$;
  v_old text := $validation_old$    IF NULLIF(pg_catalog.btrim(p_referral_code), '') IS NOT NULL THEN
        v_normalized_referral_code := pg_catalog.upper(pg_catalog.btrim(p_referral_code));
        SELECT * INTO v_referral
        FROM public.referral_codes
        WHERE code = v_normalized_referral_code
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_INVALID';
        END IF;
        IF v_referral.is_active IS NOT TRUE THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_INACTIVE';
        END IF;
        IF (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date < v_referral.valid_from
           OR (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date > v_referral.valid_until THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_EXPIRED';
        END IF;
        IF v_referral.quota_limit IS NOT NULL AND v_referral.quota_used >= v_referral.quota_limit THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_QUOTA_EXHAUSTED';
        END IF;

        v_referral_code_id := v_referral.id;
        v_referral_code_snapshot := v_referral.code;
        IF v_referral.target_scope IN ('REGISTRATION_ONLY', 'BOTH') THEN
            v_registration_discount_idr := CASE
                WHEN v_referral.registration_discount_type = 'PERCENT'
                    THEN LEAST(pg_catalog.round(v_base_amount_idr * v_referral.registration_discount_value / 100)::integer, v_base_amount_idr - 1)
                ELSE pg_catalog.round(v_referral.registration_discount_value)::integer
            END;
        ELSE
            v_registration_discount_idr := 0;
        END IF;
        IF v_referral.target_scope IN ('DEPARTURE_ONLY', 'BOTH')
           AND v_referral.departure_discount_apply_to = 'PLATINUM_ONLY'
           AND v_referral.departure_discount_type = 'FIXED' THEN
            v_platinum_extra_discount_idr := pg_catalog.round(v_referral.departure_discount_value)::integer;
        ELSE
            v_platinum_extra_discount_idr := 0;
        END IF;

        UPDATE public.referral_codes
        SET quota_used = quota_used + 1,
            updated_at = pg_catalog.now()
        WHERE id = v_referral.id;
    END IF;$validation_old$;
  v_new text := $validation_new$    SELECT * INTO v_h2_selection
    FROM public.kdj_departure_package_selections
    WHERE pendaftar_id = p_pendaftar_id;

    IF FOUND
       AND v_h2_selection.referral_code_id IS NOT NULL
       AND (NULLIF(pg_catalog.btrim(p_referral_code), '') IS NULL
            OR pg_catalog.upper(pg_catalog.btrim(p_referral_code)) = v_h2_selection.referral_code_snapshot) THEN
        SELECT * INTO v_referral
        FROM public.referral_codes
        WHERE id = v_h2_selection.referral_code_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_INVALID';
        END IF;
        IF v_referral.quota_limit IS NOT NULL AND v_referral.quota_used >= v_referral.quota_limit THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_QUOTA_EXHAUSTED';
        END IF;

        v_referral_code_id := v_h2_selection.referral_code_id;
        v_referral_code_snapshot := v_h2_selection.referral_code_snapshot;
        v_registration_discount_idr := v_h2_selection.registration_discount_amount_snapshot_idr;
        v_platinum_extra_discount_idr := 0;

        UPDATE public.referral_codes
        SET quota_used = quota_used + 1,
            updated_at = pg_catalog.now()
        WHERE id = v_h2_selection.referral_code_id;
    ELSIF NULLIF(pg_catalog.btrim(p_referral_code), '') IS NOT NULL THEN
        v_normalized_referral_code := pg_catalog.upper(pg_catalog.btrim(p_referral_code));
        SELECT * INTO v_referral
        FROM public.referral_codes
        WHERE code = v_normalized_referral_code
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_INVALID';
        END IF;
        IF v_referral.is_active IS NOT TRUE THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_INACTIVE';
        END IF;
        IF (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date < v_referral.valid_from
           OR (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date > v_referral.valid_until THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_EXPIRED';
        END IF;
        IF v_referral.quota_limit IS NOT NULL AND v_referral.quota_used >= v_referral.quota_limit THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_QUOTA_EXHAUSTED';
        END IF;

        v_referral_code_id := v_referral.id;
        v_referral_code_snapshot := v_referral.code;
        IF v_referral.target_scope IN ('REGISTRATION_ONLY', 'BOTH') THEN
            v_registration_discount_idr := CASE
                WHEN v_referral.registration_discount_type = 'PERCENT'
                    THEN LEAST(pg_catalog.round(v_base_amount_idr * v_referral.registration_discount_value / 100)::integer, v_base_amount_idr - 1)
                ELSE pg_catalog.round(v_referral.registration_discount_value)::integer
            END;
        ELSE
            v_registration_discount_idr := 0;
        END IF;
        IF v_referral.target_scope IN ('DEPARTURE_ONLY', 'BOTH')
           AND v_referral.departure_discount_apply_to = 'PLATINUM_ONLY'
           AND v_referral.departure_discount_type = 'FIXED' THEN
            v_platinum_extra_discount_idr := pg_catalog.round(v_referral.departure_discount_value)::integer;
        ELSE
            v_platinum_extra_discount_idr := 0;
        END IF;

        UPDATE public.referral_codes
        SET quota_used = quota_used + 1,
            updated_at = pg_catalog.now()
        WHERE id = v_referral.id;
    END IF;$validation_new$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  v_definition := pg_catalog.replace(pg_catalog.replace(v_definition, E'\r\n', E'\n'), E'\r', E'\n');
  v_old_decl := pg_catalog.replace(pg_catalog.replace(v_old_decl, E'\r\n', E'\n'), E'\r', E'\n');
  v_new_decl := pg_catalog.replace(pg_catalog.replace(v_new_decl, E'\r\n', E'\n'), E'\r', E'\n');
  v_old := pg_catalog.replace(pg_catalog.replace(v_old, E'\r\n', E'\n'), E'\r', E'\n');
  v_new := pg_catalog.replace(pg_catalog.replace(v_new, E'\r\n', E'\n'), E'\r', E'\n');
  IF v_definition IS NULL OR pg_catalog.strpos(v_definition, v_old_decl) <> 1
     OR pg_catalog.strpos(v_definition, v_old) = 0 THEN
    IF pg_catalog.strpos(COALESCE(v_definition, ''), v_new) = 0
       OR pg_catalog.strpos(COALESCE(v_definition, ''), v_new_decl) = 0 THEN
      RAISE EXCEPTION 'H2 migration: registration payment referral snapshot anchor changed';
    END IF;
  ELSE
    v_definition := pg_catalog.replace(v_definition, v_old_decl, v_new_decl);
    v_definition := pg_catalog.replace(v_definition, v_old, v_new);
    EXECUTE v_definition;
  END IF;
END;
$patch_registration_payment_h2_referral$;




-- General-major orders keep the immutable human package-name/amount snapshot while
-- allowing a NULL master package FK in the existing refund and package-change ledger.
ALTER TABLE public.refund_requests
  ALTER COLUMN source_package_id DROP NOT NULL;

DO $patch_general_package_change$
DECLARE
  v_oid oid := 'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)'::regprocedure;
  v_definition text;
  v_old_validation text := $old$OR p_expected_package_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_expected_package_id)) < 1$old$;
  v_new_validation text := $new$OR (p_expected_package_id IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_expected_package_id)) < 1)$new$;
  v_old_order text := $old_order$    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;
    IF v_order.order_lifecycle_status <> 'ACTIVE' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_CHANGE_ORDER_NOT_ACTIVE';
    END IF;

    IF v_order.package_id IS DISTINCT FROM p_expected_package_id
       OR v_order.total_amount_idr IS DISTINCT FROM p_expected_total_amount_idr THEN$old_order$;
  v_new_order text := $new_order$    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;
    IF v_order.order_lifecycle_status <> 'ACTIVE' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_CHANGE_ORDER_NOT_ACTIVE';
    END IF;
    IF p_expected_package_id IS NULL AND v_order.package_kind IS DISTINCT FROM 'JURUSAN_UMUM' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PACKAGE_CHANGE_PARAMETERS';
    END IF;

    IF v_order.package_id IS DISTINCT FROM p_expected_package_id
       OR v_order.total_amount_idr IS DISTINCT FROM p_expected_total_amount_idr THEN$new_order$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  v_definition := pg_catalog.replace(pg_catalog.replace(v_definition, E'\r\n', E'\n'), E'\r', E'\n');
  v_old_validation := pg_catalog.replace(pg_catalog.replace(v_old_validation, E'\r\n', E'\n'), E'\r', E'\n');
  v_new_validation := pg_catalog.replace(pg_catalog.replace(v_new_validation, E'\r\n', E'\n'), E'\r', E'\n');
  v_old_order := pg_catalog.replace(pg_catalog.replace(v_old_order, E'\r\n', E'\n'), E'\r', E'\n');
  v_new_order := pg_catalog.replace(pg_catalog.replace(v_new_order, E'\r\n', E'\n'), E'\r', E'\n');
  IF v_definition IS NULL THEN
    RAISE EXCEPTION 'H2 migration: package-change function missing';
  END IF;
  IF pg_catalog.strpos(v_definition, v_old_validation) > 0
     AND pg_catalog.strpos(v_definition, v_old_order) > 0 THEN
    v_definition := pg_catalog.replace(v_definition, v_old_validation, v_new_validation);
    v_definition := pg_catalog.replace(v_definition, v_old_order, v_new_order);
    EXECUTE v_definition;
  ELSIF pg_catalog.strpos(v_definition, v_new_validation) = 0
     OR pg_catalog.strpos(v_definition, v_new_order) = 0 THEN
    RAISE EXCEPTION 'H2 migration: package-change General NULL anchors changed';
  END IF;
END;
$patch_general_package_change$;



DO $patch_package_invoice_null_idempotency$
DECLARE
  v_oid oid := 'public.kdj_on_departure_financial_document_event()'::regprocedure;
  v_definition text;
  v_old text := $old$AND d.document_snapshot #>> '{package,package_id}' = v_order.package_id$old$;
  v_new text := $new$AND d.document_snapshot #>> '{package,package_id}' IS NOT DISTINCT FROM v_order.package_id$new$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  v_definition := pg_catalog.replace(pg_catalog.replace(v_definition, E'\r\n', E'\n'), E'\r', E'\n');
  v_old := pg_catalog.replace(pg_catalog.replace(v_old, E'\r\n', E'\n'), E'\r', E'\n');
  v_new := pg_catalog.replace(pg_catalog.replace(v_new, E'\r\n', E'\n'), E'\r', E'\n');
  IF v_definition IS NULL THEN RAISE EXCEPTION 'H2 migration: departure financial document trigger missing'; END IF;
  IF pg_catalog.strpos(v_definition, v_old) > 0 THEN
    v_definition := pg_catalog.replace(v_definition, v_old, v_new);
    EXECUTE v_definition;
  ELSIF pg_catalog.strpos(v_definition, v_new) = 0 THEN
    RAISE EXCEPTION 'H2 migration: invoice trigger package-id comparison anchor changed';
  END IF;
END;
$patch_package_invoice_null_idempotency$;



DO $patch_general_to_regular_order_snapshot$
DECLARE
  v_oid oid := 'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)'::regprocedure;
  v_definition text;
  v_old text := $old$    UPDATE public.kdj_departure_orders
    SET package_id = v_package.id,
        package_name = v_package.name,
        base_amount_idr = v_base_amount_idr,
        discount_amount_idr = v_discount_amount_idr,
        total_amount_idr = v_new_total_idr,$old$;
  v_new text := $new$    UPDATE public.kdj_departure_orders
    SET package_id = v_package.id,
        package_kind = 'REGULAR',
        package_name = v_package.name,
        package_name_snapshot = v_package.name,
        base_amount_idr = v_base_amount_idr,
        discount_amount_idr = v_discount_amount_idr,
        total_amount_idr = v_new_total_idr,$new$;
  v_old_return text := $old$    RETURNING * INTO v_order;

    INSERT INTO public.kdj_departure_payment_events ($old$;
  v_new_return text := $new$    RETURNING * INTO v_order;

    UPDATE public.kdj_departure_package_selections
    SET selection_kind = 'REGULAR',
        package_id = v_package.id,
        package_name_snapshot = v_package.name,
        base_amount_idr = v_package.base_price_idr,
        custom_price_idr = NULL,
        custom_price_set_by_admin_id = NULL,
        custom_price_set_at = NULL,
        departure_discount_amount_idr = v_package.base_price_idr - v_new_total_idr,
        net_amount_idr = v_new_total_idr,
        selected_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE pendaftar_id = v_order.pendaftar_id;

    INSERT INTO public.kdj_departure_payment_events ($new$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  v_definition := pg_catalog.replace(pg_catalog.replace(v_definition, E'\r\n', E'\n'), E'\r', E'\n');
  v_old := pg_catalog.replace(pg_catalog.replace(v_old, E'\r\n', E'\n'), E'\r', E'\n');
  v_new := pg_catalog.replace(pg_catalog.replace(v_new, E'\r\n', E'\n'), E'\r', E'\n');
  v_old_return := pg_catalog.replace(pg_catalog.replace(v_old_return, E'\r\n', E'\n'), E'\r', E'\n');
  v_new_return := pg_catalog.replace(pg_catalog.replace(v_new_return, E'\r\n', E'\n'), E'\r', E'\n');
  IF v_definition IS NULL THEN RAISE EXCEPTION 'H2 migration: package-change snapshot function missing'; END IF;
  IF pg_catalog.strpos(v_definition, v_old) > 0
     AND pg_catalog.strpos(v_definition, v_old_return) > 0 THEN
    v_definition := pg_catalog.replace(v_definition, v_old, v_new);
    v_definition := pg_catalog.replace(v_definition, v_old_return, v_new_return);
    EXECUTE v_definition;
  ELSIF pg_catalog.strpos(v_definition, v_new) = 0
     OR pg_catalog.strpos(v_definition, v_new_return) = 0 THEN
    RAISE EXCEPTION 'H2 migration: package-change snapshot anchors changed';
  END IF;
END;
$patch_general_to_regular_order_snapshot$;



DO $patch_departure_price_resolver_h2_snapshot$
DECLARE
  v_oid oid := 'public.kdj_resolve_departure_package_net_price(uuid,text,integer)'::regprocedure;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_config text[];
  v_before_security boolean;
  v_after_owner oid;
  v_after_acl aclitem[];
  v_after_config text[];
  v_after_security boolean;
BEGIN
  SELECT proowner, proacl, proconfig, prosecdef
  INTO v_before_owner, v_before_acl, v_before_config, v_before_security
  FROM pg_catalog.pg_proc WHERE oid = v_oid;
  IF v_before_security IS DISTINCT FROM true
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) c
       WHERE c = 'search_path=""'
     ) THEN
    RAISE EXCEPTION 'H2 migration: existing package-price resolver security contract changed';
  END IF;

  EXECUTE $ddl$
    CREATE OR REPLACE FUNCTION public.kdj_resolve_departure_package_net_price(
      p_pendaftar_id uuid,
      p_package_id text,
      p_base_price_idr integer
    )
    RETURNS integer
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $function$
    DECLARE
      v_is_platinum boolean;
      v_code_snapshot text;
      v_discount integer := 0;
      v_net_price integer;
      v_selection public.kdj_departure_package_selections%ROWTYPE;
      v_legacy_discount integer := 0;
    BEGIN
      IF p_pendaftar_id IS NULL OR p_package_id IS NULL
         OR p_base_price_idr IS NULL OR p_base_price_idr <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PACKAGE_NET_PRICE_INPUT';
      END IF;

      SELECT package.is_platinum INTO v_is_platinum
      FROM public.kdj_departure_packages AS package
      WHERE package.id = p_package_id AND package.is_active IS TRUE;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_FOUND_OR_INACTIVE';
      END IF;

      SELECT * INTO v_selection
      FROM public.kdj_departure_package_selections
      WHERE pendaftar_id = p_pendaftar_id;

      IF FOUND AND v_selection.referral_code_id IS NOT NULL THEN
        IF v_selection.referral_target_scope_snapshot IN ('DEPARTURE_ONLY', 'BOTH')
           AND (v_selection.referral_discount_apply_to_snapshot = 'ALL'
                OR (v_selection.referral_discount_apply_to_snapshot = 'PLATINUM_ONLY' AND v_is_platinum IS TRUE)) THEN
          v_discount := CASE
            WHEN v_selection.referral_discount_type_snapshot = 'PERCENT'
              THEN pg_catalog.round(p_base_price_idr * v_selection.referral_discount_value_snapshot / 100)::integer
            WHEN v_selection.referral_discount_type_snapshot = 'FIXED'
              THEN pg_catalog.round(v_selection.referral_discount_value_snapshot)::integer
            ELSE 0
          END;
          IF v_selection.referral_discount_type_snapshot = 'PERCENT'
             AND v_selection.referral_discount_value_snapshot = 100 THEN
            v_discount := p_base_price_idr - 1;
          END IF;
        END IF;
      ELSE
        SELECT payment.referral_code_snapshot,
               COALESCE(payment.referral_platinum_extra_discount_snapshot_idr, 0)
        INTO v_code_snapshot, v_legacy_discount
        FROM public.kdj_registration_payments AS payment
        WHERE payment.pendaftar_id = p_pendaftar_id
        ORDER BY payment.created_at DESC
        LIMIT 1;

        IF v_is_platinum IS TRUE AND v_code_snapshot IS NOT NULL
           AND v_legacy_discount > 0 THEN
          v_discount := v_legacy_discount;
        END IF;
      END IF;

      IF v_discount < 0 OR v_discount >= p_base_price_idr THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID';
      END IF;
      v_net_price := p_base_price_idr - v_discount;
      IF v_net_price <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID';
      END IF;
      RETURN v_net_price;
    END;
    $function$;
  $ddl$;

  SELECT proowner, proacl, proconfig, prosecdef
  INTO v_after_owner, v_after_acl, v_after_config, v_after_security
  FROM pg_catalog.pg_proc WHERE oid = v_oid;
  IF v_after_owner IS DISTINCT FROM v_before_owner
     OR v_after_acl IS DISTINCT FROM v_before_acl
     OR v_after_config IS DISTINCT FROM v_before_config
     OR v_after_security IS DISTINCT FROM v_before_security THEN
    RAISE EXCEPTION 'H2 migration: package-price resolver owner, ACL, SECURITY DEFINER, or search_path changed';
  END IF;
END;
$patch_departure_price_resolver_h2_snapshot$;


COMMIT;
