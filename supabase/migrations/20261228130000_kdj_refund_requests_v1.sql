-- D-04a: controlled refund workflow, immutable refund evidence, and order lifecycle.
-- Additive-only migration. Existing payments, installments, receipts and document snapshots remain historical.
BEGIN;

-- Registration fees are explicitly non-refundable at the database boundary.
ALTER TABLE public.kdj_registration_payments
    ADD COLUMN refund_policy text NOT NULL DEFAULT 'NON_REFUNDABLE';
ALTER TABLE public.kdj_registration_payments
    ADD CONSTRAINT kdj_registration_payments_refund_policy_check
    CHECK (refund_policy = 'NON_REFUNDABLE');

-- Keep old orders as immutable business history and permit one new ACTIVE order per applicant.
ALTER TABLE public.kdj_departure_orders
    ADD COLUMN order_lifecycle_status text NOT NULL DEFAULT 'ACTIVE',
    ADD COLUMN cancelled_at timestamptz,
    ADD COLUMN cancelled_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    ADD COLUMN cancelled_reason text,
    ADD COLUMN cancelled_refund_request_id uuid;

ALTER TABLE public.kdj_departure_orders
    ADD CONSTRAINT kdj_departure_orders_lifecycle_status_check
        CHECK (order_lifecycle_status IN ('ACTIVE', 'CANCELLED')),
    ADD CONSTRAINT kdj_departure_orders_cancel_metadata_check CHECK (
        (order_lifecycle_status = 'ACTIVE'
            AND cancelled_at IS NULL
            AND cancelled_by_admin_id IS NULL
            AND cancelled_reason IS NULL
            AND cancelled_refund_request_id IS NULL)
        OR
        (order_lifecycle_status = 'CANCELLED'
            AND cancelled_at IS NOT NULL
            AND cancelled_by_admin_id IS NOT NULL
            AND cancelled_reason IS NOT NULL
            AND pg_catalog.length(pg_catalog.btrim(cancelled_reason)) >= 3
            AND cancelled_refund_request_id IS NOT NULL)
    );

-- The original UNIQUE(pendaftar_id) is the inline constraint
-- kdj_departure_orders_pendaftar_id_key. Refuse to proceed if the inspected shape changed.
DO $replace_single_order_unique$
DECLARE
    v_constraint_name text;
    v_unique_count integer;
BEGIN
    SELECT pg_catalog.count(*)
    INTO v_unique_count
    FROM pg_catalog.pg_constraint AS constraint_row
    JOIN LATERAL pg_catalog.unnest(constraint_row.conkey) AS key_column(attnum) ON true
    JOIN pg_catalog.pg_attribute AS attribute_row
      ON attribute_row.attrelid = constraint_row.conrelid
     AND attribute_row.attnum = key_column.attnum
    WHERE constraint_row.conrelid = 'public.kdj_departure_orders'::regclass
      AND constraint_row.contype = 'u'
      AND pg_catalog.cardinality(constraint_row.conkey) = 1
      AND attribute_row.attname = 'pendaftar_id';

    SELECT constraint_row.conname
    INTO v_constraint_name
    FROM pg_catalog.pg_constraint AS constraint_row
    JOIN LATERAL pg_catalog.unnest(constraint_row.conkey) AS key_column(attnum) ON true
    JOIN pg_catalog.pg_attribute AS attribute_row
      ON attribute_row.attrelid = constraint_row.conrelid
     AND attribute_row.attnum = key_column.attnum
    WHERE constraint_row.conrelid = 'public.kdj_departure_orders'::regclass
      AND constraint_row.contype = 'u'
      AND pg_catalog.cardinality(constraint_row.conkey) = 1
      AND attribute_row.attname = 'pendaftar_id';

    IF v_unique_count <> 1 OR v_constraint_name IS NULL THEN
        RAISE EXCEPTION 'D-04a: expected exactly one single-column UNIQUE(pendaftar_id) on kdj_departure_orders; found %', v_unique_count;
    END IF;

    EXECUTE pg_catalog.format(
        'ALTER TABLE public.kdj_departure_orders DROP CONSTRAINT %I',
        v_constraint_name
    );
END;
$replace_single_order_unique$;

CREATE UNIQUE INDEX kdj_departure_orders_one_active_per_applicant_uidx
    ON public.kdj_departure_orders(pendaftar_id)
    WHERE order_lifecycle_status = 'ACTIVE';

CREATE INDEX kdj_departure_orders_lifecycle_lookup_idx
    ON public.kdj_departure_orders(pendaftar_id, order_lifecycle_status, created_at DESC);

