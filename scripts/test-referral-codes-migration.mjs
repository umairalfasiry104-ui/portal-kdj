import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261228110000_kdj_departure_package_change_v1.sql'),
    'utf8'
);
const referralMigration = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261228120000_kdj_referral_codes_engine_v1.sql'),
    'utf8'
);

const db = new PGlite();

const ids = {
    super: '90000000-0000-4000-8000-000000000001',
    finance: '90000000-0000-4000-8000-000000000002',
    verifier: '90000000-0000-4000-8000-000000000003',
    consultant: '90000000-0000-4000-8000-000000000004',
    viewer: '90000000-0000-4000-8000-000000000005'
};

const bootstrap = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;

CREATE TABLE public.admins (
    id uuid PRIMARY KEY,
    role text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    disabled_at timestamptz,
    nama_admin text
);

CREATE TABLE public.pendaftar (
    id uuid PRIMARY KEY,
    nama_lengkap text NOT NULL,
    no_wa text NOT NULL,
    status_pendaftaran text NOT NULL DEFAULT 'Approved',
    pilihan_jurusan text
);

CREATE TABLE public.kdj_departure_packages (
    id text PRIMARY KEY,
    name text NOT NULL,
    base_price_idr integer NOT NULL,
    description text,
    includes_ticket_visa boolean NOT NULL DEFAULT false,
    is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE public.kdj_departure_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pendaftar_id uuid NOT NULL UNIQUE REFERENCES public.pendaftar(id),
    package_id text NOT NULL REFERENCES public.kdj_departure_packages(id),
    package_name text NOT NULL,
    total_amount_idr integer NOT NULL,
    paid_amount_idr integer NOT NULL DEFAULT 0,
    remaining_amount_idr integer NOT NULL,
    payment_status text NOT NULL DEFAULT 'UNPAID',
    is_locked boolean NOT NULL DEFAULT false,
    first_paid_at timestamptz,
    fully_paid_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT kdj_departure_orders_amount_check
        CHECK (total_amount_idr > 0 AND paid_amount_idr >= 0
               AND remaining_amount_idr >= 0
               AND paid_amount_idr + remaining_amount_idr = total_amount_idr)
);

CREATE TABLE public.kdj_departure_installments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id),
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
    installment_no integer NOT NULL,
    amount_idr integer NOT NULL CHECK (amount_idr > 0),
    status text NOT NULL CHECK (status IN ('PENDING_VERIFICATION', 'VERIFIED', 'REJECTED')),
    submitted_at timestamptz NOT NULL DEFAULT now(),
    verified_at timestamptz
);

CREATE TABLE public.kdj_departure_payment_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id),
    installment_id uuid REFERENCES public.kdj_departure_installments(id),
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
    event_type text NOT NULL,
    amount_idr integer,
    previous_paid_amount_idr integer,
    new_paid_amount_idr integer,
    remaining_amount_idr integer,
    actor_type text NOT NULL,
    actor_admin_id uuid,
    note text,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT kdj_departure_payment_events_event_type_check CHECK (event_type IN (
        'PACKAGE_SELECTED', 'INSTALLMENT_SUBMITTED', 'INSTALLMENT_VERIFIED',
        'INSTALLMENT_REJECTED', 'PACKAGE_FULLY_PAID', 'H45_EXCEPTION_APPROVED',
        'H45_EXCEPTION_SUPERSEDED', 'H45_EXCEPTION_REVOKED',
        'H45_EXCEPTION_INVALIDATED_BY_DATE_CHANGE'
    ))
);

CREATE TABLE public.kdj_departure_h45_exceptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id),
    status text NOT NULL,
    bound_confirmed_departure_date date NOT NULL,
    exception_due_date date NOT NULL,
    reason text NOT NULL
);

CREATE TABLE public.kdj_financial_documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    document_type text NOT NULL CHECK (document_type IN ('INVOICE', 'RECEIPT')),
    document_number text NOT NULL UNIQUE,
    source_type text NOT NULL,
    source_event_id uuid,
    source_key text NOT NULL UNIQUE,
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
    registration_payment_id uuid,
    departure_order_id uuid REFERENCES public.kdj_departure_orders(id),
    amount_idr integer NOT NULL CHECK (amount_idr > 0),
    currency text NOT NULL DEFAULT 'IDR',
    status text NOT NULL DEFAULT 'ISSUED'
        CHECK (status IN ('ISSUED', 'PAID', 'SUPERSEDED', 'VOID')),
    issued_at timestamptz NOT NULL DEFAULT now(),
    due_at timestamptz,
    paid_at timestamptz,
    supersedes_document_id uuid REFERENCES public.kdj_financial_documents(id),
    document_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    rendered_at timestamptz,
    storage_path text,
    sha256 text,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.kdj_financial_document_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id uuid NOT NULL REFERENCES public.kdj_financial_documents(id),
    event_type text NOT NULL,
    previous_status text,
    new_status text,
    actor_type text NOT NULL,
    actor_admin_id uuid,
    reason text,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.kdj_financial_document_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id uuid NOT NULL REFERENCES public.kdj_financial_documents(id),
    recipient_phone text NOT NULL,
    status text NOT NULL DEFAULT 'PENDING',
    attempts integer NOT NULL DEFAULT 0,
    queued_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (document_id, recipient_phone)
);

CREATE OR REPLACE FUNCTION public.kdj_cancel_pending_financial_document_outbox()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    IF NEW.status IN ('SUPERSEDED', 'VOID') AND OLD.status IS DISTINCT FROM NEW.status THEN
        UPDATE public.kdj_financial_document_outbox
        SET status = 'FAILED'
        WHERE document_id = NEW.id AND status = 'PENDING';
    END IF;
    RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_kdj_cancel_pending_financial_document_outbox
AFTER UPDATE OF status ON public.kdj_financial_documents
FOR EACH ROW EXECUTE FUNCTION public.kdj_cancel_pending_financial_document_outbox();

