-- D-03b1: monthly GENERAL_PROMO referral engine with immutable payment/package snapshots.
-- Additive only: reuses the existing registration/departure payment and financial-document ledgers.
BEGIN;

CREATE TABLE public.referral_codes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL,
    code_type text NOT NULL DEFAULT 'GENERAL_PROMO'
        CHECK (code_type = 'GENERAL_PROMO'),
    label text,
    period_month text CHECK (
        period_month IS NULL OR period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    ),
    registration_discount_amount_idr integer NOT NULL DEFAULT 500000
        CHECK (registration_discount_amount_idr >= 0 AND registration_discount_amount_idr < 2000000),
    platinum_extra_discount_amount_idr integer NOT NULL DEFAULT 2000000
        CHECK (platinum_extra_discount_amount_idr >= 0),
    valid_from date NOT NULL,
    valid_until date NOT NULL,
    quota_limit integer CHECK (quota_limit IS NULL OR quota_limit > 0),
    quota_used integer NOT NULL DEFAULT 0 CHECK (quota_used >= 0),
    is_active boolean NOT NULL DEFAULT true,
    created_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    updated_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT referral_codes_normalized_code_check CHECK (
        code = pg_catalog.upper(pg_catalog.btrim(code))
        AND code ~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'
    ),
    CONSTRAINT referral_codes_valid_period_check CHECK (valid_until >= valid_from),
    CONSTRAINT referral_codes_quota_guard_check CHECK (
        quota_limit IS NULL OR quota_used <= quota_limit
    )
);

CREATE UNIQUE INDEX referral_codes_code_normalized_uidx
    ON public.referral_codes (pg_catalog.upper(pg_catalog.btrim(code)));
CREATE INDEX referral_codes_active_period_idx
    ON public.referral_codes (is_active, valid_from, valid_until);

ALTER TABLE public.referral_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.referral_codes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.referral_codes FROM service_role;
GRANT SELECT ON TABLE public.referral_codes TO service_role;

-- Audit trail for code creation, edits and active-state changes. This is not a redemption/payment ledger.
CREATE TABLE public.kdj_referral_code_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    referral_code_id uuid NOT NULL REFERENCES public.referral_codes(id) ON DELETE RESTRICT,
    actor_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
    event_type text NOT NULL CHECK (event_type IN ('CREATED', 'UPDATED', 'ACTIVATED', 'DEACTIVATED')),
    reason text,
    previous_snapshot jsonb,
    new_snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kdj_referral_code_events_code_history_idx
    ON public.kdj_referral_code_events(referral_code_id, created_at DESC);
ALTER TABLE public.kdj_referral_code_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_referral_code_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.kdj_referral_code_events TO service_role;

-- Explicit package classification: never infer Platinum from a mutable display name.
ALTER TABLE public.kdj_departure_packages
    ADD COLUMN is_platinum boolean NOT NULL DEFAULT false;
UPDATE public.kdj_departure_packages
SET is_platinum = true
WHERE id IN ('PLATINUM_SYARIAH', 'PLATINUM_EKONOMI');

-- Immutable registration-fee and referral snapshots. Legacy rows remain nullable for base_amount_idr
-- and keep their historical amount_idr; no historical 1.5m row is repriced or assigned a promo.
ALTER TABLE public.kdj_registration_payments
    ADD COLUMN base_amount_idr integer CHECK (base_amount_idr IS NULL OR base_amount_idr > 0),
    ADD COLUMN discount_amount_idr integer NOT NULL DEFAULT 0 CHECK (discount_amount_idr >= 0),
    ADD COLUMN referral_code_id uuid REFERENCES public.referral_codes(id) ON DELETE RESTRICT,
    ADD COLUMN referral_code_snapshot text,
    ADD COLUMN referral_code_type_snapshot text
        CHECK (referral_code_type_snapshot IS NULL OR referral_code_type_snapshot = 'GENERAL_PROMO'),
    ADD COLUMN referral_registration_discount_snapshot_idr integer
        CHECK (referral_registration_discount_snapshot_idr IS NULL OR referral_registration_discount_snapshot_idr >= 0),
    ADD COLUMN referral_platinum_extra_discount_snapshot_idr integer
        CHECK (referral_platinum_extra_discount_snapshot_idr IS NULL OR referral_platinum_extra_discount_snapshot_idr >= 0);

ALTER TABLE public.kdj_departure_orders
    ADD COLUMN base_amount_idr integer CHECK (base_amount_idr IS NULL OR base_amount_idr > 0),
    ADD COLUMN discount_amount_idr integer NOT NULL DEFAULT 0 CHECK (discount_amount_idr >= 0);