-- One refund record per decision; old rows and evidence are never hard-deleted.
CREATE TABLE public.refund_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL
        REFERENCES public.kdj_departure_orders(id) ON DELETE RESTRICT,
    pendaftar_id uuid NOT NULL
        REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    refund_type text NOT NULL
        CHECK (refund_type IN ('FULL_PACKAGE', 'PACKAGE_PRICE_DIFFERENCE')),
    exception_category text NOT NULL
        CHECK (exception_category IN ('KDJ_ERROR', 'APPROVED_EXCEPTION')),
    status text NOT NULL DEFAULT 'REQUESTED'
        CHECK (status IN ('REQUESTED', 'APPROVED', 'TRANSFERRED', 'REJECTED', 'CANCELLED')),

    source_package_id text NOT NULL
        REFERENCES public.kdj_departure_packages(id) ON DELETE RESTRICT,
    source_package_name text NOT NULL,
    source_package_base_amount_idr integer NOT NULL CHECK (source_package_base_amount_idr > 0),
    source_package_discount_amount_idr integer NOT NULL DEFAULT 0 CHECK (source_package_discount_amount_idr >= 0),
    source_order_total_amount_idr integer NOT NULL CHECK (source_order_total_amount_idr > 0),

    target_package_id text REFERENCES public.kdj_departure_packages(id) ON DELETE RESTRICT,
    target_package_name text,
    target_package_base_amount_idr integer,
    target_package_discount_amount_idr integer,
    target_package_net_amount_idr integer,

    gross_amount_idr integer NOT NULL CHECK (gross_amount_idr > 0),
    deduction_amount_idr integer NOT NULL DEFAULT 0 CHECK (deduction_amount_idr >= 0),
    net_amount_idr integer NOT NULL CHECK (net_amount_idr > 0),
    CONSTRAINT refund_requests_amount_reconciliation_check
        CHECK (gross_amount_idr = deduction_amount_idr + net_amount_idr),
    CONSTRAINT refund_requests_target_snapshot_check CHECK (
        (refund_type = 'FULL_PACKAGE'
            AND target_package_id IS NULL
            AND target_package_name IS NULL
            AND target_package_base_amount_idr IS NULL
            AND target_package_discount_amount_idr IS NULL
            AND target_package_net_amount_idr IS NULL)
        OR
        (refund_type = 'PACKAGE_PRICE_DIFFERENCE'
            AND target_package_id IS NOT NULL
            AND target_package_name IS NOT NULL
            AND target_package_base_amount_idr IS NOT NULL
            AND target_package_discount_amount_idr IS NOT NULL
            AND target_package_net_amount_idr IS NOT NULL
            AND target_package_base_amount_idr - target_package_discount_amount_idr
                = target_package_net_amount_idr)
    ),

    request_reason text NOT NULL
        CHECK (pg_catalog.length(pg_catalog.btrim(request_reason)) >= 3),
    deduction_reason text,
    decision_reason text,

    deduction_evidence_path text UNIQUE,
    deduction_evidence_filename text,
    deduction_evidence_mime text,
    deduction_evidence_size_bytes bigint,
    deduction_evidence_sha256 text,
    CONSTRAINT refund_requests_deduction_evidence_metadata_check CHECK (
        (deduction_evidence_path IS NULL
            AND deduction_evidence_filename IS NULL
            AND deduction_evidence_mime IS NULL
            AND deduction_evidence_size_bytes IS NULL
            AND deduction_evidence_sha256 IS NULL)
        OR
        (deduction_evidence_path IS NOT NULL
            AND deduction_evidence_filename IS NOT NULL
            AND deduction_evidence_mime IS NOT NULL
            AND deduction_evidence_mime IN ('application/pdf', 'image/jpeg', 'image/png')
            AND deduction_evidence_size_bytes IS NOT NULL
            AND deduction_evidence_size_bytes BETWEEN 1 AND 5242880
            AND deduction_evidence_sha256 IS NOT NULL
            AND deduction_evidence_sha256 ~ '^[0-9a-f]{64}$')
    ),
    CONSTRAINT refund_requests_deduction_reason_check CHECK (
        deduction_amount_idr = 0
        OR (deduction_reason IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(deduction_reason)) >= 3)
    ),
    CONSTRAINT refund_requests_deduction_evidence_before_approval_check CHECK (
        deduction_amount_idr = 0
        OR status NOT IN ('APPROVED', 'TRANSFERRED')
        OR deduction_evidence_path IS NOT NULL
    ),

    transfer_proof_path text UNIQUE,
    transfer_proof_filename text,
    transfer_proof_mime text,
    transfer_proof_size_bytes bigint,
    transfer_proof_sha256 text,
    CONSTRAINT refund_requests_transfer_proof_metadata_check CHECK (
        (transfer_proof_path IS NULL
            AND transfer_proof_filename IS NULL
            AND transfer_proof_mime IS NULL
            AND transfer_proof_size_bytes IS NULL
            AND transfer_proof_sha256 IS NULL)
        OR
        (transfer_proof_path IS NOT NULL
            AND transfer_proof_filename IS NOT NULL
            AND transfer_proof_mime IS NOT NULL
            AND transfer_proof_mime IN ('application/pdf', 'image/jpeg', 'image/png')
            AND transfer_proof_size_bytes IS NOT NULL
            AND transfer_proof_size_bytes BETWEEN 1 AND 5242880
            AND transfer_proof_sha256 IS NOT NULL
            AND transfer_proof_sha256 ~ '^[0-9a-f]{64}$')
    ),
    CONSTRAINT refund_requests_transfer_proof_required_check CHECK (
        status <> 'TRANSFERRED' OR transfer_proof_path IS NOT NULL
    ),

    requested_by_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
    requested_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    decided_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    decided_at timestamptz,
    transferred_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    transferred_at timestamptz,

    idempotency_key text NOT NULL UNIQUE
        CHECK (pg_catalog.length(pg_catalog.btrim(idempotency_key)) BETWEEN 8 AND 128),
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),

    CONSTRAINT refund_requests_decision_audit_check CHECK (
        (status = 'REQUESTED' AND decided_by_admin_id IS NULL AND decided_at IS NULL)
        OR
        (status IN ('APPROVED', 'REJECTED', 'CANCELLED')
            AND decided_by_admin_id IS NOT NULL AND decided_at IS NOT NULL)
        OR
        (status = 'TRANSFERRED'
            AND decided_by_admin_id IS NOT NULL AND decided_at IS NOT NULL
            AND transferred_by_admin_id IS NOT NULL AND transferred_at IS NOT NULL)
    ),
    CONSTRAINT refund_requests_decision_reason_check CHECK (
        status NOT IN ('REJECTED', 'CANCELLED')
        OR (decision_reason IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(decision_reason)) >= 3)
    )
);

CREATE UNIQUE INDEX refund_requests_one_active_per_order_uidx
    ON public.refund_requests(order_id)
    WHERE status IN ('REQUESTED', 'APPROVED');
CREATE INDEX refund_requests_owner_history_idx
    ON public.refund_requests(pendaftar_id, requested_at DESC);
CREATE INDEX refund_requests_order_history_idx
    ON public.refund_requests(order_id, requested_at DESC);

ALTER TABLE public.kdj_departure_orders
    ADD CONSTRAINT kdj_departure_orders_cancelled_refund_fk
    FOREIGN KEY (cancelled_refund_request_id)
    REFERENCES public.refund_requests(id) ON DELETE RESTRICT;

