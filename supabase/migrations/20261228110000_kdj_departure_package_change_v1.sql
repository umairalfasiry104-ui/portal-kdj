-- D-03a3: lock self-service package changes after invoice issuance and add audited admin-only package replacement.
-- Additive only. Reuses the existing departure payment events and financial-document ledgers.
BEGIN;

-- Preserve the existing event ledger; extend it with manual package-change evidence.
ALTER TABLE public.kdj_departure_payment_events
    ADD COLUMN IF NOT EXISTS actor_role text,
    ADD COLUMN IF NOT EXISTS reason text,
    ADD COLUMN IF NOT EXISTS previous_package_id text,
    ADD COLUMN IF NOT EXISTS new_package_id text,
    ADD COLUMN IF NOT EXISTS previous_total_amount_idr integer,
    ADD COLUMN IF NOT EXISTS new_total_amount_idr integer;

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
        'PACKAGE_CHANGED_MANUAL'
    ));

DO $constraint$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
        WHERE conname = 'kdj_departure_payment_events_actor_role_check'
          AND conrelid = 'public.kdj_departure_payment_events'::regclass
    ) THEN
        ALTER TABLE public.kdj_departure_payment_events
            ADD CONSTRAINT kdj_departure_payment_events_actor_role_check
            CHECK (actor_role IS NULL OR actor_role IN ('Super Admin', 'Admin Keuangan'));
    END IF;
END;
$constraint$;

-- Price resolution seam for D-03b1. The current implementation returns the
-- package master price unchanged; the future referral snapshot can be inserted
-- here without rewriting the admin package-change transaction.
CREATE OR REPLACE FUNCTION public.kdj_resolve_departure_package_net_price(
    p_pendaftar_id uuid,
    p_package_id text,
    p_base_price_idr integer
)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT p_base_price_idr
$function$;