CREATE OR REPLACE FUNCTION public.kdj_guard_registration_payment_referral_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF ROW(
        OLD.base_amount_idr,
        OLD.discount_amount_idr,
        OLD.referral_code_id,
        OLD.referral_code_snapshot,
        OLD.referral_code_type_snapshot,
        OLD.referral_registration_discount_snapshot_idr,
        OLD.referral_platinum_extra_discount_snapshot_idr
    ) IS DISTINCT FROM ROW(
        NEW.base_amount_idr,
        NEW.discount_amount_idr,
        NEW.referral_code_id,
        NEW.referral_code_snapshot,
        NEW.referral_code_type_snapshot,
        NEW.referral_registration_discount_snapshot_idr,
        NEW.referral_platinum_extra_discount_snapshot_idr
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
            MESSAGE = 'REGISTRATION_PAYMENT_REFERRAL_SNAPSHOT_IMMUTABLE';
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_kdj_registration_payment_referral_snapshot_immutable
    ON public.kdj_registration_payments;
CREATE TRIGGER trg_kdj_registration_payment_referral_snapshot_immutable
BEFORE UPDATE ON public.kdj_registration_payments
FOR EACH ROW
EXECUTE FUNCTION public.kdj_guard_registration_payment_referral_snapshot();

REVOKE ALL ON FUNCTION public.kdj_guard_registration_payment_referral_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_guard_registration_payment_referral_snapshot() TO service_role;

-- Super Admin-only code management. Values are copied into payment snapshots at redemption.
CREATE OR REPLACE FUNCTION public.kdj_admin_upsert_referral_code(
    p_action text,
    p_code_id uuid,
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
    v_code public.referral_codes%ROWTYPE;
    v_before jsonb;
    v_after jsonb;
    v_action text := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_action, '')));
    v_code_text text;
    v_valid_from date;
    v_valid_until date;
    v_quota integer;
    v_registration_discount integer;
    v_platinum_discount integer;
    v_event_type text;