ALTER TABLE public.kdj_departure_payment_events
    ADD COLUMN refund_request_id uuid
        REFERENCES public.refund_requests(id) ON DELETE RESTRICT;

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
        'H45_EXCEPTION_INVALIDATED_BY_DATE_CHANGE',
        'PACKAGE_CHANGED_MANUAL',
        'REFUND_REQUESTED',
        'REFUND_APPROVED',
        'REFUND_REJECTED',
        'REFUND_CANCELLED',
        'REFUND_TRANSFERRED'
    ));

-- RLS and privileges: only service-role backed server routes and SECURITY DEFINER RPCs.
ALTER TABLE public.refund_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.refund_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.refund_requests TO service_role;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.refund_requests FROM service_role;

CREATE OR REPLACE FUNCTION public.kdj_prevent_refund_request_hard_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'REFUND_REQUEST_HARD_DELETE_FORBIDDEN';
END;
$function$;

CREATE TRIGGER trg_kdj_prevent_refund_request_hard_delete
BEFORE DELETE ON public.refund_requests
FOR EACH ROW EXECUTE FUNCTION public.kdj_prevent_refund_request_hard_delete();

REVOKE ALL ON FUNCTION public.kdj_prevent_refund_request_hard_delete() FROM PUBLIC, anon, authenticated, service_role;

-- Private evidence bucket. Restrictive storage policy prevents either user role
-- from accessing this bucket even if another permissive storage policy exists.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'kdj-refund-evidence',
    'kdj-refund-evidence',
    false,
    5242880,
    ARRAY['application/pdf', 'image/jpeg', 'image/png']::text[]
)
ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    public = false,
    file_size_limit = 5242880,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS kdj_refund_evidence_deny_user_roles ON storage.objects;
CREATE POLICY kdj_refund_evidence_deny_user_roles
ON storage.objects
AS RESTRICTIVE
FOR ALL
TO anon, authenticated
USING (bucket_id <> 'kdj-refund-evidence')
WITH CHECK (bucket_id <> 'kdj-refund-evidence');

-- Create a refund request from verified installments only. Lock order is identical
-- to D-03a3: Admin SHARE -> order UPDATE -> pending-installment MVCC read -> invoices UPDATE locks.
CREATE OR REPLACE FUNCTION public.kdj_admin_create_refund_request(
    p_order_id uuid,
    p_refund_type text,
    p_exception_category text,
    p_target_package_id text,
    p_deduction_amount_idr integer,
    p_deduction_reason text,
    p_request_reason text,
    p_idempotency_key text,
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
    v_student public.pendaftar%ROWTYPE;
    v_target public.kdj_departure_packages%ROWTYPE;
    v_existing public.refund_requests%ROWTYPE;
    v_refund public.refund_requests%ROWTYPE;
    v_verified_paid integer;
    v_target_net integer;
    v_target_discount integer;
    v_gross integer;
    v_deduction integer;
    v_net integer;
BEGIN
    IF p_order_id IS NULL OR p_actor_admin_id IS NULL
       OR p_refund_type IS NULL OR p_refund_type NOT IN ('FULL_PACKAGE', 'PACKAGE_PRICE_DIFFERENCE')
       OR p_exception_category IS NULL OR p_exception_category NOT IN ('KDJ_ERROR', 'APPROVED_EXCEPTION')
       OR p_deduction_amount_idr IS NULL OR p_deduction_amount_idr < 0
       OR p_request_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_request_reason)) NOT BETWEEN 3 AND 1000
       OR p_idempotency_key IS NULL OR pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) NOT BETWEEN 8 AND 128
       OR (p_deduction_amount_idr > 0 AND (p_deduction_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_deduction_reason)) < 3))
       OR (p_refund_type = 'FULL_PACKAGE' AND p_target_package_id IS NOT NULL)
       OR (p_refund_type = 'PACKAGE_PRICE_DIFFERENCE' AND NULLIF(pg_catalog.btrim(p_target_package_id), '') IS NULL) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_REFUND_REQUEST_PARAMETERS';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Keuangan')
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'REFUND_ADMIN_ROLE_REQUIRED';
    END IF;

    SELECT * INTO v_existing
    FROM public.refund_requests
    WHERE idempotency_key = pg_catalog.btrim(p_idempotency_key);
    IF FOUND THEN
        IF v_existing.order_id IS DISTINCT FROM p_order_id
           OR v_existing.refund_type IS DISTINCT FROM p_refund_type
           OR v_existing.exception_category IS DISTINCT FROM p_exception_category THEN
            RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'REFUND_IDEMPOTENCY_KEY_CONFLICT';
        END IF;
        RETURN pg_catalog.jsonb_build_object('success', true, 'idempotent_replay', true, 'refund', pg_catalog.to_jsonb(v_existing));
    END IF;

    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE id = p_order_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;
    IF v_order.order_lifecycle_status <> 'ACTIVE' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_ORDER_NOT_ACTIVE';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.kdj_departure_installments
        WHERE order_id = v_order.id AND status = 'PENDING_VERIFICATION'
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_PENDING_INSTALLMENT_REVIEW';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.refund_requests
        WHERE order_id = v_order.id AND status IN ('REQUESTED', 'APPROVED')
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'REFUND_ACTIVE_REQUEST_EXISTS';
    END IF;

    PERFORM document_row.id
    FROM public.kdj_financial_documents AS document_row
    WHERE document_row.departure_order_id = v_order.id
      AND document_row.document_type = 'INVOICE'
      AND document_row.status IN ('ISSUED', 'PAID')
    ORDER BY document_row.issued_at, document_row.id
    FOR UPDATE;

    SELECT COALESCE(pg_catalog.sum(installment.amount_idr), 0)::integer
    INTO v_verified_paid
    FROM public.kdj_departure_installments AS installment
    WHERE installment.order_id = v_order.id
      AND installment.status = 'VERIFIED';

    IF v_verified_paid <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_NO_VERIFIED_PACKAGE_PAYMENT';
    END IF;

    v_gross := v_verified_paid;
    IF p_refund_type = 'PACKAGE_PRICE_DIFFERENCE' THEN
        SELECT * INTO v_student
        FROM public.pendaftar
        WHERE id = v_order.pendaftar_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND';
        END IF;

        SELECT * INTO v_target
        FROM public.kdj_departure_packages
        WHERE id = p_target_package_id AND is_active IS TRUE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_TARGET_PACKAGE_NOT_FOUND_OR_INACTIVE';
        END IF;

        IF NOT public.kdj_is_departure_package_eligible(
            v_target.id, v_student.pilihan_kampus, v_student.pilihan_jurusan
        ) THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR';
        END IF;

        v_target_net := public.kdj_resolve_departure_package_net_price(
            v_order.pendaftar_id, v_target.id, v_target.base_price_idr
        );
        IF v_target_net IS NULL OR v_target_net <= 0 THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_TARGET_PACKAGE_NET_PRICE_INVALID';
        END IF;

        IF v_target_net >= v_verified_paid THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_TARGET_NOT_BELOW_VERIFIED_PAID_USE_D03A3';
        END IF;

        v_gross := v_verified_paid - v_target_net;
        v_target_discount := v_target.base_price_idr - v_target_net;
    END IF;

    v_deduction := p_deduction_amount_idr;
    v_net := v_gross - v_deduction;
    IF v_gross <= 0 OR v_net <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_NET_AMOUNT_MUST_BE_POSITIVE';
    END IF;

    INSERT INTO public.refund_requests (
        order_id, pendaftar_id, refund_type, exception_category, status,
        source_package_id, source_package_name, source_package_base_amount_idr,
        source_package_discount_amount_idr, source_order_total_amount_idr,
        target_package_id, target_package_name, target_package_base_amount_idr,
        target_package_discount_amount_idr, target_package_net_amount_idr,
        gross_amount_idr, deduction_amount_idr, net_amount_idr,
        request_reason, deduction_reason, requested_by_admin_id, requested_at,
        idempotency_key
    )
    VALUES (
        v_order.id, v_order.pendaftar_id, p_refund_type, p_exception_category, 'REQUESTED',
        v_order.package_id, v_order.package_name, v_order.base_amount_idr,
        v_order.discount_amount_idr, v_order.total_amount_idr,
        CASE WHEN p_refund_type = 'PACKAGE_PRICE_DIFFERENCE' THEN v_target.id ELSE NULL END,
        CASE WHEN p_refund_type = 'PACKAGE_PRICE_DIFFERENCE' THEN v_target.name ELSE NULL END,
        CASE WHEN p_refund_type = 'PACKAGE_PRICE_DIFFERENCE' THEN v_target.base_price_idr ELSE NULL END,
        CASE WHEN p_refund_type = 'PACKAGE_PRICE_DIFFERENCE' THEN v_target_discount ELSE NULL END,
        CASE WHEN p_refund_type = 'PACKAGE_PRICE_DIFFERENCE' THEN v_target_net ELSE NULL END,
        v_gross, v_deduction, v_net,
        pg_catalog.btrim(p_request_reason),
        CASE WHEN v_deduction > 0 THEN pg_catalog.btrim(p_deduction_reason) ELSE NULL END,
        v_admin.id, pg_catalog.now(), pg_catalog.btrim(p_idempotency_key)
    )
    RETURNING * INTO v_refund;

    INSERT INTO public.kdj_departure_payment_events (
        order_id, pendaftar_id, event_type, amount_idr,
        previous_paid_amount_idr, new_paid_amount_idr, remaining_amount_idr,
        actor_type, actor_admin_id, actor_role, reason, refund_request_id, note
    )
    VALUES (
        v_order.id, v_order.pendaftar_id, 'REFUND_REQUESTED', v_gross,
        v_order.paid_amount_idr, v_order.paid_amount_idr, v_order.remaining_amount_idr,
        'ADMIN', v_admin.id, v_admin.role, pg_catalog.btrim(p_request_reason),
        v_refund.id, 'Pengajuan refund pengecualian dibuat oleh ' || v_admin.role || '.'
    );

    RETURN pg_catalog.jsonb_build_object('success', true, 'refund', pg_catalog.to_jsonb(v_refund));