CREATE OR REPLACE FUNCTION public.kdj_normalize_financial_document_phone(p_phone text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = ''
AS $function$
    SELECT NULLIF(pg_catalog.regexp_replace(COALESCE(p_phone, ''), '[^0-9+]', '', 'g'), '')
$function$;

CREATE OR REPLACE FUNCTION public.kdj_create_financial_document(
    p_document_type text,
    p_source_type text,
    p_source_event_id uuid,
    p_source_key text,
    p_pendaftar_id uuid,
    p_registration_payment_id uuid,
    p_departure_order_id uuid,
    p_amount_idr integer,
    p_due_at timestamptz,
    p_snapshot jsonb,
    p_recipient_phone text,
    p_supersedes_document_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_document_id uuid;
BEGIN
    INSERT INTO public.kdj_financial_documents (
        document_type, document_number, source_type, source_event_id, source_key,
        pendaftar_id, registration_payment_id, departure_order_id,
        amount_idr, status, due_at, supersedes_document_id, document_snapshot
    )
    VALUES (
        p_document_type, 'INV-' || pg_catalog.md5(p_source_key),
        p_source_type, p_source_event_id, p_source_key,
        p_pendaftar_id, p_registration_payment_id, p_departure_order_id,
        p_amount_idr, 'ISSUED', p_due_at, p_supersedes_document_id, p_snapshot
    )
    ON CONFLICT (source_key) DO NOTHING
    RETURNING id INTO v_document_id;

    IF v_document_id IS NULL THEN
        SELECT id INTO v_document_id
        FROM public.kdj_financial_documents
        WHERE source_key = p_source_key;
        RETURN v_document_id;
    END IF;

    INSERT INTO public.kdj_financial_document_events (
        document_id, event_type, new_status, actor_type, metadata
    ) VALUES (
        v_document_id, 'ISSUED', 'ISSUED', 'SYSTEM',
        pg_catalog.jsonb_build_object('source_type', p_source_type, 'source_event_id', p_source_event_id)
    );

    IF p_recipient_phone IS NOT NULL THEN
        INSERT INTO public.kdj_financial_document_outbox (document_id, recipient_phone, status)
        VALUES (v_document_id, p_recipient_phone, 'PENDING')
        ON CONFLICT (document_id, recipient_phone) DO NOTHING;
    END IF;

    RETURN v_document_id;
END;
$function$;

-- Existing departure event trigger: PACKAGE_SELECTED creates the initial package invoice.
-- PACKAGE_CHANGED_MANUAL deliberately does not enter this branch; the new RPC issues
-- its single remaining-balance invoice directly using its own event source key.
CREATE OR REPLACE FUNCTION public.kdj_on_departure_financial_document_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_order public.kdj_departure_orders%ROWTYPE;
    v_student public.pendaftar%ROWTYPE;
BEGIN
    IF NEW.event_type = 'PACKAGE_SELECTED' THEN
        SELECT * INTO v_order FROM public.kdj_departure_orders WHERE id = NEW.order_id;
        SELECT * INTO v_student FROM public.pendaftar WHERE id = NEW.pendaftar_id;
        PERFORM public.kdj_create_financial_document(
            'INVOICE',
            'DEPARTURE_PAYMENT_EVENT',
            NEW.id,
            'DEPARTURE:' || v_order.id::text || ':PACKAGE_INVOICE:' || NEW.id::text,
            v_student.id,
            NULL,
            v_order.id,
            v_order.total_amount_idr,
            NULL,
            pg_catalog.jsonb_build_object(
                'amount_idr', v_order.total_amount_idr,
                'package_name', v_order.package_name
            ),
            public.kdj_normalize_financial_document_phone(v_student.no_wa),
            NULL
        );
    END IF;
    RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_kdj_departure_financial_document_event
AFTER INSERT ON public.kdj_departure_payment_events
FOR EACH ROW EXECUTE FUNCTION public.kdj_on_departure_financial_document_event();

-- The exact latest D-03a1 RPC source shape; its gate markers model the preserved
-- D-03a1/D-02 behavior, while the lock fragment is the guarded insertion point.
CREATE OR REPLACE FUNCTION public.kdj_select_departure_package(
    p_pendaftar_id uuid,
    p_package_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_pendaftar public.pendaftar%ROWTYPE;
    v_pkg public.kdj_departure_packages%ROWTYPE;
    v_order public.kdj_departure_orders%ROWTYPE;
BEGIN
    SELECT * INTO v_pendaftar
    FROM public.pendaftar
    WHERE id = p_pendaftar_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;

    IF v_pendaftar.status_pendaftaran <> 'Approved' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'APPLICATION_NOT_APPROVED';
    END IF;

    IF v_pendaftar.pilihan_jurusan = 'Umum' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'BLOCKED_UMUM_CONSULTATION';
    END IF;

    IF v_pendaftar.status_pendaftaran = 'REGISTRATION_PAYMENT_NOT_PAID' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REGISTRATION_PAYMENT_NOT_PAID';
    END IF;

    IF v_pendaftar.status_pendaftaran = 'REQUIRED_DOCUMENTS_NOT_APPROVED' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REQUIRED_DOCUMENTS_NOT_APPROVED';
    END IF;

    IF v_pendaftar.status_pendaftaran = 'PASSPORT_STATUS_UNRESOLVED' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PASSPORT_STATUS_UNRESOLVED';
    END IF;

    SELECT * INTO v_pkg
    FROM public.kdj_departure_packages
    WHERE id = p_package_id AND is_active IS TRUE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_FOUND_OR_INACTIVE';
    END IF;

    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE pendaftar_id = p_pendaftar_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_order.is_locked IS TRUE OR v_order.paid_amount_idr > 0 THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_ALREADY_LOCKED_CANNOT_CHANGE';
        END IF;

        UPDATE public.kdj_departure_orders
        SET package_id = v_pkg.id,
            package_name = v_pkg.name,
            total_amount_idr = v_pkg.base_price_idr,
            remaining_amount_idr = v_pkg.base_price_idr,
            updated_at = pg_catalog.now()
        WHERE id = v_order.id
        RETURNING * INTO v_order;
    ELSE
        INSERT INTO public.kdj_departure_orders (
            pendaftar_id,
            package_id,
            package_name,
            total_amount_idr,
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
            false
        )
        RETURNING * INTO v_order;
    END IF;

    INSERT INTO public.kdj_departure_payment_events (
        order_id, pendaftar_id, event_type, amount_idr,
        previous_paid_amount_idr, new_paid_amount_idr,
        remaining_amount_idr, actor_type, actor_admin_id, note
    ) VALUES (
        v_order.id, p_pendaftar_id, 'PACKAGE_SELECTED', v_order.total_amount_idr,
        0, 0, v_order.remaining_amount_idr, 'CUSTOMER', NULL, 'Paket dipilih pendaftar.'
    );

    RETURN pg_catalog.jsonb_build_object('success', true, 'order', pg_catalog.to_jsonb(v_order));
END;
$function$;
`;

const referralBootstrap = `
ALTER TABLE public.pendaftar ADD COLUMN nominal_tagihan integer;

CREATE TABLE public.kdj_registration_payments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pendaftar_id uuid NOT NULL UNIQUE REFERENCES public.pendaftar(id),
    invoice_ref text NOT NULL UNIQUE,
    amount_idr integer NOT NULL CHECK (amount_idr > 0),
    payment_method text NOT NULL,
    status text NOT NULL,
    initial_submission_at timestamptz NOT NULL,
    deadline_at timestamptz NOT NULL,
    paid_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE public.kdj_registration_payment_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
    payment_id uuid NOT NULL REFERENCES public.kdj_registration_payments(id),
    event_type text NOT NULL,
    previous_status text,
    new_status text,
    actor_type text,
    actor_admin_id uuid,
    reason text,
    evidence jsonb,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE OR REPLACE FUNCTION public.kdj_start_registration_payment(p_pendaftar_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_pendaftar public.pendaftar%ROWTYPE;
    v_payment public.kdj_registration_payments%ROWTYPE;
    v_invoice_ref text;
    v_inserted boolean := false;
BEGIN
    SELECT * INTO v_pendaftar
    FROM public.pendaftar
    WHERE id = p_pendaftar_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;

    IF v_pendaftar.pilihan_jurusan = 'Umum' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'BLOCKED_UMUM_CONSULTATION';
    END IF;

    IF NULLIF(pg_catalog.btrim(v_pendaftar.nama_lengkap), '') IS NULL
       OR NULLIF(pg_catalog.btrim(v_pendaftar.no_wa), '') IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PENDAFTAR_BIODATA_INCOMPLETE';
    END IF;

    IF v_pendaftar.status_pendaftaran NOT IN ('Draft', 'draft_berkas') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PENDAFTAR_STATUS_NOT_ELIGIBLE';
    END IF;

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

    v_invoice_ref := 'KDJ-REG-' || pg_catalog.replace(p_pendaftar_id::text, '-', '');

    INSERT INTO public.kdj_registration_payments (
        pendaftar_id, invoice_ref, amount_idr, payment_method, status,
        initial_submission_at, deadline_at
    )
    VALUES (
        p_pendaftar_id, v_invoice_ref, 2000000, 'MANUAL_TRANSFER', 'PENDING_PAYMENT',
        pg_catalog.now(), pg_catalog.now() + interval '24 hours'
    )
    ON CONFLICT (pendaftar_id) DO NOTHING
    RETURNING * INTO v_payment;

    IF NOT FOUND THEN
        SELECT * INTO v_payment
        FROM public.kdj_registration_payments
        WHERE pendaftar_id = p_pendaftar_id
        FOR UPDATE;
    ELSE
        v_inserted := true;
    END IF;

    INSERT INTO public.kdj_registration_payment_events (pendaftar_id, payment_id, event_type)
    VALUES (p_pendaftar_id, v_payment.id, 'INITIAL_FORM_SUBMITTED');

    UPDATE public.pendaftar
    SET nominal_tagihan = v_payment.amount_idr,
        status_pendaftaran = 'draft_berkas'
    WHERE id = p_pendaftar_id;

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'created', v_inserted, 'payment_id', v_payment.id,
        'invoice_ref', v_payment.invoice_ref, 'amount_idr', v_payment.amount_idr,
        'status', v_payment.status, 'initial_submission_at', v_payment.initial_submission_at,
        'deadline_at', v_payment.deadline_at
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_start_registration_payment(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_start_registration_payment(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_on_registration_financial_document_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_payment public.kdj_registration_payments%ROWTYPE;
    v_student public.pendaftar%ROWTYPE;
    v_snapshot jsonb;
BEGIN
    SELECT * INTO v_payment FROM public.kdj_registration_payments WHERE id = NEW.payment_id;
    SELECT * INTO v_student FROM public.pendaftar WHERE id = NEW.pendaftar_id;

    IF NEW.event_type IN ('INITIAL_FORM_SUBMITTED', 'PAYMENT_REOPENED') THEN
        v_snapshot := pg_catalog.jsonb_build_object(
            'line_items', pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object(
                    'description', 'Biaya pendaftaran KDJ',
                    'quantity', 1,
                    'unit_amount_idr', v_payment.amount_idr,
                    'total_amount_idr', v_payment.amount_idr
                )
            ),
            'amount_idr', v_payment.amount_idr,
            'due_at', v_payment.deadline_at
        );
        PERFORM public.kdj_create_financial_document(
            'INVOICE', 'REGISTRATION_PAYMENT_EVENT', NEW.id,
            'REGISTRATION:' || v_payment.id::text || ':' || NEW.event_type,
            v_student.id, v_payment.id, NULL, v_payment.amount_idr,
            v_payment.deadline_at, v_snapshot, v_student.no_wa, NULL
        );
    ELSIF NEW.event_type = 'PAYMENT_VERIFIED_PAID' THEN
        v_snapshot := pg_catalog.jsonb_build_object(
            'line_items', pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('description', 'Biaya pendaftaran KDJ', 'amount_idr', v_payment.amount_idr)
            ),
            'amount_idr', v_payment.amount_idr,
            'package_total_amount_idr', v_payment.amount_idr,
            'total_paid_amount_idr', v_payment.amount_idr,
            'due_at', v_payment.deadline_at
        );
        PERFORM public.kdj_create_financial_document(
            'RECEIPT', 'REGISTRATION_PAYMENT_EVENT', NEW.id,
            'REGISTRATION:' || v_payment.id::text || ':RECEIPT:' || NEW.id::text,
            v_student.id, v_payment.id, NULL, v_payment.amount_idr,
            NULL, v_snapshot, v_student.no_wa, NULL
        );
    END IF;
    RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_kdj_registration_financial_document_event
AFTER INSERT ON public.kdj_registration_payment_events
FOR EACH ROW EXECUTE FUNCTION public.kdj_on_registration_financial_document_event();

CREATE OR REPLACE FUNCTION public.kdj_admin_reopen_registration_payment(
    p_payment_id uuid,
    p_new_deadline timestamptz,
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
    v_payment public.kdj_registration_payments%ROWTYPE;
    v_previous_status text;
    v_new_deadline timestamptz;
BEGIN
    v_new_deadline := pg_catalog.now() + interval '24 hours';
    IF p_payment_id IS NULL OR p_reason IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000
       OR p_actor_admin_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PAYMENT_REOPEN_PAYLOAD';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Keuangan')
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PAYMENT_REOPEN_SUPER_ADMIN_REQUIRED';
    END IF;

    SELECT * INTO v_payment
    FROM public.kdj_registration_payments
    WHERE id = p_payment_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REGISTRATION_PAYMENT_NOT_FOUND';
    END IF;

    v_previous_status := v_payment.status;
    UPDATE public.kdj_registration_payments
    SET status = 'REOPENED',
        deadline_at = v_new_deadline,
        updated_at = pg_catalog.now()
    WHERE id = p_payment_id
    RETURNING * INTO v_payment;

    INSERT INTO public.kdj_registration_payment_events (
        payment_id, pendaftar_id, event_type, previous_status, new_status,
        actor_type, actor_admin_id, reason, evidence
    )
    VALUES (
        p_payment_id, v_payment.pendaftar_id, 'PAYMENT_REOPENED',
        v_previous_status, 'REOPENED', 'ADMIN', p_actor_admin_id,
        pg_catalog.btrim(p_reason), pg_catalog.jsonb_build_object('new_deadline_at', v_new_deadline)
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'payment_id', p_payment_id,
        'amount_idr', v_payment.amount_idr,
        'status', 'REOPENED', 'deadline_at', v_new_deadline
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_reopen_registration_payment(uuid, timestamptz, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_reopen_registration_payment(uuid, timestamptz, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_on_departure_financial_document_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_order public.kdj_departure_orders%ROWTYPE;
    v_student public.pendaftar%ROWTYPE;
    v_snapshot jsonb;
BEGIN
    SELECT * INTO v_order FROM public.kdj_departure_orders WHERE id = NEW.order_id;
    SELECT * INTO v_student FROM public.pendaftar WHERE id = NEW.pendaftar_id;

    IF NEW.event_type = 'PACKAGE_SELECTED' THEN
        v_snapshot := pg_catalog.jsonb_build_object(
            'amount_idr', v_order.total_amount_idr,
            'total_amount_idr', v_order.total_amount_idr,
            'line_items', pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object(
                    'description', v_order.package_name,
                    'quantity', 1,
                    'unit_amount_idr', v_order.total_amount_idr,
                    'total_amount_idr', v_order.total_amount_idr
                )
            )
        );
        PERFORM public.kdj_create_financial_document(
            'INVOICE', 'DEPARTURE_PAYMENT_EVENT', NEW.id,
            'DEPARTURE:' || v_order.id::text || ':PACKAGE_INVOICE:' || NEW.id::text,
            v_student.id, NULL, v_order.id, v_order.total_amount_idr,
            NULL, v_snapshot, v_student.no_wa, NULL
        );
    ELSIF NEW.event_type = 'INSTALLMENT_VERIFIED' THEN
        v_snapshot := pg_catalog.jsonb_build_object(
            'package_total_amount_idr', v_order.total_amount_idr,
            'total_paid_amount_idr', NEW.new_paid_amount_idr,
            'event_type', NEW.event_type
        );
        PERFORM public.kdj_create_financial_document(
            'RECEIPT', 'DEPARTURE_PAYMENT_EVENT', NEW.id,
            'DEPARTURE:' || v_order.id::text || ':INSTALLMENT_RECEIPT:' || NEW.id::text,
            v_student.id, NULL, v_order.id, NEW.amount_idr,
            NULL, v_snapshot, v_student.no_wa, NULL
        );
    END IF;
    RETURN NEW;
END;
$function$;

INSERT INTO public.kdj_departure_packages (id, name, base_price_idr) VALUES
    ('SIAP_KULIAH', 'Paket Siap Kuliah', 18900000),
    ('PLATINUM_SYARIAH', 'Platinum Syariah / Sastra Arab', 50500000),
    ('PLATINUM_EKONOMI', 'Platinum Ekonomi Syariah', 54500000);
`;

async function one(sql, params = []) {
    const result = await db.query(sql, params);
    return result.rows[0] || null;
}

async function scalar(sql, params = []) {
    const row = await one(sql, params);
    return row ? Object.values(row)[0] : null;
}

async function expectError(promise, code, message) {
    await assert.rejects(promise, (error) => {
        const text = String(error?.message || '');
        return (!code || error?.code === code) && text.includes(message);
    }, `Expected SQL error ${code || '*'} / ${message}`);
}

async function createOrder(index, paidAmount = 2000, options = {}) {
    const applicantId = `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    const orderId = `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    await db.query(`
        INSERT INTO public.pendaftar (id, nama_lengkap, no_wa, pilihan_jurusan)
        VALUES ($1, $2, $3, 'Fiqh')
    `, [applicantId, `Applicant ${index}`, '+6281234567890']);
    await db.query(`
        INSERT INTO public.kdj_departure_orders (
            id, pendaftar_id, package_id, package_name,
            total_amount_idr, paid_amount_idr, remaining_amount_idr,
            payment_status, is_locked
        ) VALUES ($1, $2, 'BASE', 'Base Package', 10000, $3, $4, $5, true)
    `, [
        orderId, applicantId, paidAmount, 10000 - paidAmount,
        paidAmount > 0 ? 'PARTIALLY_PAID' : 'UNPAID'
    ]);

    const invoiceId = await scalar(`
        SELECT public.kdj_create_financial_document(
            'INVOICE', 'DEPARTURE_PAYMENT_EVENT', NULL, $1,
            $2, NULL, $3, 10000, NULL,
            pg_catalog.jsonb_build_object('amount_idr', 10000, 'package_name', 'Base Package'),
            '+6281234567890', NULL
        ) AS id
    `, [`TEST:INITIAL:${index}`, applicantId, orderId]);

    if (options.receipt) {
        await db.query(`
            INSERT INTO public.kdj_financial_documents (
                document_type, document_number, source_type, source_key, pendaftar_id,
                departure_order_id, amount_idr, status, document_snapshot
            ) VALUES (
                'RECEIPT', $1, 'TEST', $2, $3, $4, 2000, 'ISSUED', '{}'::jsonb
            )
        `, [`RCPT-${index}`, `TEST:RECEIPT:${index}`, applicantId, orderId]);
    }

    if (options.exception) {
        await db.query(`
            INSERT INTO public.kdj_departure_h45_exceptions (
                order_id, status, bound_confirmed_departure_date, exception_due_date, reason
            ) VALUES ($1, 'ACTIVE', '2027-09-01', '2027-08-01', 'Owner test exception')
        `, [orderId]);
    }

    return { applicantId, orderId, invoiceId };
}

async function changePackage(orderId, packageId, expectedPackageId, expectedTotal, adminId, reason = 'Perubahan disetujui Owner') {
    return one(`
        SELECT public.kdj_admin_change_departure_package(
            $1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::uuid
        ) AS result
    `, [orderId, packageId, expectedPackageId, expectedTotal, reason, adminId]);
}

try {
    await db.exec(bootstrap);

    await db.query(`
        INSERT INTO public.admins (id, role, nama_admin) VALUES
        ($1, 'Super Admin', 'Super Admin'),
        ($2, 'Admin Keuangan', 'Admin Keuangan'),
        ($3, 'Admin Verifikator', 'Admin Verifikator'),
        ($4, 'Admin Konsultan', 'Admin Konsultan'),
        ($5, 'Admin Viewer', 'Admin Viewer')
    `, [ids.super, ids.finance, ids.verifier, ids.consultant, ids.viewer]);

    await db.query(`
        INSERT INTO public.kdj_departure_packages (id, name, base_price_idr) VALUES
        ('BASE', 'Base Package', 10000),
        ('NEXT', 'Next Package', 15000),
        ('PREMIUM', 'Premium Package', 20000),
        ('LOW', 'Low Package', 1500),
        ('EXACT', 'Exact Package', 2000),
        ('ALTERNATE', 'Alternate Package', 18000)
    `);

    const prePatchMeta = await one(`
        SELECT proowner::text AS owner, proacl::text AS acl, proconfig::text AS config, prosecdef AS security_definer
        FROM pg_catalog.pg_proc
        WHERE oid = 'public.kdj_select_departure_package(uuid,text)'::regprocedure
    `);
    assert.equal(prePatchMeta.security_definer, true);
    assert.match(prePatchMeta.config || '', /search_path/);

    await db.exec(migration);
    await db.exec(referralBootstrap);
    await db.exec(referralMigration);

    const referralMetadata = await one(`
        SELECT prosecdef AS security_definer, proconfig::text AS config
        FROM pg_catalog.pg_proc
        WHERE oid = 'public.kdj_start_registration_payment(uuid,text)'::regprocedure
    `);
    assert.equal(referralMetadata.security_definer, true);
    assert.match(referralMetadata.config || '', /search_path/);
    assert.equal(await scalar(`
        SELECT is_platinum::text AS value FROM public.kdj_departure_packages WHERE id = 'PLATINUM_SYARIAH'
    `), 'true');
    assert.equal(await scalar(`
        SELECT is_platinum::text AS value FROM public.kdj_departure_packages WHERE id = 'PLATINUM_EKONOMI'
    `), 'true');

    const postPatchMeta = await one(`
        SELECT proowner::text AS owner, proacl::text AS acl, proconfig::text AS config, prosecdef AS security_definer
        FROM pg_catalog.pg_proc
        WHERE oid = 'public.kdj_select_departure_package(uuid,text)'::regprocedure
    `);
    assert.deepEqual(postPatchMeta, prePatchMeta, 'pg_get_functiondef patch must preserve owner, ACL, search_path and SECURITY DEFINER.');
    assert.equal(await scalar(`
        SELECT (pg_catalog.pg_get_functiondef('public.kdj_select_departure_package(uuid,text)'::regprocedure)
            LIKE '%PACKAGE_LOCKED_INVOICE_ISSUED%')::text AS value
    `), 'true');

    // Applicant may still change an unlocked order before any package invoice exists.
    const preInvoiceApplicant = '10000000-0000-4000-8000-000000000101';
    const preInvoiceOrder = '20000000-0000-4000-8000-000000000101';
    await db.query(`
        INSERT INTO public.pendaftar (id, nama_lengkap, no_wa, pilihan_jurusan)
        VALUES ($1, 'Pre Invoice Applicant', '+6281234567890', 'Fiqh')
    `, [preInvoiceApplicant]);
    await db.query(`
        INSERT INTO public.kdj_departure_orders (
            id, pendaftar_id, package_id, package_name, total_amount_idr,
            paid_amount_idr, remaining_amount_idr, payment_status, is_locked
        ) VALUES ($1, $2, 'BASE', 'Base Package', 10000, 0, 10000, 'UNPAID', false)
    `, [preInvoiceOrder, preInvoiceApplicant]);
    await db.query(`
        SELECT public.kdj_select_departure_package($1::uuid, 'NEXT')
    `, [preInvoiceApplicant]);
    const preIssuedCount = await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents WHERE departure_order_id = $1
    `, [preInvoiceOrder]);
    assert.equal(preIssuedCount, '1', 'PACKAGE_SELECTED trigger should issue exactly one first invoice.');
    await expectError(
        db.query(`SELECT public.kdj_select_departure_package($1::uuid, 'PREMIUM')`, [preInvoiceApplicant]),
        '22023',
        'PACKAGE_LOCKED_INVOICE_ISSUED'
    );
    assert.equal(await scalar(`
        SELECT amount_idr::text AS value FROM public.kdj_financial_documents WHERE departure_order_id = $1
    `, [preInvoiceOrder]), '15000', 'Invoice issued at paid=0 must still lock applicant package changes.');

    // Admin Keuangan can change package; old invoice is superseded, outbox stopped,
    // receipt preserved and exactly one positive remaining-balance invoice is issued.
    const financeOrder = await createOrder(1, 2000, { receipt: true, exception: true });
    const financeResult = await changePackage(
        financeOrder.orderId, 'NEXT', 'BASE', 10000, ids.finance, 'Naik paket atas permintaan keluarga'
    );
    const financePayload = financeResult.result;
    assert.equal(financePayload.success, true);
    assert.equal(financePayload.previous_package_id, 'BASE');
    assert.equal(financePayload.new_package_id, 'NEXT');
    assert.equal(financePayload.previous_total_amount_idr, 10000);
    assert.equal(financePayload.new_total_amount_idr, 15000);
    assert.equal(financePayload.verified_paid_amount_idr, 2000);
    assert.equal(financePayload.remaining_amount_idr, 13000);

    const financeEvents = await one(`
        SELECT event_type, actor_role, reason, previous_package_id, new_package_id,
               previous_total_amount_idr, new_total_amount_idr,
               previous_paid_amount_idr, new_paid_amount_idr, remaining_amount_idr
        FROM public.kdj_departure_payment_events
        WHERE order_id = $1 AND event_type = 'PACKAGE_CHANGED_MANUAL'
    `, [financeOrder.orderId]);
    assert.equal(financeEvents.actor_role, 'Admin Keuangan');
    assert.equal(financeEvents.reason, 'Naik paket atas permintaan keluarga');
    assert.equal(financeEvents.previous_package_id, 'BASE');
    assert.equal(financeEvents.new_package_id, 'NEXT');
    assert.equal(financeEvents.previous_total_amount_idr, 10000);
    assert.equal(financeEvents.new_total_amount_idr, 15000);
    assert.equal(financeEvents.previous_paid_amount_idr, 2000);
    assert.equal(financeEvents.new_paid_amount_idr, 2000);
    assert.equal(financeEvents.remaining_amount_idr, 13000);

    const invoiceRows = await db.query(`
        SELECT id, status, amount_idr, source_key, supersedes_document_id
        FROM public.kdj_financial_documents
        WHERE departure_order_id = $1 AND document_type = 'INVOICE'
        ORDER BY issued_at, id
    `, [financeOrder.orderId]);
    assert.equal(invoiceRows.rows.length, 2);
    assert.equal(invoiceRows.rows[0].status, 'SUPERSEDED');
    assert.equal(invoiceRows.rows[1].status, 'ISSUED');
    assert.equal(invoiceRows.rows[1].amount_idr, 13000);
    assert.ok(invoiceRows.rows[1].amount_idr > 0);
    assert.equal(invoiceRows.rows[1].supersedes_document_id, financeOrder.invoiceId);
    assert.match(invoiceRows.rows[1].source_key, /MANUAL_PACKAGE_CHANGE/);
    assert.equal(await scalar(`
        SELECT status AS value FROM public.kdj_financial_document_outbox WHERE document_id = $1
    `, [financeOrder.invoiceId]), 'FAILED', 'Outbox of superseded invoice must no longer be deliverable.');
    assert.equal(await scalar(`
        SELECT status AS value FROM public.kdj_financial_documents
        WHERE departure_order_id = $1 AND document_type = 'RECEIPT'
    `, [financeOrder.orderId]), 'ISSUED', 'Receipt is immutable and remains available.');
    assert.equal(await scalar(`
        SELECT status AS value FROM public.kdj_departure_h45_exceptions WHERE order_id = $1
    `, [financeOrder.orderId]), 'ACTIVE', 'Package change must not alter the H-45 batch-date binding.');

    const docsBeforeReplay = await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents WHERE departure_order_id = $1
    `, [financeOrder.orderId]);
    await expectError(
        changePackage(financeOrder.orderId, 'NEXT', 'BASE', 10000, ids.finance, 'Retry request'),
        '40001',
        'PACKAGE_CHANGE_STALE_STATE'
    );
    assert.equal(await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents WHERE departure_order_id = $1
    `, [financeOrder.orderId]), docsBeforeReplay, 'Stale replay must not create another invoice or receipt.');

    // Super Admin succeeds through the same RPC.
    const superOrder = await createOrder(2, 0);
    const superResult = await changePackage(
        superOrder.orderId, 'PREMIUM', 'BASE', 10000, ids.super, 'Koreksi paket oleh Super Admin'
    );
    assert.equal(superResult.result.success, true);
    assert.equal(superResult.result.remaining_amount_idr, 20000);
    assert.equal(await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents
        WHERE departure_order_id = $1 AND document_type = 'INVOICE' AND status = 'ISSUED'
    `, [superOrder.orderId]), '1');

    // All other roles fail closed before order or document mutation.
    for (const adminId of [ids.verifier, ids.consultant, ids.viewer]) {
        await expectError(
            changePackage(superOrder.orderId, 'ALTERNATE', 'PREMIUM', 20000, adminId, 'Role ditolak'),
            '42501',
            'PACKAGE_CHANGE_ADMIN_ROLE_REQUIRED'
        );
    }

    // Pending installment is a hard blocker; review/reject it first.
    const pendingOrder = await createOrder(3, 2000);
    await db.query(`
        INSERT INTO public.kdj_departure_installments (
            order_id, pendaftar_id, installment_no, amount_idr, status
        ) VALUES ($1, $2, 1, 500, 'PENDING_VERIFICATION')
    `, [pendingOrder.orderId, pendingOrder.applicantId]);
    const pendingDocCount = await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents WHERE departure_order_id = $1
    `, [pendingOrder.orderId]);
    await expectError(
        changePackage(pendingOrder.orderId, 'NEXT', 'BASE', 10000, ids.finance, 'Change while pending'),
        '22023',
        'PACKAGE_CHANGE_PENDING_INSTALLMENT_REVIEW'
    );
    assert.equal(await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents WHERE departure_order_id = $1
    `, [pendingOrder.orderId]), pendingDocCount);

    // Lower-than-paid and exactly-paid targets are rejected; no zero/negative invoice.
    const overpaidOrder = await createOrder(4, 2000);
    const overpaidCount = await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents WHERE departure_order_id = $1
    `, [overpaidOrder.orderId]);
    await expectError(
        changePackage(overpaidOrder.orderId, 'LOW', 'BASE', 10000, ids.finance, 'Lower than paid'),
        '22023',
        'PACKAGE_CHANGE_OVERPAID_REFUND_REQUIRED'
    );
    assert.equal(await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents WHERE departure_order_id = $1
    `, [overpaidOrder.orderId]), overpaidCount);

    const exactOrder = await createOrder(5, 2000);
    const exactCount = await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents WHERE departure_order_id = $1
    `, [exactOrder.orderId]);
    await expectError(
        changePackage(exactOrder.orderId, 'EXACT', 'BASE', 10000, ids.finance, 'Exactly paid'),
        '22023',
        'PACKAGE_CHANGE_EXACT_PAID_MANUAL_SETTLEMENT'
    );
    assert.equal(await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents WHERE departure_order_id = $1
    `, [exactOrder.orderId]), exactCount);

    assert.equal(await scalar(`
        SELECT count(*)::text AS value FROM public.kdj_financial_documents
        WHERE amount_idr <= 0
    `), '0');

    // Validate the new permission boundary: only the two finance roles can execute.
    const rpcAcl = await one(`
        SELECT pg_catalog.has_function_privilege('anon', 'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)', 'EXECUTE') AS anon_exec,
               pg_catalog.has_function_privilege('authenticated', 'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)', 'EXECUTE') AS auth_exec,
               pg_catalog.has_function_privilege('service_role', 'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)', 'EXECUTE') AS service_exec
    `);
    assert.equal(rpcAcl.anon_exec, false);
    assert.equal(rpcAcl.auth_exec, false);
    assert.equal(rpcAcl.service_exec, true);

    // D-03b1 referral codes: defaults, idempotency, fail-loud validation and atomic quota.
    const today = await scalar("SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date::text AS value");
    const dateBefore = new Date(today + 'T00:00:00.000Z');
    dateBefore.setUTCDate(dateBefore.getUTCDate() - 1);
    const yesterday = dateBefore.toISOString().slice(0, 10);
    const createReferral = async (payload, actorAdminId = ids.super) => {
        const result = await one(
            'SELECT public.kdj_admin_upsert_referral_code($1::text, NULL::uuid, $2::jsonb, $3::uuid) AS result',
            ['CREATE', JSON.stringify(payload), actorAdminId]
        );
        return result.result.referral_code;
    };
    const codePayload = (code, extras = {}) => ({
        code, code_type: 'GENERAL_PROMO', period_month: '2026-12',
        valid_from: today, valid_until: today,
        registration_discount_amount_idr: 500000,
        platinum_extra_discount_amount_idr: 2000000,
        quota_limit: null, is_active: true,
        ...extras
    });
    const newApplicant = async (id, label = 'Referral Applicant') => {
        await db.query(
            `INSERT INTO public.pendaftar (id, nama_lengkap, no_wa, status_pendaftaran, pilihan_jurusan)
             VALUES ($1, $2, '+6281234567890', 'Draft', 'Fiqh')`,
            [id, label]
        );
    };
    const startRegistrationPayment = async (applicantId, referralCode = null, useLegacySignature = false) => {
        if (useLegacySignature) {
            return one('SELECT public.kdj_start_registration_payment($1::uuid) AS result', [applicantId]);
        }
        return one('SELECT public.kdj_start_registration_payment($1::uuid, $2::text) AS result', [applicantId, referralCode]);
    };

    const noCodeApplicant = '10000000-0000-4000-8000-000000000201';
    await newApplicant(noCodeApplicant, 'No Referral');
    const noCodeResult = await startRegistrationPayment(noCodeApplicant, null, true);
    assert.equal(Number(noCodeResult.result.amount_idr), 2000000, 'No referral code must retain the default registration fee.');
    const noCodePayment = await one(
        'SELECT * FROM public.kdj_registration_payments WHERE pendaftar_id = $1',
        [noCodeApplicant]
    );
    assert.equal(noCodePayment.base_amount_idr, 2000000);
    assert.equal(noCodePayment.discount_amount_idr, 0);
    assert.equal(noCodePayment.referral_code_id, null);
    assert.equal(noCodePayment.referral_code_snapshot, null);
    assert.equal(noCodePayment.referral_code_type_snapshot, null);

    const validReferral = await createReferral(codePayload('PROMO-VALID'));
    const validApplicant = '10000000-0000-4000-8000-000000000202';
    await newApplicant(validApplicant, 'Valid Referral');
    const validPaymentResult = await startRegistrationPayment(validApplicant, ' promo-valid ');
    assert.equal(Number(validPaymentResult.result.amount_idr), 1500000);
    const validPayment = await one(
        'SELECT * FROM public.kdj_registration_payments WHERE pendaftar_id = $1',
        [validApplicant]
    );
    assert.equal(validPayment.base_amount_idr, 2000000);
    assert.equal(validPayment.discount_amount_idr, 500000);
    assert.equal(validPayment.amount_idr, 1500000);
    assert.equal(validPayment.referral_code_id, validReferral.id);
    assert.equal(validPayment.referral_code_snapshot, 'PROMO-VALID');
    assert.equal(validPayment.referral_code_type_snapshot, 'GENERAL_PROMO');
    assert.equal(validPayment.referral_registration_discount_snapshot_idr, 500000);
    assert.equal(validPayment.referral_platinum_extra_discount_snapshot_idr, 2000000);
    assert.equal(await scalar('SELECT quota_used::text AS value FROM public.referral_codes WHERE id = $1', [validReferral.id]), '1');

    // A retry returns the original immutable payment before looking at a newly supplied bad code.
    const retryResult = await startRegistrationPayment(validApplicant, 'NOT-A-REAL-CODE');
    assert.equal(retryResult.result.payment_id, validPayment.id);
    assert.equal(Number(retryResult.result.amount_idr), 1500000);
    assert.equal(retryResult.result.referral_code_snapshot, 'PROMO-VALID');
    assert.equal(await scalar('SELECT quota_used::text AS value FROM public.referral_codes WHERE id = $1', [validReferral.id]), '1');
    await expectError(
        db.query(
            'UPDATE public.kdj_registration_payments SET referral_platinum_extra_discount_snapshot_idr = 900000 WHERE id = $1',
            [validPayment.id]
        ),
        '23514',
        'REGISTRATION_PAYMENT_REFERRAL_SNAPSHOT_IMMUTABLE'
    );

    const invalidApplicant = '10000000-0000-4000-8000-000000000203';
    await newApplicant(invalidApplicant, 'Invalid Referral');
    await expectError(startRegistrationPayment(invalidApplicant, 'MISSING-CODE'), '22023', 'REFERRAL_CODE_INVALID');
    assert.equal(await scalar('SELECT count(*)::text AS value FROM public.kdj_registration_payments WHERE pendaftar_id = $1', [invalidApplicant]), '0');

    const inactiveReferral = await createReferral(codePayload('PROMO-INACTIVE', { is_active: false }));
    const inactiveApplicant = '10000000-0000-4000-8000-000000000204';
    await newApplicant(inactiveApplicant, 'Inactive Referral');
    await expectError(startRegistrationPayment(inactiveApplicant, 'PROMO-INACTIVE'), '22023', 'REFERRAL_CODE_INACTIVE');
    assert.equal(await scalar('SELECT quota_used::text AS value FROM public.referral_codes WHERE id = $1', [inactiveReferral.id]), '0');
    assert.equal(await scalar('SELECT count(*)::text AS value FROM public.kdj_registration_payments WHERE pendaftar_id = $1', [inactiveApplicant]), '0');

    const expiredReferral = await createReferral(codePayload('PROMO-EXPIRED', {
        valid_from: yesterday, valid_until: yesterday
    }));
    const expiredApplicant = '10000000-0000-4000-8000-000000000205';
    await newApplicant(expiredApplicant, 'Expired Referral');
    await expectError(startRegistrationPayment(expiredApplicant, 'PROMO-EXPIRED'), '22023', 'REFERRAL_CODE_EXPIRED');
    assert.equal(await scalar('SELECT quota_used::text AS value FROM public.referral_codes WHERE id = $1', [expiredReferral.id]), '0');
    assert.equal(await scalar('SELECT count(*)::text AS value FROM public.kdj_registration_payments WHERE pendaftar_id = $1', [expiredApplicant]), '0');

    const quotaReferral = await createReferral(codePayload('PROMO-QUOTA', { quota_limit: 1 }));
    const quotaFirstApplicant = '10000000-0000-4000-8000-000000000206';
    await newApplicant(quotaFirstApplicant, 'Quota First');
    assert.equal(Number((await startRegistrationPayment(quotaFirstApplicant, 'PROMO-QUOTA')).result.amount_idr), 1500000);
    const quotaSecondApplicant = '10000000-0000-4000-8000-000000000207';
    await newApplicant(quotaSecondApplicant, 'Quota Exhausted');
    await expectError(startRegistrationPayment(quotaSecondApplicant, 'PROMO-QUOTA'), '22023', 'REFERRAL_CODE_QUOTA_EXHAUSTED');
    assert.equal(await scalar('SELECT quota_used::text AS value FROM public.referral_codes WHERE id = $1', [quotaReferral.id]), '1');
    assert.equal(await scalar('SELECT count(*)::text AS value FROM public.kdj_registration_payments WHERE pendaftar_id = $1', [quotaSecondApplicant]), '0');

    // Referral management RPC is callable only by an active Super Admin.
    for (const adminId of [ids.finance, ids.verifier, ids.consultant, ids.viewer]) {
        await expectError(
            db.query(
                'SELECT public.kdj_admin_upsert_referral_code($1::text, NULL::uuid, $2::jsonb, $3::uuid)',
                ['CREATE', JSON.stringify(codePayload('DENIED-' + adminId.slice(-2))), adminId]
            ),
            '42501',
            'REFERRAL_CODE_SUPER_ADMIN_REQUIRED'
        );
    }
    const referralAcl = await one(`
        SELECT
            pg_catalog.has_table_privilege('anon', 'public.referral_codes', 'SELECT') AS anon_select,
            pg_catalog.has_table_privilege('authenticated', 'public.referral_codes', 'SELECT') AS auth_select,
            pg_catalog.has_table_privilege('service_role', 'public.referral_codes', 'SELECT') AS service_select,
            pg_catalog.has_function_privilege('anon', 'public.kdj_admin_upsert_referral_code(text,uuid,jsonb,uuid)', 'EXECUTE') AS anon_exec,
            pg_catalog.has_function_privilege('authenticated', 'public.kdj_admin_upsert_referral_code(text,uuid,jsonb,uuid)', 'EXECUTE') AS auth_exec,
            pg_catalog.has_function_privilege('service_role', 'public.kdj_admin_upsert_referral_code(text,uuid,jsonb,uuid)', 'EXECUTE') AS service_exec
    `);
    assert.equal(referralAcl.anon_select, false);
    assert.equal(referralAcl.auth_select, false);
    assert.equal(referralAcl.service_select, true);
    assert.equal(referralAcl.anon_exec, false);
    assert.equal(referralAcl.auth_exec, false);
    assert.equal(referralAcl.service_exec, true);

    // Reopen must refresh only status/deadline: amount, referral snapshot and quota stay immutable.
    const reopenReferral = await createReferral(codePayload('PROMO-REOPEN', { quota_limit: 3 }));
    const reopenApplicant = '10000000-0000-4000-8000-000000000208';
    await newApplicant(reopenApplicant, 'Reopen Referral');
    const reopenStart = await startRegistrationPayment(reopenApplicant, 'PROMO-REOPEN');
    const reopenPaymentId = reopenStart.result.payment_id;
    await db.query(
        "UPDATE public.kdj_registration_payments SET status = 'EXPIRED', deadline_at = pg_catalog.now() - interval '1 day' WHERE id = $1",
        [reopenPaymentId]
    );
    const reopenBefore = await one('SELECT * FROM public.kdj_registration_payments WHERE id = $1', [reopenPaymentId]);
    const reopenResult = await one(
        'SELECT public.kdj_admin_reopen_registration_payment($1::uuid,$2::timestamptz,$3::text,$4::uuid) AS result',
        [reopenPaymentId, new Date(Date.now() + 86400000).toISOString(), 'Reopen payment for applicant', ids.finance]
    );
    assert.equal(reopenResult.result.status, 'REOPENED');
    const reopenAfter = await one('SELECT * FROM public.kdj_registration_payments WHERE id = $1', [reopenPaymentId]);
    assert.equal(reopenAfter.amount_idr, reopenBefore.amount_idr);
    assert.equal(reopenAfter.base_amount_idr, reopenBefore.base_amount_idr);
    assert.equal(reopenAfter.discount_amount_idr, reopenBefore.discount_amount_idr);
    assert.equal(reopenAfter.referral_code_id, reopenBefore.referral_code_id);
    assert.equal(reopenAfter.referral_code_snapshot, 'PROMO-REOPEN');
    assert.equal(reopenAfter.referral_code_type_snapshot, 'GENERAL_PROMO');
    assert.equal(reopenAfter.referral_registration_discount_snapshot_idr, 500000);
    assert.equal(reopenAfter.referral_platinum_extra_discount_snapshot_idr, 2000000);
    assert.equal(await scalar('SELECT quota_used::text AS value FROM public.referral_codes WHERE id = $1', [reopenReferral.id]), '1');
    const reopenInvoice = await one(`
        SELECT document_snapshot FROM public.kdj_financial_documents
        WHERE registration_payment_id = $1 AND document_type = 'INVOICE'
        ORDER BY issued_at DESC LIMIT 1
    `, [reopenPaymentId]);
    assert.equal(reopenInvoice.document_snapshot.base_amount_idr, 2000000);
    assert.equal(reopenInvoice.document_snapshot.discount_amount_idr, 500000);
    assert.equal(reopenInvoice.document_snapshot.referral_code_snapshot, 'PROMO-REOPEN');

    // An expired monthly code continues to fund Platinum pricing from the payment snapshot.
    const snapshotReferral = await createReferral(codePayload('PROMO-SNAPSHOT'));
    const platinumApplicant = '10000000-0000-4000-8000-000000000209';
    await newApplicant(platinumApplicant, 'Expired Snapshot Platinum');
    const platinumPayment = await startRegistrationPayment(platinumApplicant, 'PROMO-SNAPSHOT');
    await db.query(
        "UPDATE public.kdj_registration_payments SET status = 'PAID', paid_at = pg_catalog.now() WHERE id = $1",
        [platinumPayment.result.payment_id]
    );

    const nonPlatinumApplicant = '10000000-0000-4000-8000-000000000210';
    await newApplicant(nonPlatinumApplicant, 'Non Platinum');
    const nonPlatinumPayment = await startRegistrationPayment(nonPlatinumApplicant, 'PROMO-SNAPSHOT');
    await db.query("UPDATE public.kdj_registration_payments SET status = 'PAID' WHERE id = $1", [nonPlatinumPayment.result.payment_id]);

    const manualApplicant = '10000000-0000-4000-8000-000000000211';
    await newApplicant(manualApplicant, 'Manual Switch');
    const manualPayment = await startRegistrationPayment(manualApplicant, 'PROMO-SNAPSHOT');
    await db.query("UPDATE public.kdj_registration_payments SET status = 'PAID' WHERE id = $1", [manualPayment.result.payment_id]);

    // The code is now expired, but the three already-created payment snapshots remain valid.
    await db.query(
        'UPDATE public.referral_codes SET valid_from = $2::date, valid_until = $2::date WHERE id = $1',
        [snapshotReferral.id, yesterday]
    );
    await db.query(
        "UPDATE public.pendaftar SET status_pendaftaran = 'Approved' WHERE id = $1",
        [platinumApplicant]
    );
    const selectedPlatinum = await one(
        "SELECT public.kdj_select_departure_package($1::uuid, 'PLATINUM_SYARIAH') AS result",
        [platinumApplicant]
    );
    const platinumOrder = selectedPlatinum.result.order;
    assert.equal(platinumOrder.base_amount_idr, 50500000);
    assert.equal(platinumOrder.discount_amount_idr, 2000000);
    assert.equal(platinumOrder.total_amount_idr, 48500000);
    assert.equal(platinumOrder.remaining_amount_idr, 48500000);
    const platinumInvoice = await one(
        "SELECT document_snapshot FROM public.kdj_financial_documents WHERE departure_order_id = $1 AND document_type = 'INVOICE'",
        [platinumOrder.id]
    );
    assert.equal(platinumInvoice.document_snapshot.package_base_amount_idr, 50500000);
    assert.equal(platinumInvoice.document_snapshot.package_discount_amount_idr, 2000000);
    assert.equal(platinumInvoice.document_snapshot.package_referral_code_snapshot, 'PROMO-SNAPSHOT');
    assert.equal(platinumInvoice.document_snapshot.package_net_amount_idr, 48500000);

    // The same snapshot cannot discount a non-Platinum package.
    await db.query("UPDATE public.pendaftar SET status_pendaftaran = 'Approved' WHERE id = $1", [nonPlatinumApplicant]);
    const selectedNonPlatinum = await one(
        "SELECT public.kdj_select_departure_package($1::uuid, 'SIAP_KULIAH') AS result",
        [nonPlatinumApplicant]
    );
    assert.equal(selectedNonPlatinum.result.order.base_amount_idr, 18900000);
    assert.equal(selectedNonPlatinum.result.order.discount_amount_idr, 0);
    assert.equal(selectedNonPlatinum.result.order.total_amount_idr, 18900000);

    // Manual package replacement recalculates from the same immutable snapshot in both directions.
    const manualOrderId = '20000000-0000-4000-8000-000000000211';
    await db.query(`
        INSERT INTO public.kdj_departure_orders (
            id, pendaftar_id, package_id, package_name, total_amount_idr, paid_amount_idr,
            remaining_amount_idr, payment_status, is_locked, base_amount_idr, discount_amount_idr
        ) VALUES ($1, $2, 'SIAP_KULIAH', 'Paket Siap Kuliah', 18900000, 0, 18900000, 'UNPAID', false, 18900000, 0)
    `, [manualOrderId, manualApplicant]);
    const manualInitialInvoice = await scalar(`
        SELECT public.kdj_create_financial_document(
            'INVOICE', 'TEST', NULL, 'D03B1:MANUAL:INITIAL', $1, NULL, $2, 18900000,
            NULL, pg_catalog.jsonb_build_object('amount_idr', 18900000), '+6281234567890', NULL
        ) AS value
    `, [manualApplicant, manualOrderId]);
    const manualToPlatinum = await changePackage(
        manualOrderId, 'PLATINUM_SYARIAH', 'SIAP_KULIAH', 18900000, ids.finance, 'Switch to Platinum using referral snapshot'
    );
    assert.equal(manualToPlatinum.result.new_total_amount_idr, 48500000);
    assert.equal(manualToPlatinum.result.remaining_amount_idr, 48500000);
    assert.equal(manualToPlatinum.result.order.base_amount_idr, 50500000);
    assert.equal(manualToPlatinum.result.order.discount_amount_idr, 2000000);
    const manualPlatinumInvoice = await one(
        "SELECT document_snapshot FROM public.kdj_financial_documents WHERE departure_order_id = $1 AND document_type = 'INVOICE' AND status = 'ISSUED'",
        [manualOrderId]
    );
    assert.equal(manualPlatinumInvoice.document_snapshot.package_base_amount_idr, 50500000);
    assert.equal(manualPlatinumInvoice.document_snapshot.package_discount_amount_idr, 2000000);
    assert.equal(manualPlatinumInvoice.document_snapshot.package_referral_code_snapshot, 'PROMO-SNAPSHOT');
    assert.equal(manualPlatinumInvoice.document_snapshot.package_net_amount_idr, 48500000);

    const manualToNonPlatinum = await changePackage(
        manualOrderId, 'SIAP_KULIAH', 'PLATINUM_SYARIAH', 48500000, ids.finance, 'Switch back to non-Platinum'
    );
    assert.equal(manualToNonPlatinum.result.new_total_amount_idr, 18900000);
    assert.equal(manualToNonPlatinum.result.order.base_amount_idr, 18900000);
    assert.equal(manualToNonPlatinum.result.order.discount_amount_idr, 0);

    // An invalid Platinum discount configuration must fail closed.
    const invalidDiscountCode = await createReferral(codePayload('PROMO-TOO-LARGE', {
        platinum_extra_discount_amount_idr: 50500000
    }));
    const invalidDiscountApplicant = '10000000-0000-4000-8000-000000000212';
    await newApplicant(invalidDiscountApplicant, 'Invalid Platinum Discount');
    const invalidDiscountPayment = await startRegistrationPayment(invalidDiscountApplicant, 'PROMO-TOO-LARGE');
    await db.query("UPDATE public.kdj_registration_payments SET status = 'PAID' WHERE id = $1", [invalidDiscountPayment.result.payment_id]);
    await db.query("UPDATE public.pendaftar SET status_pendaftaran = 'Approved' WHERE id = $1", [invalidDiscountApplicant]);
    await expectError(
        db.query("SELECT public.kdj_select_departure_package($1::uuid, 'PLATINUM_SYARIAH')", [invalidDiscountApplicant]),
        '22023',
        'REFERRAL_PLATINUM_DISCOUNT_CONFIGURATION_INVALID'
    );
    assert.equal(await scalar(
        'SELECT count(*)::text AS value FROM public.kdj_departure_orders WHERE pendaftar_id = $1',
        [invalidDiscountApplicant]
    ), '0');

    console.log('PASS: GENERAL_PROMO registration payment uses Rp2m without a code and Rp1.5m with the default Rp500k discount.');
    console.log('PASS: invalid, inactive, expired and exhausted codes fail-loud; retry is idempotent and does not consume quota twice.');
    console.log('PASS: payment reopen preserves fee/referral snapshots and quota; snapshot still discounts Platinum after the live code expires.');
    console.log('PASS: Platinum receives the snapshot Rp2m extra discount; non-Platinum receives none; manual package switches recalculate both ways.');
    console.log('PASS: Super Admin-only referral management, RLS/ACL, immutable document snapshots and Platinum configuration fail-closed.');

    console.log('PASS: applicant package changes are blocked after the first invoice even when paid_amount_idr = 0.');
    console.log('PASS: Admin Keuangan and Super Admin may change packages; other three admin roles are rejected.');
    console.log('PASS: pending installments and new package totals <= verified paid amount are blocked without a zero/negative invoice.');
    console.log('PASS: old invoice is SUPERSEDED, its pending outbox is failed, and exactly one positive remaining-balance invoice replaces it.');
    console.log('PASS: event captures actor/role/reason/package prices/paid/remaining; receipt and H-45 exception remain untouched.');
    console.log('PASS: stale replay does not duplicate an invoice; D-03a1 function security metadata and RPC ACL are preserved.');
} finally {
    await db.close();
}