BEGIN
    IF p_actor_admin_id IS NULL OR v_action NOT IN ('CREATE', 'UPDATE', 'TOGGLE_ACTIVE') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_REFERRAL_CODE_ACTION';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role = 'Super Admin'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'REFERRAL_CODE_SUPER_ADMIN_REQUIRED';
    END IF;

    IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_REFERRAL_CODE_PAYLOAD';
    END IF;

    IF v_action = 'CREATE' THEN
        IF p_code_id IS NOT NULL THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_REFERRAL_CODE_ID';
        END IF;
        v_code_text := pg_catalog.upper(pg_catalog.btrim(p_payload->>'code'));
        v_valid_from := (p_payload->>'valid_from')::date;
        v_valid_until := (p_payload->>'valid_until')::date;
        v_registration_discount := COALESCE((p_payload->>'registration_discount_amount_idr')::integer, 500000);
        v_platinum_discount := COALESCE((p_payload->>'platinum_extra_discount_amount_idr')::integer, 2000000);
        v_quota := NULLIF(p_payload->>'quota_limit', '')::integer;

        INSERT INTO public.referral_codes (
            code, code_type, label, period_month,
            registration_discount_amount_idr, platinum_extra_discount_amount_idr,
            valid_from, valid_until, quota_limit, quota_used, is_active,
            created_by_admin_id, updated_by_admin_id
        )
        VALUES (
            v_code_text, 'GENERAL_PROMO', NULLIF(pg_catalog.btrim(p_payload->>'label'), ''),
            NULLIF(p_payload->>'period_month', ''),
            v_registration_discount, v_platinum_discount,
            v_valid_from, v_valid_until, v_quota, 0,
            COALESCE((p_payload->>'is_active')::boolean, true),
            v_admin.id, v_admin.id
        )
        RETURNING * INTO v_code;
        v_event_type := 'CREATED';
    ELSE
        IF p_code_id IS NULL THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_REFERRAL_CODE_ID';
        END IF;
        SELECT * INTO v_code
        FROM public.referral_codes
        WHERE id = p_code_id
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REFERRAL_CODE_NOT_FOUND';
        END IF;
        v_before := pg_catalog.to_jsonb(v_code);

        IF v_action = 'TOGGLE_ACTIVE' THEN
            IF pg_catalog.jsonb_typeof(p_payload->'is_active') <> 'boolean' THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFERRAL_CODE_ACTIVE_FLAG_REQUIRED';
            END IF;
            UPDATE public.referral_codes
            SET is_active = (p_payload->>'is_active')::boolean,
                updated_by_admin_id = v_admin.id,
                updated_at = pg_catalog.now()
            WHERE id = p_code_id
            RETURNING * INTO v_code;
            v_event_type := CASE WHEN v_code.is_active THEN 'ACTIVATED' ELSE 'DEACTIVATED' END;
        ELSE
            v_code_text := pg_catalog.upper(pg_catalog.btrim(p_payload->>'code'));
            v_valid_from := (p_payload->>'valid_from')::date;
            v_valid_until := (p_payload->>'valid_until')::date;
            v_registration_discount := COALESCE((p_payload->>'registration_discount_amount_idr')::integer, 500000);
            v_platinum_discount := COALESCE((p_payload->>'platinum_extra_discount_amount_idr')::integer, 2000000);
            v_quota := NULLIF(p_payload->>'quota_limit', '')::integer;
            UPDATE public.referral_codes
            SET code = v_code_text,
                code_type = 'GENERAL_PROMO',
                label = NULLIF(pg_catalog.btrim(p_payload->>'label'), ''),
                period_month = NULLIF(p_payload->>'period_month', ''),
                registration_discount_amount_idr = v_registration_discount,
                platinum_extra_discount_amount_idr = v_platinum_discount,
                valid_from = v_valid_from,
                valid_until = v_valid_until,
                quota_limit = v_quota,
                is_active = COALESCE((p_payload->>'is_active')::boolean, is_active),
                updated_by_admin_id = v_admin.id,
                updated_at = pg_catalog.now()
            WHERE id = p_code_id
            RETURNING * INTO v_code;
            v_event_type := 'UPDATED';
        END IF;
    END IF;

    v_after := pg_catalog.to_jsonb(v_code);
    INSERT INTO public.kdj_referral_code_events (
        referral_code_id, actor_admin_id, event_type, reason, previous_snapshot, new_snapshot
    )
    VALUES (
        v_code.id, v_admin.id, v_event_type,
        NULLIF(pg_catalog.btrim(p_payload->>'reason'), ''),
        v_before, v_after
    );

    RETURN pg_catalog.jsonb_build_object('success', true, 'referral_code', v_after);
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_upsert_referral_code(text, uuid, jsonb, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_upsert_referral_code(text, uuid, jsonb, uuid)
    TO service_role;

-- Package net price is based only on the immutable registration-payment snapshot.
-- It deliberately does not consult live referral_codes or monthly-knowledge metadata.
DO $patch_package_price_resolver$
DECLARE
    v_oid oid := 'public.kdj_resolve_departure_package_net_price(uuid,text,integer)'::regprocedure;
    v_definition text;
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
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

    IF v_definition IS NULL OR pg_catalog.strpos(v_definition, 'SELECT p_base_price_idr') = 0
       OR v_before_security IS DISTINCT FROM true
       OR NOT EXISTS (
            SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
            WHERE cfg = 'search_path=""'
       ) THEN
        RAISE EXCEPTION 'D-03b1: package net-price helper source/security does not match D-03a3';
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
            v_extra_discount integer := 0;
            v_net_price integer;
        BEGIN
            IF p_pendaftar_id IS NULL OR p_package_id IS NULL
               OR p_base_price_idr IS NULL OR p_base_price_idr <= 0 THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PACKAGE_NET_PRICE_INPUT';
            END IF;

            SELECT package.is_platinum
            INTO v_is_platinum
            FROM public.kdj_departure_packages AS package
            WHERE package.id = p_package_id AND package.is_active IS TRUE;

            IF NOT FOUND THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_FOUND_OR_INACTIVE';
            END IF;

            SELECT payment.referral_code_snapshot,
                   COALESCE(payment.referral_platinum_extra_discount_snapshot_idr, 0)
            INTO v_code_snapshot, v_extra_discount
            FROM public.kdj_registration_payments AS payment
            WHERE payment.pendaftar_id = p_pendaftar_id
            ORDER BY payment.created_at DESC
            LIMIT 1;

            IF v_is_platinum IS TRUE AND v_code_snapshot IS NOT NULL
               AND v_extra_discount > 0 THEN
                IF v_extra_discount >= p_base_price_idr THEN
                    RAISE EXCEPTION USING ERRCODE = '22023',
                        MESSAGE = 'REFERRAL_PLATINUM_DISCOUNT_CONFIGURATION_INVALID';
                END IF;
                v_net_price := p_base_price_idr - v_extra_discount;
            ELSE
                v_net_price := p_base_price_idr;
            END IF;

            IF v_net_price <= 0 THEN
                RAISE EXCEPTION USING ERRCODE = '22023',
                    MESSAGE = 'REFERRAL_PLATINUM_DISCOUNT_CONFIGURATION_INVALID';
            END IF;
            RETURN v_net_price;
        END;
        $function$
    $ddl$;

    EXECUTE pg_catalog.format(
        'ALTER FUNCTION public.kdj_resolve_departure_package_net_price(uuid, text, integer) OWNER TO %I',
        (SELECT rolname FROM pg_catalog.pg_roles WHERE oid = v_before_owner)
    );

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b1: price-helper owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_package_price_resolver$;

-- Create the optional two-argument overload from the latest D-03a1 function definition.
-- The one-argument signature remains as a compatibility wrapper and delegates with NULL.
DO $create_registration_payment_with_referral$
DECLARE
    v_old_oid oid := 'public.kdj_start_registration_payment(uuid)'::regprocedure;
    v_definition text;
    v_before_owner oid;
    v_before_acl aclitem[];
    v_before_config text[];
    v_before_security boolean;
    v_new_oid oid;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
    v_owner_name text;
    v_grant record;
    v_grantee_sql text;
    v_idempotency_block text := $block$
    SELECT * INTO v_payment
    FROM public.kdj_registration_payments
    WHERE pendaftar_id = p_pendaftar_id
    FOR UPDATE;

    IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'created', false, 'payment_id', v_payment.id,
            'invoice_ref', v_payment.invoice_ref, 'amount_idr', v_payment.amount_idr,
            'base_amount_idr', v_payment.base_amount_idr,
            'discount_amount_idr', v_payment.discount_amount_idr,
            'referral_code_snapshot', v_payment.referral_code_snapshot,
            'referral_code_type_snapshot', v_payment.referral_code_type_snapshot,
            'referral_registration_discount_snapshot_idr', v_payment.referral_registration_discount_snapshot_idr,
            'referral_platinum_extra_discount_snapshot_idr', v_payment.referral_platinum_extra_discount_snapshot_idr,
            'status', v_payment.status, 'initial_submission_at', v_payment.initial_submission_at,
            'deadline_at', v_payment.deadline_at
        );
    END IF;
$block$;
    v_old_block text := $block$
    SELECT * INTO v_payment
    FROM public.kdj_registration_payments
    WHERE pendaftar_id = p_pendaftar_id
    FOR UPDATE;

    IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
            'success', true, 'created', false, 'payment_id', v_payment.id,
            'invoice_ref', v_payment.invoice_ref, 'amount_idr', v_payment.amount_idr,
            'status', v_payment.status, 'initial_submission_at', v_payment.initial_submission_at,
            'deadline_at', v_payment.deadline_at
        );
    END IF;