END;
$function$;

-- Attach immutable metadata for a deduction reason (REQUESTED) or bank-transfer proof (APPROVED).
CREATE OR REPLACE FUNCTION public.kdj_admin_attach_refund_evidence(
    p_refund_request_id uuid,
    p_evidence_type text,
    p_storage_path text,
    p_original_filename text,
    p_mime_type text,
    p_size_bytes bigint,
    p_sha256 text,
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_refund public.refund_requests%ROWTYPE;
    v_order public.kdj_departure_orders%ROWTYPE;
BEGIN
    IF p_refund_request_id IS NULL OR p_actor_admin_id IS NULL
       OR p_evidence_type IS NULL OR p_evidence_type NOT IN ('DEDUCTION', 'TRANSFER')
       OR p_storage_path IS NULL
       OR p_storage_path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/(DEDUCTION|TRANSFER)/[0-9a-f-]{36}[.](pdf|jpg|png)$'
       OR p_original_filename IS NULL OR pg_catalog.length(pg_catalog.btrim(p_original_filename)) NOT BETWEEN 1 AND 255
       OR p_mime_type IS NULL OR p_mime_type NOT IN ('application/pdf', 'image/jpeg', 'image/png')
       OR p_size_bytes IS NULL OR p_size_bytes NOT BETWEEN 1 AND 5242880
       OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_REFUND_EVIDENCE_METADATA';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id AND is_active IS TRUE AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Keuangan')
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'REFUND_ADMIN_ROLE_REQUIRED';
    END IF;

    SELECT * INTO v_refund
    FROM public.refund_requests
    WHERE id = p_refund_request_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REFUND_REQUEST_NOT_FOUND';
    END IF;

    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE id = v_refund.order_id
    FOR UPDATE;
    IF NOT FOUND OR v_order.order_lifecycle_status <> 'ACTIVE' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_ORDER_NOT_ACTIVE';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.kdj_departure_installments
        WHERE order_id = v_order.id AND status = 'PENDING_VERIFICATION'
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_PENDING_INSTALLMENT_REVIEW';
    END IF;

    PERFORM document_row.id
    FROM public.kdj_financial_documents AS document_row
    WHERE document_row.departure_order_id = v_order.id
      AND document_row.document_type = 'INVOICE'
      AND document_row.status IN ('ISSUED', 'PAID')
    ORDER BY document_row.issued_at, document_row.id
    FOR UPDATE;

    SELECT * INTO v_refund
    FROM public.refund_requests
    WHERE id = p_refund_request_id
    FOR UPDATE;

    IF p_storage_path NOT LIKE v_refund.pendaftar_id::text || '/' || v_refund.id::text || '/' || p_evidence_type || '/%' THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'REFUND_EVIDENCE_PATH_OWNER_MISMATCH';
    END IF;

    IF p_evidence_type = 'DEDUCTION' THEN
        IF v_refund.status <> 'REQUESTED' OR v_refund.deduction_amount_idr <= 0 THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_DEDUCTION_EVIDENCE_NOT_ACCEPTED_IN_CURRENT_STATE';
        END IF;
        UPDATE public.refund_requests
        SET deduction_evidence_path = p_storage_path,
            deduction_evidence_filename = pg_catalog.btrim(p_original_filename),
            deduction_evidence_mime = p_mime_type,
            deduction_evidence_size_bytes = p_size_bytes,
            deduction_evidence_sha256 = p_sha256,
            updated_at = pg_catalog.now()
        WHERE id = v_refund.id
        RETURNING * INTO v_refund;
    ELSE
        IF v_refund.status <> 'APPROVED' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_TRANSFER_EVIDENCE_NOT_ACCEPTED_IN_CURRENT_STATE';
        END IF;
        UPDATE public.refund_requests
        SET transfer_proof_path = p_storage_path,
            transfer_proof_filename = pg_catalog.btrim(p_original_filename),
            transfer_proof_mime = p_mime_type,
            transfer_proof_size_bytes = p_size_bytes,
            transfer_proof_sha256 = p_sha256,
            updated_at = pg_catalog.now()
        WHERE id = v_refund.id
        RETURNING * INTO v_refund;
    END IF;

    RETURN pg_catalog.jsonb_build_object('success', true, 'refund', pg_catalog.to_jsonb(v_refund));