REVOKE ALL ON FUNCTION public.kdj_resolve_departure_package_net_price(uuid, text, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_resolve_departure_package_net_price(uuid, text, integer)
    TO service_role;

-- Patch only the latest D-03a1 package-selection definition. A guarded
-- pg_get_functiondef replacement preserves its owner, ACL, SECURITY DEFINER,
-- and search_path while introducing the issued-invoice lock.
DO $patch_applicant_package_lock$
DECLARE
    v_oid oid := 'public.kdj_select_departure_package(uuid,text)'::pg_catalog.regprocedure;
    v_definition text;
    v_needle text := $needle$        IF v_order.is_locked IS TRUE OR v_order.paid_amount_idr > 0 THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_ALREADY_LOCKED_CANNOT_CHANGE';
        END IF;$needle$;
    v_replacement text := $replacement$        IF v_order.is_locked IS TRUE OR v_order.paid_amount_idr > 0 THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_ALREADY_LOCKED_CANNOT_CHANGE';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM public.kdj_financial_documents AS document
            WHERE document.departure_order_id = v_order.id
              AND document.document_type = 'INVOICE'
        ) THEN
            RAISE EXCEPTION USING ERRCODE = '22023',
                MESSAGE = 'PACKAGE_LOCKED_INVOICE_ISSUED';
        END IF;$replacement$;
    v_before_owner oid;
    v_before_acl aclitem[];
    v_before_config text[];
    v_before_security boolean;
    v_after_owner oid;
    v_after_acl aclitem[];
    v_after_config text[];
    v_after_security boolean;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid),
           p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = v_oid;

    IF v_definition IS NULL
       OR v_before_security IS NOT TRUE
       OR NOT EXISTS (
            SELECT 1
            FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
            WHERE cfg = 'search_path=""'
       )
       OR pg_catalog.strpos(v_definition, 'BLOCKED_UMUM_CONSULTATION') = 0
       OR pg_catalog.strpos(v_definition, 'REGISTRATION_PAYMENT_NOT_PAID') = 0
       OR pg_catalog.strpos(v_definition, 'REQUIRED_DOCUMENTS_NOT_APPROVED') = 0
       OR pg_catalog.strpos(v_definition, 'PASSPORT_STATUS_UNRESOLVED') = 0 THEN
        RAISE EXCEPTION 'D-03a3: latest D-03a1 package RPC definition/security markers are missing';
    END IF;

    IF (pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
       / pg_catalog.length(v_needle) <> 1 THEN
        RAISE EXCEPTION 'D-03a3: package-selection lock source mismatch';
    END IF;

    EXECUTE pg_catalog.replace(v_definition, v_needle, v_replacement);

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = v_oid;

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03a3: package-selection owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_applicant_package_lock$;

-- Central price function is intentionally separate from this RPC so D-03b1
-- can later provide a discount snapshot without changing the transaction flow.
CREATE OR REPLACE FUNCTION public.kdj_admin_change_departure_package(
    p_order_id uuid,
    p_package_id text,
    p_expected_package_id text,
    p_expected_total_amount_idr integer,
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
    v_package public.kdj_departure_packages%ROWTYPE;
    v_order public.kdj_departure_orders%ROWTYPE;
    v_student public.pendaftar%ROWTYPE;
    v_previous_document public.kdj_financial_documents%ROWTYPE;
    v_document record;
    v_event_id uuid;
    v_invoice_id uuid;
    v_recipient text;
    v_previous_package_id text;
    v_previous_package_name text;
    v_previous_total_idr integer;
    v_verified_paid_idr integer;
    v_new_total_idr integer;
    v_remaining_idr integer;
    v_new_status text;
    v_snapshot jsonb;
BEGIN
    IF p_order_id IS NULL
       OR p_actor_admin_id IS NULL
       OR p_package_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_package_id)) < 1
       OR p_expected_package_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_expected_package_id)) < 1
       OR p_expected_total_amount_idr IS NULL OR p_expected_total_amount_idr <= 0
       OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PACKAGE_CHANGE_PARAMETERS';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Keuangan')
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PACKAGE_CHANGE_ADMIN_ROLE_REQUIRED';
    END IF;

    SELECT * INTO v_package
    FROM public.kdj_departure_packages
    WHERE id = p_package_id
      AND is_active IS TRUE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_FOUND_OR_INACTIVE';
    END IF;

    -- Lock order first. Pending installments are checked using a plain MVCC read
    -- (never FOR UPDATE) to avoid the review path's installment -> order lock inversion.
    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;

    IF v_order.package_id IS DISTINCT FROM p_expected_package_id
       OR v_order.total_amount_idr IS DISTINCT FROM p_expected_total_amount_idr THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'PACKAGE_CHANGE_STALE_STATE';
    END IF;

    IF v_package.id = v_order.package_id THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_CHANGE_TARGET_SAME_AS_CURRENT';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.kdj_departure_installments AS installment
        WHERE installment.order_id = v_order.id
          AND installment.status = 'PENDING_VERIFICATION'
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_CHANGE_PENDING_INSTALLMENT_REVIEW';
    END IF;

    v_previous_package_id := v_order.package_id;
    v_previous_package_name := v_order.package_name;
    v_previous_total_idr := v_order.total_amount_idr;
    v_verified_paid_idr := v_order.paid_amount_idr;

    v_new_total_idr := public.kdj_resolve_departure_package_net_price(
        v_order.pendaftar_id, v_package.id, v_package.base_price_idr
    );

    IF v_new_total_idr IS NULL OR v_new_total_idr <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_CHANGE_INVALID_NET_PRICE';
    END IF;

    IF v_new_total_idr < v_verified_paid_idr THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'PACKAGE_CHANGE_OVERPAID_REFUND_REQUIRED';
    ELSIF v_new_total_idr = v_verified_paid_idr THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = 'PACKAGE_CHANGE_EXACT_PAID_MANUAL_SETTLEMENT';
    END IF;

    v_remaining_idr := v_new_total_idr - v_verified_paid_idr;
    IF v_remaining_idr <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_CHANGE_NON_POSITIVE_REMAINING';
    END IF;

    SELECT * INTO v_student
    FROM public.pendaftar
    WHERE id = v_order.pendaftar_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;

    SELECT * INTO v_previous_document
    FROM public.kdj_financial_documents
    WHERE departure_order_id = v_order.id
      AND document_type = 'INVOICE'
      AND status IN ('ISSUED', 'PAID')
    ORDER BY issued_at DESC, id DESC
    LIMIT 1
    FOR UPDATE;

    -- Supersede all active invoices, including a previously PAID invoice when
    -- the customer is moving to a higher-priced package. Receipts are untouched.
    FOR v_document IN
        SELECT id, status AS previous_status
        FROM public.kdj_financial_documents
        WHERE departure_order_id = v_order.id
          AND document_type = 'INVOICE'
          AND status IN ('ISSUED', 'PAID')
        ORDER BY issued_at, id
        FOR UPDATE
    LOOP
        UPDATE public.kdj_financial_documents
        SET status = 'SUPERSEDED',
            updated_at = pg_catalog.now()
        WHERE id = v_document.id;

        INSERT INTO public.kdj_financial_document_events (
            document_id, event_type, previous_status, new_status,
            actor_type, actor_admin_id, reason, metadata
        )
        VALUES (
            v_document.id, 'SUPERSEDED',
            v_document.previous_status,
            'SUPERSEDED', 'ADMIN', v_admin.id,
            'Invoice digantikan melalui perubahan paket manual: ' || pg_catalog.btrim(p_reason),
            pg_catalog.jsonb_build_object(
                'order_id', v_order.id,
                'actor_role', v_admin.role,
                'reason', pg_catalog.btrim(p_reason)
            )
        );
    END LOOP;

    v_new_status := CASE
        WHEN v_verified_paid_idr = 0 THEN 'UNPAID'
        ELSE 'PARTIALLY_PAID'
    END;

    UPDATE public.kdj_departure_orders
    SET package_id = v_package.id,
        package_name = v_package.name,
        total_amount_idr = v_new_total_idr,
        remaining_amount_idr = v_remaining_idr,
        payment_status = v_new_status,
        is_locked = (v_verified_paid_idr > 0) OR is_locked,
        fully_paid_at = NULL,
        updated_at = pg_catalog.now()
    WHERE id = v_order.id
    RETURNING * INTO v_order;

    INSERT INTO public.kdj_departure_payment_events (
        order_id, installment_id, pendaftar_id, event_type,
        amount_idr, previous_paid_amount_idr, new_paid_amount_idr, remaining_amount_idr,
        actor_type, actor_admin_id, actor_role, reason,
        previous_package_id, new_package_id,
        previous_total_amount_idr, new_total_amount_idr, note
    )
    VALUES (
        v_order.id, NULL, v_order.pendaftar_id, 'PACKAGE_CHANGED_MANUAL',
        v_new_total_idr, v_verified_paid_idr, v_verified_paid_idr, v_remaining_idr,
        'ADMIN', v_admin.id, v_admin.role, pg_catalog.btrim(p_reason),
        v_previous_package_id, v_package.id,
        v_previous_total_idr, v_new_total_idr,
        'Perubahan paket manual oleh ' || v_admin.role || '. Invoice baru sebesar sisa tagihan.'
    )
    RETURNING id INTO v_event_id;

    v_recipient := public.kdj_normalize_financial_document_phone(v_student.no_wa);

    v_snapshot := pg_catalog.jsonb_build_object(
        'customer', pg_catalog.jsonb_build_object(
            'pendaftar_id', v_student.id,
            'name', COALESCE(v_student.nama_lengkap, 'Calon Mahasiswa'),
            'whatsapp', v_recipient
        ),
        'package', pg_catalog.jsonb_build_object(
            'package_id', v_order.package_id,
            'package_name', v_order.package_name
        ),
        'line_items', pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
                'description', 'Sisa tagihan setelah perubahan paket - ' || v_order.package_name,
                'quantity', 1,
                'unit_amount_idr', v_remaining_idr,
                'total_amount_idr', v_remaining_idr
            )
        ),
        'amount_idr', v_remaining_idr,
        'total_amount_idr', v_new_total_idr,
        'paid_amount_idr', v_verified_paid_idr,
        'remaining_amount_idr', v_remaining_idr,
        'payment_instructions', 'Pembayaran dapat dilakukan sekaligus atau dicicil sesuai ketentuan H-45 sampai lunas.',
        'notes', 'Invoice ini menggantikan invoice paket sebelumnya karena perubahan paket manual yang disetujui Admin.'
    );

    v_invoice_id := public.kdj_create_financial_document(
        'INVOICE',
        'DEPARTURE_PAYMENT_EVENT',
        v_event_id,
        'DEPARTURE:' || v_order.id::text || ':MANUAL_PACKAGE_CHANGE:' || v_event_id::text,
        v_student.id,
        NULL,
        v_order.id,
        v_remaining_idr,
        NULL,
        v_snapshot,
        v_recipient,
        v_previous_document.id
    );

    IF v_invoice_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'PACKAGE_CHANGE_INVOICE_CREATION_FAILED';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'order', pg_catalog.to_jsonb(v_order),
        'event_id', v_event_id,
        'invoice_id', v_invoice_id,
        'previous_invoice_id', v_previous_document.id,
        'previous_package_id', v_previous_package_id,
        'new_package_id', v_order.package_id,
        'previous_total_amount_idr', v_previous_total_idr,
        'new_total_amount_idr', v_new_total_idr,
        'verified_paid_amount_idr', v_verified_paid_idr,
        'remaining_amount_idr', v_remaining_idr,
        'h45_exception_preserved', true
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_change_departure_package(uuid, text, text, integer, text, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_change_departure_package(uuid, text, text, integer, text, uuid)
    TO service_role;

COMMIT;