$block$;
    v_pendaftar_lock text := $block$
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;
$block$;
    v_registration_insert text := $block$
    INSERT INTO public.kdj_registration_payments (
        pendaftar_id, invoice_ref, amount_idr, payment_method, status,
        initial_submission_at, deadline_at
    )
    VALUES (
        p_pendaftar_id, v_invoice_ref, 2000000, 'MANUAL_TRANSFER', 'PENDING_PAYMENT',
        pg_catalog.now(), pg_catalog.now() + interval '24 hours'
    )
$block$;
    v_registration_insert_new text := $block$
    INSERT INTO public.kdj_registration_payments (
        pendaftar_id, invoice_ref, amount_idr, payment_method, status,
        initial_submission_at, deadline_at,
        base_amount_idr, discount_amount_idr, referral_code_id,
        referral_code_snapshot, referral_code_type_snapshot,
        referral_registration_discount_snapshot_idr,
        referral_platinum_extra_discount_snapshot_idr
    )
    VALUES (
        p_pendaftar_id, v_invoice_ref,
        v_base_amount_idr - v_registration_discount_idr,
        'MANUAL_TRANSFER', 'PENDING_PAYMENT',
        pg_catalog.now(), pg_catalog.now() + interval '24 hours',
        v_base_amount_idr, v_registration_discount_idr, v_referral_code_id,
        v_referral_code_snapshot,
        CASE WHEN v_referral_code_id IS NULL THEN NULL ELSE 'GENERAL_PROMO' END,
        v_registration_discount_idr,
        v_platinum_extra_discount_idr
    )
$block$;
    v_old_decl text := $block$v_inserted boolean := false;$block$;
    v_new_decl text := $block$
    v_inserted boolean := false;
    v_referral public.referral_codes%ROWTYPE;
    v_referral_code_id uuid;
    v_referral_code_snapshot text;
    v_base_amount_idr integer := 2000000;
    v_registration_discount_idr integer := 0;
    v_platinum_extra_discount_idr integer := 0;
    v_normalized_referral_code text;
$block$;
    v_validation text := $block$
    IF NULLIF(pg_catalog.btrim(p_referral_code), '') IS NOT NULL THEN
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
        v_registration_discount_idr := v_referral.registration_discount_amount_idr;
        v_platinum_extra_discount_idr := v_referral.platinum_extra_discount_amount_idr;

        UPDATE public.referral_codes
        SET quota_used = quota_used + 1,
            updated_at = pg_catalog.now()
        WHERE id = v_referral.id;
    END IF;

$block$;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_old_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

    IF v_definition IS NULL OR v_before_security IS NOT TRUE
       OR NOT EXISTS (
            SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
            WHERE cfg = 'search_path=""'
       )
       OR pg_catalog.strpos(
            pg_catalog.pg_get_functiondef('public.kdj_select_departure_package(uuid,text)'::regprocedure),
            'BLOCKED_UMUM_CONSULTATION'
       ) = 0
       OR pg_catalog.strpos(v_definition, 'v_payment.amount_idr') = 0 THEN
        RAISE EXCEPTION 'D-03b1: latest D-03a1 package/payment RPC source/security mismatch';
    END IF;

    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old_block, '')))
        / pg_catalog.length(v_old_block) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_pendaftar_lock, '')))
        / pg_catalog.length(v_pendaftar_lock) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_registration_insert, '')))
        / pg_catalog.length(v_registration_insert) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old_decl, '')))
        / pg_catalog.length(v_old_decl) <> 1
       OR pg_catalog.strpos(v_definition, 'SET nominal_tagihan = v_payment.amount_idr') = 0 THEN
        RAISE EXCEPTION 'D-03b1: registration-payment source needles are missing or ambiguous';
    END IF;

    v_definition := pg_catalog.replace(v_definition,
        'CREATE OR REPLACE FUNCTION public.kdj_start_registration_payment(p_pendaftar_id uuid)',
        'CREATE OR REPLACE FUNCTION public.kdj_start_registration_payment(p_pendaftar_id uuid, p_referral_code text)');
    IF v_definition NOT LIKE '%kdj_start_registration_payment(p_pendaftar_id uuid, p_referral_code text)%' THEN
        RAISE EXCEPTION 'D-03b1: could not add referral argument to registration RPC';
    END IF;

    v_definition := pg_catalog.replace(v_definition, v_old_decl, v_new_decl);
    v_definition := pg_catalog.replace(v_definition, v_old_block, '');
    v_definition := pg_catalog.replace(v_definition, v_pendaftar_lock, v_pendaftar_lock || v_idempotency_block);

    -- A code is consumed only after idempotency, eligibility, and legacy-state guards pass.
    v_definition := pg_catalog.replace(v_definition, v_registration_insert, v_validation || v_registration_insert_new);

    -- Keep the public result aligned for both new rows and retries.
    v_definition := pg_catalog.replace(v_definition,
        '''amount_idr'', v_payment.amount_idr,',
        '''amount_idr'', v_payment.amount_idr,
            ''base_amount_idr'', v_payment.base_amount_idr,
            ''discount_amount_idr'', v_payment.discount_amount_idr,
            ''referral_code_snapshot'', v_payment.referral_code_snapshot,
            ''referral_code_type_snapshot'', v_payment.referral_code_type_snapshot,
            ''referral_registration_discount_snapshot_idr'', v_payment.referral_registration_discount_snapshot_idr,
            ''referral_platinum_extra_discount_snapshot_idr'', v_payment.referral_platinum_extra_discount_snapshot_idr,'
    );

    EXECUTE v_definition;

    SELECT rolname INTO v_owner_name FROM pg_catalog.pg_roles WHERE oid = v_before_owner;
    EXECUTE pg_catalog.format(
        'ALTER FUNCTION public.kdj_start_registration_payment(uuid, text) OWNER TO %I',
        v_owner_name
    );
    REVOKE ALL ON FUNCTION public.kdj_start_registration_payment(uuid, text)
        FROM PUBLIC, anon, authenticated, service_role;
    FOR v_grant IN
        SELECT * FROM pg_catalog.aclexplode(COALESCE(v_before_acl, pg_catalog.acldefault('f', v_before_owner)))
    LOOP
        IF v_grant.privilege_type <> 'EXECUTE' THEN
            CONTINUE;
        END IF;
        IF v_grant.grantee = 0 THEN
            v_grantee_sql := 'PUBLIC';
        ELSE
            SELECT pg_catalog.quote_ident(rolname) INTO v_grantee_sql
            FROM pg_catalog.pg_roles WHERE oid = v_grant.grantee;
        END IF;
        EXECUTE 'GRANT EXECUTE ON FUNCTION public.kdj_start_registration_payment(uuid, text) TO '
            || v_grantee_sql
            || CASE WHEN v_grant.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END;
    END LOOP;

    SELECT p.oid, p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_new_oid, v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = 'public.kdj_start_registration_payment(uuid,text)'::regprocedure;

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR COALESCE(v_after_acl, pg_catalog.acldefault('f', v_after_owner))
          IS DISTINCT FROM COALESCE(v_before_acl, pg_catalog.acldefault('f', v_before_owner))
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b1: new registration-payment RPC owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$create_registration_payment_with_referral$;