END;
$function$;

-- A single Super Admin OR Admin Keuangan decides each request; no two-person approval.
CREATE OR REPLACE FUNCTION public.kdj_admin_decide_refund_request(
    p_refund_request_id uuid,
    p_action text,
    p_decision_reason text,
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_refund public.refund_requests%ROWTYPE;
    v_order public.kdj_departure_orders%ROWTYPE;
    v_event_type text;
    v_new_status text;
BEGIN
    IF p_refund_request_id IS NULL OR p_actor_admin_id IS NULL
       OR p_action IS NULL OR p_action NOT IN ('APPROVE', 'REJECT', 'CANCEL')
       OR (p_action IN ('REJECT', 'CANCEL')
           AND (p_decision_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_decision_reason)) < 3))
       OR (p_decision_reason IS NOT NULL AND pg_catalog.length(pg_catalog.btrim(p_decision_reason)) > 1000) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_REFUND_DECISION_PARAMETERS';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id AND is_active IS TRUE AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Keuangan')
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'REFUND_ADMIN_ROLE_REQUIRED';
    END IF;

    SELECT * INTO v_refund
    FROM public.refund_requests
    WHERE id = p_refund_request_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REFUND_REQUEST_NOT_FOUND';
    END IF;

    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE id = v_refund.order_id
    FOR UPDATE;
    IF NOT FOUND OR v_order.order_lifecycle_status <> 'ACTIVE' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_ORDER_NOT_ACTIVE';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.kdj_departure_installments
        WHERE order_id = v_order.id AND status = 'PENDING_VERIFICATION'
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_PENDING_INSTALLMENT_REVIEW';
    END IF;

    PERFORM document_row.id
    FROM public.kdj_financial_documents AS document_row
    WHERE document_row.departure_order_id = v_order.id
      AND document_row.document_type = 'INVOICE'
      AND document_row.status IN ('ISSUED', 'PAID')
    ORDER BY document_row.issued_at, document_row.id
    FOR UPDATE;

    SELECT * INTO v_refund
    FROM public.refund_requests
    WHERE id = p_refund_request_id
    FOR UPDATE;

    IF p_action = 'APPROVE' THEN
        IF v_refund.status <> 'REQUESTED' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_REQUEST_NOT_PENDING';
        END IF;
        IF v_refund.deduction_amount_idr > 0
           AND (v_refund.deduction_reason IS NULL OR v_refund.deduction_evidence_path IS NULL) THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'REFUND_DEDUCTION_EVIDENCE_REQUIRED_BEFORE_APPROVAL';
        END IF;
        v_new_status := 'APPROVED';
        v_event_type := 'REFUND_APPROVED';
    ELSIF p_action = 'REJECT' THEN
        IF v_refund.status <> 'REQUESTED' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_REQUEST_NOT_PENDING';
        END IF;
        v_new_status := 'REJECTED';
        v_event_type := 'REFUND_REJECTED';
    ELSE
        IF v_refund.status NOT IN ('REQUESTED', 'APPROVED') THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_REQUEST_CANNOT_BE_CANCELLED';
        END IF;
        v_new_status := 'CANCELLED';
        v_event_type := 'REFUND_CANCELLED';
    END IF;

    UPDATE public.refund_requests
    SET status = v_new_status,
        decision_reason = CASE WHEN p_decision_reason IS NULL
            THEN decision_reason ELSE pg_catalog.btrim(p_decision_reason) END,
        decided_by_admin_id = v_admin.id,
        decided_at = pg_catalog.now(),
        updated_at = pg_catalog.now()
    WHERE id = v_refund.id
    RETURNING * INTO v_refund;

    INSERT INTO public.kdj_departure_payment_events (
        order_id, pendaftar_id, event_type, amount_idr,
        previous_paid_amount_idr, new_paid_amount_idr, remaining_amount_idr,
        actor_type, actor_admin_id, actor_role, reason, refund_request_id, note
    )
    VALUES (
        v_order.id, v_order.pendaftar_id, v_event_type, v_refund.net_amount_idr,
        v_order.paid_amount_idr, v_order.paid_amount_idr, v_order.remaining_amount_idr,
        'ADMIN', v_admin.id, v_admin.role,
        COALESCE(NULLIF(pg_catalog.btrim(p_decision_reason), ''), 'Refund disetujui.'),
        v_refund.id, 'Perubahan status refund menjadi ' || v_new_status || '.'
    );

    RETURN pg_catalog.jsonb_build_object('success', true, 'refund', pg_catalog.to_jsonb(v_refund));