-- Preserve legacy RPC callers: one argument delegates to the new idempotent engine with no code.
DO $wrap_legacy_registration_payment_rpc$
DECLARE
    v_oid oid := 'public.kdj_start_registration_payment(uuid)'::regprocedure;
    v_before_owner oid;
    v_before_acl aclitem[];
    v_before_config text[];
    v_before_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
    v_definition text;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_definition IS NULL OR pg_catalog.strpos(v_definition, 'kdj_registration_payments') = 0
       OR v_before_security IS NOT TRUE THEN
        RAISE EXCEPTION 'D-03b1: legacy registration-payment RPC changed unexpectedly';
    END IF;

    EXECUTE $ddl$
        CREATE OR REPLACE FUNCTION public.kdj_start_registration_payment(p_pendaftar_id uuid)
        RETURNS jsonb
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = ''
        AS $function$
        BEGIN
            RETURN public.kdj_start_registration_payment(p_pendaftar_id, NULL::text);
        END;
        $function$
    $ddl$;

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b1: legacy RPC owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$wrap_legacy_registration_payment_rpc$;

-- Guarded D-03a1 selection patch: price and snapshot updates only; keep all gate/lock rules intact.
DO $patch_package_selection_price_snapshot$
DECLARE
    v_oid oid := 'public.kdj_select_departure_package(uuid,text)'::regprocedure;
    v_definition text;
    v_old_var text := '    v_order public.kdj_departure_orders%ROWTYPE;';
    v_new_var text := $replacement$
    v_order public.kdj_departure_orders%ROWTYPE;
    v_net_amount_idr integer;
    v_discount_amount_idr integer;$replacement$;
    v_price_anchor text := $needle$    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_FOUND_OR_INACTIVE';
    END IF;

    SELECT * INTO v_order$needle$;
    v_price_replacement text := $replacement$    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_FOUND_OR_INACTIVE';
    END IF;

    v_net_amount_idr := public.kdj_resolve_departure_package_net_price(
        p_pendaftar_id, v_pkg.id, v_pkg.base_price_idr
    );
    IF v_net_amount_idr IS NULL OR v_net_amount_idr <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID';
    END IF;
    v_discount_amount_idr := v_pkg.base_price_idr - v_net_amount_idr;

    SELECT * INTO v_order$replacement$;
    v_update_old text := $needle$        UPDATE public.kdj_departure_orders
        SET package_id = v_pkg.id,
            package_name = v_pkg.name,
            total_amount_idr = v_pkg.base_price_idr,
            remaining_amount_idr = v_pkg.base_price_idr,
            updated_at = pg_catalog.now()
        WHERE id = v_order.id$needle$;
    v_update_new text := $replacement$        UPDATE public.kdj_departure_orders
        SET package_id = v_pkg.id,
            package_name = v_pkg.name,
            base_amount_idr = v_pkg.base_price_idr,
            discount_amount_idr = v_discount_amount_idr,
            total_amount_idr = v_net_amount_idr,
            remaining_amount_idr = v_net_amount_idr,
            updated_at = pg_catalog.now()
        WHERE id = v_order.id$replacement$;
    v_insert_old text := $needle$            total_amount_idr,
            paid_amount_idr,
            remaining_amount_idr,
            payment_status,
            is_locked
        )
        VALUES (
            p_pendaftar_id,
            v_pkg.id,
            v_pkg.name,
            v_pkg.base_price_idr,
            0,
            v_pkg.base_price_idr,
            'UNPAID',
            false$needle$;
    v_insert_new text := $replacement$            total_amount_idr,
            paid_amount_idr,
            remaining_amount_idr,
            payment_status,
            is_locked,
            base_amount_idr,
            discount_amount_idr
        )
        VALUES (
            p_pendaftar_id,
            v_pkg.id,
            v_pkg.name,
            v_net_amount_idr,
            0,
            v_net_amount_idr,
            'UNPAID',
            false,
            v_pkg.base_price_idr,
            v_discount_amount_idr$replacement$;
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
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

    IF v_definition IS NULL OR v_before_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'BLOCKED_UMUM_CONSULTATION') = 0
       OR pg_catalog.strpos(v_definition, 'PACKAGE_LOCKED_INVOICE_ISSUED') = 0
       OR pg_catalog.strpos(v_definition, 'REGISTRATION_PAYMENT_NOT_PAID') = 0 THEN
        RAISE EXCEPTION 'D-03b1: latest D-03a3/D-03a1 package-selection definition/security mismatch';
    END IF;

    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old_var, '')))
        / pg_catalog.length(v_old_var) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_price_anchor, '')))
        / pg_catalog.length(v_price_anchor) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_update_old, '')))
        / pg_catalog.length(v_update_old) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_insert_old, '')))
        / pg_catalog.length(v_insert_old) <> 1 THEN
        RAISE EXCEPTION 'D-03b1: package selection source needles missing or ambiguous';
    END IF;

    v_definition := pg_catalog.replace(v_definition, v_old_var, v_new_var);
    v_definition := pg_catalog.replace(v_definition, v_price_anchor, v_price_replacement);
    v_definition := pg_catalog.replace(v_definition, v_update_old, v_update_new);
    v_definition := pg_catalog.replace(v_definition, v_insert_old, v_insert_new);
    EXECUTE v_definition;

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_after_owner IS DISTINCT FROM v_before_owner OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b1: package-selection owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_package_selection_price_snapshot$;