END;
$function$;

-- Complete transfer atomically: close the old order or settle the lower-priced
-- target package, preserve old installment/receipt history, and VOID old invoices.
CREATE OR REPLACE FUNCTION public.kdj_admin_complete_refund_transfer(
    p_refund_request_id uuid,
    p_actor_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_refund public.refund_requests%ROWTYPE;
    v_order public.kdj_departure_orders%ROWTYPE;
    v_document record;
    v_previous_status text;
    v_now timestamptz := pg_catalog.now();
BEGIN
    IF p_refund_request_id IS NULL OR p_actor_admin_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_REFUND_TRANSFER_PARAMETERS';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id AND is_active IS TRUE AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Keuangan')
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'REFUND_ADMIN_ROLE_REQUIRED';
    END IF;

    SELECT * INTO v_refund
    FROM public.refund_requests
    WHERE id = p_refund_request_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REFUND_REQUEST_NOT_FOUND';
    END IF;

    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE id = v_refund.order_id
    FOR UPDATE;
    IF NOT FOUND OR v_order.order_lifecycle_status <> 'ACTIVE' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_ORDER_NOT_ACTIVE';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.kdj_departure_installments
        WHERE order_id = v_order.id AND status = 'PENDING_VERIFICATION'
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_PENDING_INSTALLMENT_REVIEW';
    END IF;

    PERFORM document_row.id
    FROM public.kdj_financial_documents AS document_row
    WHERE document_row.departure_order_id = v_order.id
      AND document_row.document_type = 'INVOICE'
      AND document_row.status IN ('ISSUED', 'PAID')
    ORDER BY document_row.issued_at, document_row.id
    FOR UPDATE;

    SELECT * INTO v_refund
    FROM public.refund_requests
    WHERE id = p_refund_request_id
    FOR UPDATE;

    IF v_refund.status <> 'APPROVED' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REFUND_NOT_APPROVED';
    END IF;
    IF v_refund.transfer_proof_path IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'REFUND_TRANSFER_PROOF_REQUIRED';
    END IF;
    IF v_refund.deduction_amount_idr > 0 AND v_refund.deduction_evidence_path IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'REFUND_DEDUCTION_EVIDENCE_REQUIRED';
    END IF;

    UPDATE public.refund_requests
    SET status = 'TRANSFERRED',
        transferred_by_admin_id = v_admin.id,
        transferred_at = v_now,
        updated_at = v_now
    WHERE id = v_refund.id
    RETURNING * INTO v_refund;

    IF v_refund.refund_type = 'FULL_PACKAGE' THEN
        UPDATE public.kdj_departure_orders
        SET order_lifecycle_status = 'CANCELLED',
            cancelled_at = v_now,
            cancelled_by_admin_id = v_admin.id,
            cancelled_reason = COALESCE(
                NULLIF(pg_catalog.btrim(v_refund.decision_reason), ''),
                v_refund.request_reason
            ),
            cancelled_refund_request_id = v_refund.id,
            updated_at = v_now
        WHERE id = v_order.id
        RETURNING * INTO v_order;
    ELSE
        UPDATE public.kdj_departure_orders
        SET package_id = v_refund.target_package_id,
            package_name = v_refund.target_package_name,
            base_amount_idr = v_refund.target_package_base_amount_idr,
            discount_amount_idr = v_refund.target_package_discount_amount_idr,
            total_amount_idr = v_refund.target_package_net_amount_idr,
            paid_amount_idr = v_refund.target_package_net_amount_idr,
            remaining_amount_idr = 0,
            payment_status = 'PAID',
            is_locked = true,
            fully_paid_at = COALESCE(fully_paid_at, v_now),
            updated_at = v_now
        WHERE id = v_order.id
        RETURNING * INTO v_order;
    END IF;

    -- Deterministic order lock above; invoice locks use issued_at/id order.
    FOR v_document IN
        SELECT id, status
        FROM public.kdj_financial_documents
        WHERE departure_order_id = v_order.id
          AND document_type = 'INVOICE'
          AND status IN ('ISSUED', 'PAID')
        ORDER BY issued_at, id
        FOR UPDATE
    LOOP
        v_previous_status := v_document.status;
        UPDATE public.kdj_financial_documents
        SET status = 'VOID',
            updated_at = v_now
        WHERE id = v_document.id;

        INSERT INTO public.kdj_financial_document_events (
            document_id, event_type, previous_status, new_status,
            actor_type, actor_admin_id, reason, metadata
        )
        VALUES (
            v_document.id, 'VOIDED', v_previous_status, 'VOID',
            'ADMIN', v_admin.id,
            'Invoice paket di-VOID setelah refund ditransfer.',
            pg_catalog.jsonb_build_object(
                'refund_request_id', v_refund.id,
                'refund_type', v_refund.refund_type,
                'net_refund_amount_idr', v_refund.net_amount_idr
            )
        );
    END LOOP;

    INSERT INTO public.kdj_departure_payment_events (
        order_id, pendaftar_id, event_type, amount_idr,
        previous_paid_amount_idr, new_paid_amount_idr, remaining_amount_idr,
        actor_type, actor_admin_id, actor_role, reason, refund_request_id, note
    )
    VALUES (
        v_order.id, v_order.pendaftar_id, 'REFUND_TRANSFERRED', v_refund.net_amount_idr,
        CASE WHEN v_refund.refund_type = 'FULL_PACKAGE' THEN v_order.paid_amount_idr ELSE v_refund.gross_amount_idr + v_refund.target_package_net_amount_idr END,
        v_order.paid_amount_idr, v_order.remaining_amount_idr,
        'ADMIN', v_admin.id, v_admin.role,
        COALESCE(NULLIF(pg_catalog.btrim(v_refund.decision_reason), ''), v_refund.request_reason),
        v_refund.id, 'Refund sebesar net ' || v_refund.net_amount_idr::text || ' telah ditransfer.'
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'refund', pg_catalog.to_jsonb(v_refund),
        'order', pg_catalog.to_jsonb(v_order),
        'voided_invoices', true,
        'new_order_selection_allowed', v_refund.refund_type = 'FULL_PACKAGE'
    );
END;
$function$;

-- Every D-04a RPC is callable only through the service-role server boundary.
REVOKE ALL ON FUNCTION public.kdj_admin_create_refund_request(uuid, text, text, text, integer, text, text, text, uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_attach_refund_evidence(uuid, text, text, text, text, bigint, text, uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_decide_refund_request(uuid, text, text, uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_complete_refund_transfer(uuid, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_create_refund_request(uuid, text, text, text, integer, text, text, text, uuid)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_attach_refund_evidence(uuid, text, text, text, text, bigint, text, uuid)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_decide_refund_request(uuid, text, text, uuid)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_complete_refund_transfer(uuid, uuid)
    TO service_role;

-- Patch the latest D-03b2 package-selection RPC: ignore historical CANCELLED orders
-- and insert a new order UUID. All D-03a1 gates, D-03b1 snapshots and D-03b2 eligibility remain.
DO $patch_select_departure_package_active_order$
DECLARE
    v_oid oid := 'public.kdj_select_departure_package(uuid,text)'::pg_catalog.regprocedure;
    v_definition text;
    v_needle text := $needle$    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE pendaftar_id = p_pendaftar_id
    FOR UPDATE;$needle$;
    v_replacement text := $replacement$    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE pendaftar_id = p_pendaftar_id
      AND order_lifecycle_status = 'ACTIVE'
    FOR UPDATE;$replacement$;
    v_owner oid;
    v_acl aclitem[];
    v_config text[];
    v_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_owner, v_acl, v_config, v_security
    FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_definition IS NULL OR v_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_config, ARRAY[]::text[])) cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'BLOCKED_UMUM_CONSULTATION') = 0
       OR pg_catalog.strpos(v_definition, 'REGISTRATION_PAYMENT_NOT_PAID') = 0
       OR pg_catalog.strpos(v_definition, 'REQUIRED_DOCUMENTS_NOT_APPROVED') = 0
       OR pg_catalog.strpos(v_definition, 'PACKAGE_LOCKED_INVOICE_ISSUED') = 0
       OR pg_catalog.strpos(v_definition, 'kdj_is_departure_package_eligible') = 0
       OR pg_catalog.strpos(v_definition, 'kdj_resolve_departure_package_net_price') = 0 THEN
        RAISE EXCEPTION 'D-04a: latest D-03b2 package-selection function/security mismatch';
    END IF;
    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
       / pg_catalog.length(v_needle) <> 1 THEN
        RAISE EXCEPTION 'D-04a: active-order selection anchor missing or ambiguous';
    END IF;
    EXECUTE pg_catalog.replace(v_definition, v_needle, v_replacement);
    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_after_owner IS DISTINCT FROM v_owner OR v_after_acl IS DISTINCT FROM v_acl
       OR v_after_config IS DISTINCT FROM v_config OR v_after_security IS DISTINCT FROM v_security THEN
        RAISE EXCEPTION 'D-04a: package-selection owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_select_departure_package_active_order$;

-- Patch the latest D-03a2 installment submit function. It remains order-first and
-- checks active refunds only after the order lock, without locking installment rows.
DO $patch_submit_installment_active_order_and_refund_gate$
DECLARE
    v_oid oid := 'public.kdj_submit_departure_installment(uuid,integer,text,text,text,bigint,text)'::pg_catalog.regprocedure;
    v_definition text;
    v_needle text := $needle$    FROM public.kdj_departure_orders
    WHERE pendaftar_id = p_pendaftar_id
    FOR UPDATE;$needle$;
    v_replacement text := $replacement$    FROM public.kdj_departure_orders
    WHERE pendaftar_id = p_pendaftar_id
      AND order_lifecycle_status = 'ACTIVE'
    FOR UPDATE;$replacement$;
    v_after_needle text := $needle$    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;$needle$;
    v_after_replacement text := $replacement$    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.refund_requests
        WHERE order_id = v_order.id AND status IN ('REQUESTED', 'APPROVED')
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ACTIVE_REFUND_REQUEST_BLOCKS_INSTALLMENT';
    END IF;$replacement$;
    v_owner oid;
    v_acl aclitem[];
    v_config text[];
    v_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_owner, v_acl, v_config, v_security
    FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_definition IS NULL OR v_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_config, ARRAY[]::text[])) cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'H45_FULL_PAYMENT_REQUIRED') = 0
       OR pg_catalog.strpos(v_definition, 'HAS_PENDING_INSTALLMENT_UNDER_REVIEW') = 0 THEN
        RAISE EXCEPTION 'D-04a: latest D-03a2 installment-submit function/security mismatch';
    END IF;
    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
       / pg_catalog.length(v_needle) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_after_needle, '')))
       / pg_catalog.length(v_after_needle) <> 1 THEN
        RAISE EXCEPTION 'D-04a: installment-submit source anchor missing or ambiguous';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_needle, v_replacement);
    v_definition := pg_catalog.replace(v_definition, v_after_needle, v_after_replacement);
    EXECUTE v_definition;
    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_after_owner IS DISTINCT FROM v_owner OR v_after_acl IS DISTINCT FROM v_acl
       OR v_after_config IS DISTINCT FROM v_config OR v_after_security IS DISTINCT FROM v_security THEN
        RAISE EXCEPTION 'D-04a: installment-submit owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_submit_installment_active_order_and_refund_gate$;