-- Guarded D-03a3 manual package-change patch. Order-first + plain MVCC pending-installment read is preserved.
DO $patch_admin_manual_package_price_snapshot$
DECLARE
    v_oid oid := 'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)'::regprocedure;
    v_definition text;
    v_var text := '    v_new_total_idr integer;';
    v_var_new text := $replacement$
    v_new_total_idr integer;
    v_registration_payment public.kdj_registration_payments%ROWTYPE;
    v_base_amount_idr integer;
    v_discount_amount_idr integer;$replacement$;
    v_price_old text := $needle$    v_new_total_idr := public.kdj_resolve_departure_package_net_price(
        v_order.pendaftar_id, v_package.id, v_package.base_price_idr
    );$needle$;
    v_price_new text := $replacement$    v_base_amount_idr := v_package.base_price_idr;
    v_new_total_idr := public.kdj_resolve_departure_package_net_price(
        v_order.pendaftar_id, v_package.id, v_package.base_price_idr
    );
    IF v_new_total_idr IS NULL OR v_new_total_idr <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID';
    END IF;
    v_discount_amount_idr := v_base_amount_idr - v_new_total_idr;$replacement$;
    v_update_old text := $needle$    SET package_id = v_package.id,
        package_name = v_package.name,
        total_amount_idr = v_new_total_idr,$needle$;
    v_update_new text := $replacement$    SET package_id = v_package.id,
        package_name = v_package.name,
        base_amount_idr = v_base_amount_idr,
        discount_amount_idr = v_discount_amount_idr,
        total_amount_idr = v_new_total_idr,$replacement$;
    v_snapshot_old text := $needle$        'amount_idr', v_remaining_idr,
        'total_amount_idr', v_new_total_idr,$needle$;
    v_snapshot_new text := $replacement$        'amount_idr', v_remaining_idr,
        'package_base_amount_idr', v_base_amount_idr,
        'package_discount_amount_idr', v_discount_amount_idr,
        'package_referral_code_snapshot', v_registration_payment.referral_code_snapshot,
        'package_net_amount_idr', v_new_total_idr,
        'total_amount_idr', v_new_total_idr,$replacement$;
    v_student_anchor text := $needle$    v_recipient := public.kdj_normalize_financial_document_phone(v_student.no_wa);$needle$;
    v_student_replacement text := $replacement$    SELECT * INTO v_registration_payment
    FROM public.kdj_registration_payments
    WHERE pendaftar_id = v_order.pendaftar_id
    ORDER BY created_at DESC
    LIMIT 1;

    v_recipient := public.kdj_normalize_financial_document_phone(v_student.no_wa);$replacement$;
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
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

    IF v_definition IS NULL OR v_before_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'PACKAGE_CHANGE_PENDING_INSTALLMENT_REVIEW') = 0
       OR pg_catalog.strpos(v_definition, 'FOR UPDATE') = 0 THEN
        RAISE EXCEPTION 'D-03b1: manual package-change source/security mismatch';
    END IF;
    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_var, ''))) / pg_catalog.length(v_var) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_price_old, ''))) / pg_catalog.length(v_price_old) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_update_old, ''))) / pg_catalog.length(v_update_old) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_snapshot_old, ''))) / pg_catalog.length(v_snapshot_old) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_student_anchor, ''))) / pg_catalog.length(v_student_anchor) <> 1 THEN
        RAISE EXCEPTION 'D-03b1: manual package-change source needles missing or ambiguous';
    END IF;

    v_definition := pg_catalog.replace(v_definition, v_var, v_var_new);
    v_definition := pg_catalog.replace(v_definition, v_price_old, v_price_new);
    v_definition := pg_catalog.replace(v_definition, v_update_old, v_update_new);
    v_definition := pg_catalog.replace(v_definition, v_snapshot_old, v_snapshot_new);
    v_definition := pg_catalog.replace(v_definition, v_student_anchor, v_student_replacement);
    EXECUTE v_definition;

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_after_owner IS DISTINCT FROM v_before_owner OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b1: manual package-change owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_admin_manual_package_price_snapshot$;

-- Extend existing invoice snapshot builder. The trigger still handles PACKAGE_SELECTED,
-- installment receipts and replacement invoices exactly as D-03a3; no new ledger is created.
DO $patch_departure_document_snapshot$
DECLARE
    v_oid oid := 'public.kdj_on_departure_financial_document_event()'::regprocedure;
    v_definition text;
    v_needle text := $needle$            'amount_idr', v_order.total_amount_idr,
            'total_amount_idr', v_order.total_amount_idr,$needle$;
    v_replacement text := $replacement$            'amount_idr', v_order.total_amount_idr,
            'package_base_amount_idr', COALESCE(v_order.base_amount_idr, v_order.total_amount_idr),
            'package_discount_amount_idr', COALESCE(v_order.discount_amount_idr, 0),
            'package_referral_code_snapshot', (
                SELECT payment.referral_code_snapshot
                FROM public.kdj_registration_payments AS payment
                WHERE payment.pendaftar_id = v_order.pendaftar_id
                ORDER BY payment.created_at DESC LIMIT 1
            ),
            'package_net_amount_idr', v_order.total_amount_idr,
            'total_amount_idr', v_order.total_amount_idr,$replacement$;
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
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_definition IS NULL OR v_before_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'NEW.event_type = ''PACKAGE_SELECTED''') = 0
       OR pg_catalog.strpos(v_definition, 'NEW.event_type = ''INSTALLMENT_VERIFIED''') = 0 THEN
        RAISE EXCEPTION 'D-03b1: departure document trigger definition/security mismatch';
    END IF;
    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
       / pg_catalog.length(v_needle) <> 1 THEN
        RAISE EXCEPTION 'D-03b1: departure invoice snapshot source needle missing or ambiguous';
    END IF;
    EXECUTE pg_catalog.replace(v_definition, v_needle, v_replacement);
    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_after_owner IS DISTINCT FROM v_before_owner OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b1: departure document trigger owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_departure_document_snapshot$;

-- Add immutable fee/referral details to all registration invoice and receipt snapshot variants.
DO $patch_registration_document_snapshot$
DECLARE
    v_oid oid := 'public.kdj_on_registration_financial_document_event()'::regprocedure;
    v_definition text;
    v_needle_comma text := $needle$'due_at', v_payment.deadline_at,$needle$;
    v_needle_plain text := $needle$'due_at', v_payment.deadline_at$needle$;
    v_replacement_comma text := $replacement$'base_amount_idr', v_payment.base_amount_idr,
            'discount_amount_idr', COALESCE(v_payment.discount_amount_idr, 0),
            'referral_code_snapshot', v_payment.referral_code_snapshot,
            'referral_code_type_snapshot', v_payment.referral_code_type_snapshot,
            'referral_registration_discount_snapshot_idr', v_payment.referral_registration_discount_snapshot_idr,
            'referral_platinum_extra_discount_snapshot_idr', v_payment.referral_platinum_extra_discount_snapshot_idr,
            'net_amount_idr', v_payment.amount_idr,
            'due_at', v_payment.deadline_at,$replacement$;
    v_replacement_plain text := $replacement$'due_at', v_payment.deadline_at,
            'base_amount_idr', v_payment.base_amount_idr,
            'discount_amount_idr', COALESCE(v_payment.discount_amount_idr, 0),
            'referral_code_snapshot', v_payment.referral_code_snapshot,
            'referral_code_type_snapshot', v_payment.referral_code_type_snapshot,
            'referral_registration_discount_snapshot_idr', v_payment.referral_registration_discount_snapshot_idr,
            'referral_platinum_extra_discount_snapshot_idr', v_payment.referral_platinum_extra_discount_snapshot_idr,
            'net_amount_idr', v_payment.amount_idr$replacement$;
    v_comma_matches integer;
    v_plain_matches integer;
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
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_definition IS NULL OR v_before_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'PAYMENT_REOPENED') = 0
       OR pg_catalog.strpos(v_definition, 'INITIAL_FORM_SUBMITTED') = 0 THEN
        RAISE EXCEPTION 'D-03b1: registration document trigger definition/security mismatch';
    END IF;
    v_comma_matches := (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle_comma, '')))
        / pg_catalog.length(v_needle_comma);
    v_plain_matches := (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle_plain, '')))
        / pg_catalog.length(v_needle_plain);
    IF v_comma_matches + v_plain_matches < 1 THEN
        RAISE EXCEPTION 'D-03b1: registration invoice snapshot source needle missing or ambiguous';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_needle_comma, v_replacement_comma);
    v_definition := pg_catalog.replace(v_definition, v_needle_plain, v_replacement_plain);
    EXECUTE v_definition;
    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_after_owner IS DISTINCT FROM v_before_owner OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b1: registration document trigger owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_registration_document_snapshot$;