-- Patch the latest D-03b2 manual package-change function. Preserve the mandatory
-- Admin -> order -> plain-MVCC pending check -> deterministic invoice lock sequence.
DO $patch_admin_change_package_active_refund_gate$
DECLARE
    v_oid oid := 'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)'::pg_catalog.regprocedure;
    v_definition text;
    v_order_needle text := $needle$    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;

    IF v_order.package_id IS DISTINCT FROM p_expected_package_id
       OR v_order.total_amount_idr IS DISTINCT FROM p_expected_total_amount_idr THEN$needle$;
    v_order_replacement text := $replacement$    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;
    IF v_order.order_lifecycle_status <> 'ACTIVE' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_CHANGE_ORDER_NOT_ACTIVE';
    END IF;

    IF v_order.package_id IS DISTINCT FROM p_expected_package_id
       OR v_order.total_amount_idr IS DISTINCT FROM p_expected_total_amount_idr THEN$replacement$;
    v_refund_anchor text := $needle$    v_previous_package_id := v_order.package_id;$needle$;
    v_refund_replacement text := $replacement$    IF EXISTS (
        SELECT 1 FROM public.refund_requests
        WHERE order_id = v_order.id AND status IN ('REQUESTED', 'APPROVED')
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ACTIVE_REFUND_REQUEST_BLOCKS_PACKAGE_CHANGE';
    END IF;

    v_previous_package_id := v_order.package_id;$replacement$;
    v_owner oid;
    v_acl aclitem[];
    v_config text[];
    v_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_owner, v_acl, v_config, v_security
    FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_definition IS NULL OR v_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_config, ARRAY[]::text[])) cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'PACKAGE_CHANGE_PENDING_INSTALLMENT_REVIEW') = 0
       OR pg_catalog.strpos(v_definition, 'kdj_is_departure_package_eligible') = 0
       OR pg_catalog.strpos(v_definition, 'kdj_resolve_departure_package_net_price') = 0
       OR pg_catalog.strpos(v_definition, 'FOR UPDATE') = 0 THEN
        RAISE EXCEPTION 'D-04a: latest D-03b2 admin package-change function/security mismatch';
    END IF;
    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_order_needle, '')))
       / pg_catalog.length(v_order_needle) <> 1
       OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_refund_anchor, '')))
       / pg_catalog.length(v_refund_anchor) <> 1 THEN
        RAISE EXCEPTION 'D-04a: manual package-change patch anchors missing or ambiguous';
    END IF;
    v_definition := pg_catalog.replace(v_definition, v_order_needle, v_order_replacement);
    v_definition := pg_catalog.replace(v_definition, v_refund_anchor, v_refund_replacement);
    EXECUTE v_definition;
    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_after_owner IS DISTINCT FROM v_owner OR v_after_acl IS DISTINCT FROM v_acl
       OR v_after_config IS DISTINCT FROM v_config OR v_after_security IS DISTINCT FROM v_security THEN
        RAISE EXCEPTION 'D-04a: admin package-change owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_admin_change_package_active_refund_gate$;

-- A cancelled order is invisible to the H-45 per-order read model.
DO $patch_h45_status_active_order$
DECLARE
    v_oid oid := 'public.kdj_get_departure_h45_followup_status(uuid)'::pg_catalog.regprocedure;
    v_definition text;
    v_needle text := $needle$    FROM public.kdj_departure_orders
    WHERE id = p_order_id;$needle$;
    v_replacement text := $replacement$    FROM public.kdj_departure_orders
    WHERE id = p_order_id
      AND order_lifecycle_status = 'ACTIVE';$replacement$;
    v_owner oid;
    v_acl aclitem[];
    v_config text[];
    v_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_owner, v_acl, v_config, v_security
    FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_definition IS NULL OR v_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_config, ARRAY[]::text[])) cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'h45_due_date') = 0
       OR pg_catalog.strpos(v_definition, 'payment_restriction_applies') = 0 THEN
        RAISE EXCEPTION 'D-04a: latest H-45 per-order function/security mismatch';
    END IF;
    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
       / pg_catalog.length(v_needle) <> 1 THEN
        RAISE EXCEPTION 'D-04a: H-45 active-order source anchor missing or ambiguous';
    END IF;
    EXECUTE pg_catalog.replace(v_definition, v_needle, v_replacement);
    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_after_owner IS DISTINCT FROM v_owner OR v_after_acl IS DISTINCT FROM v_acl
       OR v_after_config IS DISTINCT FROM v_config OR v_after_security IS DISTINCT FROM v_security THEN
        RAISE EXCEPTION 'D-04a: H-45 owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_h45_status_active_order$;

-- Admin H-45 list must never include a historical CANCELLED package order.
DO $patch_h45_admin_list_active_orders$
DECLARE
    v_oid oid := 'public.kdj_admin_list_departure_h45_followups()'::pg_catalog.regprocedure;
    v_definition text;
    v_needle text := $needle$
    WHERE o.remaining_amount_idr > 0
      AND o.payment_status IS DISTINCT FROM 'PAID'
    ORDER BY
$needle$;
    v_replacement text := $replacement$
    WHERE o.order_lifecycle_status = 'ACTIVE'
      AND o.remaining_amount_idr > 0
      AND o.payment_status IS DISTINCT FROM 'PAID'
    ORDER BY
$replacement$;
    v_owner oid;
    v_acl aclitem[];
    v_config text[];
    v_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_owner, v_acl, v_config, v_security
    FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
    IF v_definition IS NULL OR v_security IS NOT TRUE
       OR NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(v_config, ARRAY[]::text[])) cfg WHERE cfg = 'search_path=""')
       OR pg_catalog.strpos(v_definition, 'pending_verification_count') = 0 THEN
        RAISE EXCEPTION 'D-04a: latest H-45 admin-list function/security mismatch';
    END IF;
    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
       / pg_catalog.length(v_needle) <> 1 THEN
        RAISE EXCEPTION 'D-04a: H-45 admin-list active-order anchor missing or ambiguous';
    END IF;
    EXECUTE pg_catalog.replace(v_definition, v_needle, v_replacement);
    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc p WHERE p.oid = v_oid;
    IF v_after_owner IS DISTINCT FROM v_owner OR v_after_acl IS DISTINCT FROM v_acl
       OR v_after_config IS DISTINCT FROM v_config OR v_after_security IS DISTINCT FROM v_security THEN
        RAISE EXCEPTION 'D-04a: H-45 admin-list owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_h45_admin_list_active_orders$;
COMMIT;