-- Registration receipts use the existing package_total / total_paid snapshot pair.
DO $patch_registration_receipt_snapshot$
DECLARE
    v_oid oid := 'public.kdj_on_registration_financial_document_event()'::regprocedure;
    v_definition text;
    v_needle text := $needle$'package_total_amount_idr', v_payment.amount_idr,
            'total_paid_amount_idr', v_payment.amount_idr,$needle$;
    v_replacement text := $replacement$'base_amount_idr', v_payment.base_amount_idr,
            'discount_amount_idr', COALESCE(v_payment.discount_amount_idr, 0),
            'referral_code_snapshot', v_payment.referral_code_snapshot,
            'referral_code_type_snapshot', v_payment.referral_code_type_snapshot,
            'referral_registration_discount_snapshot_idr', v_payment.referral_registration_discount_snapshot_idr,
            'referral_platinum_extra_discount_snapshot_idr', v_payment.referral_platinum_extra_discount_snapshot_idr,
            'net_amount_idr', v_payment.amount_idr,
            'package_total_amount_idr', v_payment.amount_idr,
            'total_paid_amount_idr', v_payment.amount_idr,$replacement$;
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
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_definition IS NULL OR v_before_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'NEW.event_type = ''PAYMENT_VERIFIED_PAID''') = 0 THEN
        RAISE EXCEPTION 'D-03b1: registration receipt trigger definition/security mismatch';
    END IF;
    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
       / pg_catalog.length(v_needle) <> 1 THEN
        RAISE EXCEPTION 'D-03b1: registration receipt snapshot source needle missing or ambiguous';
    END IF;
    EXECUTE pg_catalog.replace(v_definition, v_needle, v_replacement);
    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_after_owner IS DISTINCT FROM v_before_owner OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b1: registration receipt trigger owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_registration_receipt_snapshot$;

-- Installment receipts retain the same immutable package base/discount/code snapshot.
DO $patch_departure_receipt_snapshot$
DECLARE
    v_oid oid := 'public.kdj_on_departure_financial_document_event()'::regprocedure;
    v_definition text;
    v_needle text := $needle$'package_total_amount_idr', v_order.total_amount_idr,$needle$;
    v_replacement text := $replacement$'package_base_amount_idr', COALESCE(v_order.base_amount_idr, v_order.total_amount_idr),
            'package_discount_amount_idr', COALESCE(v_order.discount_amount_idr, 0),
            'package_referral_code_snapshot', (
                SELECT payment.referral_code_snapshot
                FROM public.kdj_registration_payments AS payment
                WHERE payment.pendaftar_id = v_order.pendaftar_id
                ORDER BY payment.created_at DESC LIMIT 1
            ),
            'package_net_amount_idr', v_order.total_amount_idr,
            'package_total_amount_idr', v_order.total_amount_idr,
            'total_paid_amount_idr', NEW.new_paid_amount_idr,$replacement$;
    v_matches integer;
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
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_definition IS NULL OR v_before_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'NEW.event_type = ''INSTALLMENT_VERIFIED''') = 0 THEN
        RAISE EXCEPTION 'D-03b1: departure receipt trigger definition/security mismatch';
    END IF;
    v_matches := (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
        / pg_catalog.length(v_needle);
    IF v_matches <> 1 THEN
        RAISE EXCEPTION 'D-03b1: departure receipt snapshot source needle missing or ambiguous';
    END IF;
    EXECUTE pg_catalog.replace(v_definition, v_needle, v_replacement);
    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_after_owner IS DISTINCT FROM v_before_owner OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b1: departure receipt trigger owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_departure_receipt_snapshot$;

-- D-03a1 reopen remains a metadata-only update: preserve the original paid amount
-- and all immutable referral snapshots, and verify its role/security contract.
DO $guard_registration_payment_reopen_snapshot$
DECLARE
    v_oid oid := 'public.kdj_admin_reopen_registration_payment(uuid,timestamp with time zone,text,uuid)'::regprocedure;
    v_definition text;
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
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

    IF v_definition IS NULL OR v_before_security IS NOT TRUE
       OR NOT EXISTS (
            SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
            WHERE cfg = 'search_path=""'
       )
       OR pg_catalog.strpos(v_definition, 'PAYMENT_REOPEN_SUPER_ADMIN_REQUIRED') = 0
       OR pg_catalog.strpos(v_definition, 'role IN (''Super Admin'', ''Admin Keuangan'')') = 0
       OR pg_catalog.strpos(v_definition, 'deadline_at = v_new_deadline') = 0
       OR pg_catalog.strpos(v_definition, 'amount_idr =') > 0
       OR pg_catalog.strpos(v_definition, 'base_amount_idr =') > 0
       OR pg_catalog.strpos(v_definition, 'discount_amount_idr =') > 0
       OR pg_catalog.strpos(v_definition, 'referral_code_snapshot =') > 0
       OR pg_catalog.strpos(v_definition, 'referral_platinum_extra_discount_snapshot_idr =') > 0 THEN
        RAISE EXCEPTION 'D-03b1: reopen RPC must preserve amount/referral snapshots and D-03a1 gates';
    END IF;

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

    IF v_after_owner IS DISTINCT FROM v_before_owner OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b1: reopen RPC owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$guard_registration_payment_reopen_snapshot$;


COMMIT;
