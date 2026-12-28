import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261228130000_kdj_refund_requests_v1.sql'), 'utf8');
const db = new PGlite();

const ids = {
    super: '90000000-0000-4000-8000-000000000001',
    finance: '90000000-0000-4000-8000-000000000002',
    verifier: '90000000-0000-4000-8000-000000000003',
    consultant: '90000000-0000-4000-8000-000000000004',
    viewer: '90000000-0000-4000-8000-000000000005',
    full: '91000000-0000-4000-8000-000000000001',
    diff: '91000000-0000-4000-8000-000000000002',
    pending: '91000000-0000-4000-8000-000000000003',
    zero: '91000000-0000-4000-8000-000000000004',
    superCase: '91000000-0000-4000-8000-000000000005',
    high: 'HIGH_PLATINUM',
    low: 'LOW_PLATINUM',
    invalid: 'INELIGIBLE_PACKAGE'
};

const bootstrap = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (
    id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false,
    file_size_limit bigint, allowed_mime_types text[]
);
CREATE TABLE storage.objects (bucket_id text NOT NULL, name text NOT NULL);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.admins (
    id uuid PRIMARY KEY, role text NOT NULL, is_active boolean NOT NULL DEFAULT true,
    disabled_at timestamptz
);
CREATE TABLE public.pendaftar (
    id uuid PRIMARY KEY, nama_lengkap text NOT NULL, no_wa text NOT NULL,
    nama_leads text, status_pendaftaran text NOT NULL DEFAULT 'Approved',
    pilihan_kampus text, pilihan_jurusan text,
    registration_payment_status text NOT NULL DEFAULT 'PAID',
    required_docs_approved boolean NOT NULL DEFAULT true,
    passport_status text NOT NULL DEFAULT 'BELUM_ADA'
);
CREATE TABLE public.kdj_departure_packages (
    id text PRIMARY KEY, name text NOT NULL, base_price_idr integer NOT NULL CHECK (base_price_idr > 0),
    description text NOT NULL DEFAULT '', includes_ticket_visa boolean NOT NULL DEFAULT false,
    is_platinum boolean NOT NULL DEFAULT false, is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE public.kdj_departure_package_eligibility (
    package_id text NOT NULL REFERENCES public.kdj_departure_packages(id) ON DELETE RESTRICT,
    campus text NOT NULL, major text, all_majors boolean NOT NULL DEFAULT false
);
CREATE TABLE public.kdj_registration_payments (
    id bigserial PRIMARY KEY,
    pendaftar_id uuid NOT NULL UNIQUE REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    amount_idr integer NOT NULL DEFAULT 2000000,
    status text NOT NULL DEFAULT 'PAID',
    referral_code_snapshot text,
    referral_platinum_extra_discount_snapshot_idr integer NOT NULL DEFAULT 0
);
CREATE TABLE public.kdj_departure_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pendaftar_id uuid NOT NULL UNIQUE REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    package_id text NOT NULL REFERENCES public.kdj_departure_packages(id) ON DELETE RESTRICT,
    package_name text NOT NULL, base_amount_idr integer NOT NULL,
    discount_amount_idr integer NOT NULL DEFAULT 0,
    total_amount_idr integer NOT NULL CHECK (total_amount_idr > 0),
    paid_amount_idr integer NOT NULL DEFAULT 0 CHECK (paid_amount_idr >= 0),
    remaining_amount_idr integer NOT NULL CHECK (remaining_amount_idr >= 0),
    payment_status text NOT NULL DEFAULT 'UNPAID',
    is_locked boolean NOT NULL DEFAULT false,
    first_paid_at timestamptz, fully_paid_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT kdj_departure_orders_amount_consistency CHECK (paid_amount_idr + remaining_amount_idr = total_amount_idr)
);
CREATE TABLE public.kdj_departure_installments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id) ON DELETE RESTRICT,
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    installment_no integer NOT NULL,
    amount_idr integer NOT NULL CHECK (amount_idr > 0),
    object_path text NOT NULL DEFAULT 'fixture/object',
    original_filename text NOT NULL DEFAULT 'proof.pdf',
    mime_type text NOT NULL DEFAULT 'application/pdf',
    size_bytes bigint NOT NULL DEFAULT 10,
    sha256 text,
    status text NOT NULL,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    verified_at timestamptz,
    CONSTRAINT test_installment_number_unique UNIQUE(order_id, installment_no)
);
CREATE TABLE public.kdj_departure_payment_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id) ON DELETE RESTRICT,
    installment_id uuid,
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    event_type text NOT NULL CHECK (event_type IN (
        'PACKAGE_SELECTED','INSTALLMENT_SUBMITTED','INSTALLMENT_VERIFIED','INSTALLMENT_REJECTED',
        'PACKAGE_FULLY_PAID','H45_EXCEPTION_APPROVED','H45_EXCEPTION_SUPERSEDED',
        'H45_EXCEPTION_REVOKED','H45_EXCEPTION_INVALIDATED_BY_DATE_CHANGE','PACKAGE_CHANGED_MANUAL'
    )),
    amount_idr integer, previous_paid_amount_idr integer, new_paid_amount_idr integer, remaining_amount_idr integer,
    actor_type text, actor_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    actor_role text CHECK (actor_role IS NULL OR actor_role IN ('Super Admin','Admin Keuangan')),
    reason text, previous_package_id text, new_package_id text,
    previous_total_amount_idr integer, new_total_amount_idr integer,
    h45_exception_id uuid, note text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.kdj_financial_documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    document_type text NOT NULL CHECK (document_type IN ('INVOICE','RECEIPT')),
    document_number text NOT NULL UNIQUE,
    source_type text NOT NULL DEFAULT 'DEPARTURE_PAYMENT_EVENT',
    source_event_id uuid,
    source_key text NOT NULL UNIQUE,
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    registration_payment_id bigint,
    departure_order_id uuid REFERENCES public.kdj_departure_orders(id) ON DELETE RESTRICT,
    amount_idr integer NOT NULL CHECK (amount_idr > 0),
    currency text NOT NULL DEFAULT 'IDR',
    issued_at timestamptz NOT NULL DEFAULT now(),
    due_at timestamptz,
    paid_at timestamptz,
    supersedes_document_id uuid,
    document_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    storage_bucket text,
    storage_path text,
    sha256 text,
    status text NOT NULL CHECK (status IN ('ISSUED','PAID','SUPERSEDED','VOID')),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.kdj_financial_document_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id uuid NOT NULL REFERENCES public.kdj_financial_documents(id) ON DELETE RESTRICT,
    event_type text NOT NULL CHECK (event_type IN ('VOIDED','SUPERSEDED','RENDERED')),
    previous_status text, new_status text, actor_type text, actor_admin_id uuid,
    reason text, metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE public.kdj_financial_document_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id uuid NOT NULL REFERENCES public.kdj_financial_documents(id) ON DELETE RESTRICT,
    status text NOT NULL
);

CREATE OR REPLACE FUNCTION public.test_cancel_void_outbox()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $function$
BEGIN
    IF NEW.status NOT IN ('ISSUED','PAID') AND OLD.status IS DISTINCT FROM NEW.status THEN
        UPDATE public.kdj_financial_document_outbox
        SET status = 'FAILED'
        WHERE document_id = NEW.id AND status = 'PENDING';
    END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER test_cancel_void_outbox AFTER UPDATE OF status ON public.kdj_financial_documents
FOR EACH ROW EXECUTE FUNCTION public.test_cancel_void_outbox();

CREATE OR REPLACE FUNCTION public.test_emit_package_invoice()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $function$
BEGIN
    IF NEW.event_type = 'PACKAGE_SELECTED' THEN
        INSERT INTO public.kdj_financial_documents (
            document_type, document_number, source_type, source_event_id, source_key,
            pendaftar_id, departure_order_id, amount_idr, status, document_snapshot
        ) VALUES (
            'INVOICE', 'INV-' || NEW.id::text, 'DEPARTURE_PAYMENT_EVENT', NEW.id,
            'DEPARTURE:' || NEW.order_id::text || ':PACKAGE_INVOICE:' || NEW.id::text,
            NEW.pendaftar_id, NEW.order_id, NEW.amount_idr, 'ISSUED',
            jsonb_build_object('source_order_id',NEW.order_id)
        );
    END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER test_emit_package_invoice AFTER INSERT ON public.kdj_departure_payment_events
FOR EACH ROW EXECUTE FUNCTION public.test_emit_package_invoice();

INSERT INTO public.admins(id,role) VALUES
 ('90000000-0000-4000-8000-000000000001','Super Admin'),
 ('90000000-0000-4000-8000-000000000002','Admin Keuangan'),
 ('90000000-0000-4000-8000-000000000003','Admin Verifikator'),
 ('90000000-0000-4000-8000-000000000004','Admin Konsultan'),
 ('90000000-0000-4000-8000-000000000005','Admin Viewer');

INSERT INTO public.kdj_departure_packages(id,name,base_price_idr,description,is_platinum,is_active) VALUES
 ('HIGH_PLATINUM','Paket Platinum Utama',40000000,'High fixture',true,true),
 ('LOW_PLATINUM','Paket Platinum Tujuan',30000000,'Low fixture',true,true),
 ('INELIGIBLE_PACKAGE','Paket Tidak Eligible',25000000,'Not eligible',true,true);
INSERT INTO public.kdj_departure_package_eligibility(package_id,campus,major,all_majors) VALUES
 ('HIGH_PLATINUM','University of Jordan','Dirosat Islamiyah',false),
 ('LOW_PLATINUM','University of Jordan','Dirosat Islamiyah',false),
 ('INELIGIBLE_PACKAGE','Yarmouk University','Ekonomi Syariah',false);

INSERT INTO public.pendaftar(id,nama_lengkap,no_wa,pilihan_kampus,pilihan_jurusan) VALUES
 ('91000000-0000-4000-8000-000000000001','Full Refund','+962790000001','University of Jordan','Dirosat Islamiyah'),
 ('91000000-0000-4000-8000-000000000002','Price Difference','+962790000002','University of Jordan','Dirosat Islamiyah'),
 ('91000000-0000-4000-8000-000000000003','Pending Review','+962790000003','University of Jordan','Dirosat Islamiyah'),
 ('91000000-0000-4000-8000-000000000004','Zero Refund','+962790000004','University of Jordan','Dirosat Islamiyah'),
 ('91000000-0000-4000-8000-000000000005','Super Admin Refund','+962790000005','University of Jordan','Dirosat Islamiyah');

INSERT INTO public.kdj_registration_payments(pendaftar_id,status,referral_code_snapshot,referral_platinum_extra_discount_snapshot_idr)
SELECT id,'PAID','GENERAL_PROMO',1000000 FROM public.pendaftar;

CREATE OR REPLACE FUNCTION public.kdj_is_departure_package_eligible(p_package_id text,p_campus text,p_major text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
    SELECT EXISTS (
        SELECT 1 FROM public.kdj_departure_package_eligibility e
        WHERE e.package_id=p_package_id AND e.campus=p_campus
          AND (e.all_majors IS TRUE OR e.major IS NOT DISTINCT FROM p_major)
    );
$function$;
REVOKE ALL ON FUNCTION public.kdj_is_departure_package_eligible(text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_is_departure_package_eligible(text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_resolve_departure_package_net_price(p_pendaftar_id uuid,p_package_id text,p_base_price_idr integer)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_is_platinum boolean; v_code text; v_discount integer;
BEGIN
    SELECT is_platinum INTO v_is_platinum FROM public.kdj_departure_packages WHERE id=p_package_id;
    SELECT referral_code_snapshot,referral_platinum_extra_discount_snapshot_idr INTO v_code,v_discount
    FROM public.kdj_registration_payments WHERE pendaftar_id=p_pendaftar_id;
    IF v_is_platinum IS TRUE AND v_code IS NOT NULL THEN RETURN p_base_price_idr-COALESCE(v_discount,0); END IF;
    RETURN p_base_price_idr;
END;
$function$;
REVOKE ALL ON FUNCTION public.kdj_resolve_departure_package_net_price(uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_resolve_departure_package_net_price(uuid,text,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_select_departure_package(p_pendaftar_id uuid,p_package_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v_pendaftar public.pendaftar%ROWTYPE;
    v_pkg public.kdj_departure_packages%ROWTYPE;
    v_order public.kdj_departure_orders%ROWTYPE;
    v_net_amount_idr integer;
    v_discount_amount_idr integer;
    v_event_id uuid;
BEGIN
    SELECT * INTO v_pendaftar FROM public.pendaftar WHERE id=p_pendaftar_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'APPLICANT_NOT_FOUND'; END IF;
    IF pg_catalog.lower(pg_catalog.btrim(COALESCE(v_pendaftar.pilihan_jurusan,'')))='umum' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='BLOCKED_UMUM_CONSULTATION';
    END IF;
    IF v_pendaftar.status_pendaftaran <> 'Approved' THEN RAISE EXCEPTION 'APPLICANT_NOT_APPROVED'; END IF;
    IF v_pendaftar.registration_payment_status <> 'PAID' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='REGISTRATION_PAYMENT_NOT_PAID';
    END IF;
    IF v_pendaftar.required_docs_approved IS NOT TRUE THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='REQUIRED_DOCUMENTS_NOT_APPROVED';
    END IF;
    IF v_pendaftar.passport_status NOT IN ('SUDAH_ADA','BELUM_ADA') THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PASSPORT_STATUS_UNRESOLVED';
    END IF;
    SELECT * INTO v_pkg FROM public.kdj_departure_packages WHERE id=p_package_id AND is_active IS TRUE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_NOT_FOUND_OR_INACTIVE'; END IF;

    IF NOT public.kdj_is_departure_package_eligible(v_pkg.id,v_pendaftar.pilihan_kampus,v_pendaftar.pilihan_jurusan) THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR';
    END IF;
    v_net_amount_idr := public.kdj_resolve_departure_package_net_price(p_pendaftar_id,v_pkg.id,v_pkg.base_price_idr);
    IF v_net_amount_idr IS NULL OR v_net_amount_idr <= 0 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID';
    END IF;
    v_discount_amount_idr := v_pkg.base_price_idr-v_net_amount_idr;

    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE pendaftar_id = p_pendaftar_id
    FOR UPDATE;
    IF FOUND THEN
        IF v_order.is_locked IS TRUE THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_LOCKED_INVOICE_ISSUED'; END IF;
        UPDATE public.kdj_departure_orders SET package_id=v_pkg.id,package_name=v_pkg.name,
            base_amount_idr=v_pkg.base_price_idr,discount_amount_idr=v_discount_amount_idr,
            total_amount_idr=v_net_amount_idr,remaining_amount_idr=v_net_amount_idr,updated_at=pg_catalog.now()
        WHERE id=v_order.id RETURNING * INTO v_order;
    ELSE
        INSERT INTO public.kdj_departure_orders(
            pendaftar_id,package_id,package_name,base_amount_idr,discount_amount_idr,
            total_amount_idr,paid_amount_idr,remaining_amount_idr,payment_status,is_locked
        ) VALUES (
            p_pendaftar_id,v_pkg.id,v_pkg.name,v_pkg.base_price_idr,v_discount_amount_idr,
            v_net_amount_idr,0,v_net_amount_idr,'UNPAID',false
        ) RETURNING * INTO v_order;
    END IF;
    INSERT INTO public.kdj_departure_payment_events(
        order_id,pendaftar_id,event_type,amount_idr,previous_paid_amount_idr,
        new_paid_amount_idr,remaining_amount_idr,actor_type,note
    ) VALUES (
        v_order.id,p_pendaftar_id,'PACKAGE_SELECTED',v_order.total_amount_idr,0,0,
        v_order.remaining_amount_idr,'STUDENT','Paket dipilih'
    ) RETURNING id INTO v_event_id;
    RETURN pg_catalog.to_jsonb(v_order);
END;
$function$;
REVOKE ALL ON FUNCTION public.kdj_select_departure_package(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_select_departure_package(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_submit_departure_installment(
    p_pendaftar_id uuid,p_amount_idr integer,p_object_path text,p_original_filename text,
    p_mime_type text,p_size_bytes bigint,p_sha256 text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_order public.kdj_departure_orders%ROWTYPE; v_installment_id uuid;
BEGIN
    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE pendaftar_id = p_pendaftar_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;
    IF v_order.remaining_amount_idr <= 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ORDER_ALREADY_PAID';
    END IF;
    IF p_amount_idr <> v_order.remaining_amount_idr THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'H45_FULL_PAYMENT_REQUIRED';
    END IF;
    IF p_amount_idr <= 0 OR p_amount_idr > v_order.remaining_amount_idr THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INSTALLMENT_EXCEEDS_REMAINING_AMOUNT';
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_departure_installments
        WHERE order_id=v_order.id AND status='PENDING_VERIFICATION') THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='HAS_PENDING_INSTALLMENT_UNDER_REVIEW';
    END IF;
    INSERT INTO public.kdj_departure_installments(
        order_id,pendaftar_id,installment_no,amount_idr,object_path,original_filename,
        mime_type,size_bytes,sha256,status
    ) VALUES (
        v_order.id,p_pendaftar_id,1,p_amount_idr,p_object_path,p_original_filename,
        p_mime_type,p_size_bytes,p_sha256,'PENDING_VERIFICATION'
    ) RETURNING id INTO v_installment_id;
    RETURN jsonb_build_object('success',true,'installment_id',v_installment_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.kdj_submit_departure_installment(uuid,integer,text,text,text,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_submit_departure_installment(uuid,integer,text,text,text,bigint,text) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_change_departure_package(
    p_order_id uuid,p_package_id text,p_expected_package_id text,
    p_expected_total_amount_idr integer,p_reason text,p_actor_admin_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_order public.kdj_departure_orders%ROWTYPE;
    v_student public.pendaftar%ROWTYPE;
    v_package public.kdj_departure_packages%ROWTYPE;
    v_new_total_idr integer;
    v_previous_package_id text;
BEGIN
    SELECT * INTO v_admin FROM public.admins WHERE id=p_actor_admin_id
      AND is_active IS TRUE AND disabled_at IS NULL
      AND role IN ('Super Admin','Admin Keuangan') FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='PACKAGE_CHANGE_ADMIN_ROLE_REQUIRED'; END IF;

    SELECT * INTO v_order FROM public.kdj_departure_orders WHERE id=p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'DEPARTURE_ORDER_NOT_FOUND';
    END IF;

    IF v_order.package_id IS DISTINCT FROM p_expected_package_id
       OR v_order.total_amount_idr IS DISTINCT FROM p_expected_total_amount_idr THEN
        RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='PACKAGE_CHANGE_STALE_STATE';
    END IF;

    SELECT * INTO v_student FROM public.pendaftar WHERE id=v_order.pendaftar_id;
    SELECT * INTO v_package FROM public.kdj_departure_packages WHERE id=p_package_id AND is_active IS TRUE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_NOT_FOUND_OR_INACTIVE'; END IF;
    IF NOT public.kdj_is_departure_package_eligible(v_package.id,v_student.pilihan_kampus,v_student.pilihan_jurusan) THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR';
    END IF;
    IF EXISTS (SELECT 1 FROM public.kdj_departure_installments
        WHERE order_id=v_order.id AND status='PENDING_VERIFICATION') THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_CHANGE_PENDING_INSTALLMENT_REVIEW';
    END IF;

    v_previous_package_id := v_order.package_id;
    v_new_total_idr := public.kdj_resolve_departure_package_net_price(v_order.pendaftar_id,v_package.id,v_package.base_price_idr);
    UPDATE public.kdj_departure_orders SET package_id=v_package.id,package_name=v_package.name,
        base_amount_idr=v_package.base_price_idr,discount_amount_idr=v_package.base_price_idr-v_new_total_idr,
        total_amount_idr=v_new_total_idr,remaining_amount_idr=v_new_total_idr-paid_amount_idr,
        updated_at=pg_catalog.now()
    WHERE id=v_order.id RETURNING * INTO v_order;
    RETURN pg_catalog.to_jsonb(v_order);
END;
$function$;
REVOKE ALL ON FUNCTION public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_get_departure_h45_followup_status(p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_order public.kdj_departure_orders%ROWTYPE;
BEGIN
    SELECT * INTO v_order
    FROM public.kdj_departure_orders
    WHERE id = p_order_id;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='DEPARTURE_ORDER_NOT_FOUND'; END IF;
    RETURN jsonb_build_object('h45_due_date',NULL,'payment_restriction_applies',false,'order_id',v_order.id);
END;
$function$;
REVOKE ALL ON FUNCTION public.kdj_get_departure_h45_followup_status(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_get_departure_h45_followup_status(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_list_departure_h45_followups()
RETURNS TABLE(order_id uuid,pending_verification_count integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
    SELECT o.id AS order_id, 0::integer AS pending_verification_count
    FROM public.kdj_departure_orders AS o
    WHERE o.remaining_amount_idr > 0
      AND o.payment_status IS DISTINCT FROM 'PAID'
    ORDER BY
        o.id;
$function$;
REVOKE ALL ON FUNCTION public.kdj_admin_list_departure_h45_followups() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_list_departure_h45_followups() TO service_role;
`;

function failMarker(error, marker) {
    assert.ok(error, 'Expected SQL error containing ' + marker);
    assert.ok(String(error.message || error).includes(marker), String(error.message || error));
}
async function expectError(promise, marker) {
    let caught;
    try { await promise; } catch (error) { caught = error; }
    failMarker(caught, marker);
}
async function query(sql, params = []) {
    return db.query(sql, params);
}
async function selectPackage(pendaftarId, packageId) {
    const result = await query('SELECT public.kdj_select_departure_package($1::uuid,$2::text) AS result', [pendaftarId, packageId]);
    return result.rows[0].result;
}
async function addVerified(orderId, pendaftarId, amount, status = 'VERIFIED') {
    await query(
        `INSERT INTO public.kdj_departure_installments(
            order_id,pendaftar_id,installment_no,amount_idr,status,verified_at
        ) VALUES ($1::uuid,$2::uuid,1,$3,$4,CASE WHEN $4='VERIFIED' THEN now() ELSE NULL END)`,
        [orderId, pendaftarId, amount, status]
    );
    await query(
        `UPDATE public.kdj_departure_orders
         SET paid_amount_idr=$2,remaining_amount_idr=total_amount_idr-$2,
             payment_status=CASE WHEN total_amount_idr=$2 THEN 'PAID' ELSE 'PARTIALLY_PAID' END,
             is_locked=true,fully_paid_at=CASE WHEN total_amount_idr=$2 THEN now() ELSE NULL END
         WHERE id=$1::uuid`,
        [orderId, amount]
    );
}
async function createRefund({
    orderId, type = 'FULL_PACKAGE', target = null, deduction = 0, reason = 'Kasus pengecualian terverifikasi',
    actor = ids.finance, key
}) {
    const result = await query(
        `SELECT public.kdj_admin_create_refund_request(
            $1::uuid,$2::text,$3::text,$4::text,$5::integer,$6::text,$7::text,$8::text,$9::uuid
        ) AS result`,
        [orderId, type, 'APPROVED_EXCEPTION', target, deduction,
            deduction > 0 ? 'Biaya administrasi pengecualian' : null,
            reason, key || ('refund-idem-' + orderId.slice(-4) + '-' + type), actor]
    );
    return result.rows[0].result.refund;
}
async function attachEvidence(refundId, applicantId, type, actor = ids.finance) {
    const fileId = type === 'DEDUCTION'
        ? 'a1000000-0000-4000-8000-000000000001'
        : 'a1000000-0000-4000-8000-000000000002';
    return query(
        `SELECT public.kdj_admin_attach_refund_evidence(
            $1::uuid,$2::text,$3::text,$4::text,$5::text,$6::bigint,$7::text,$8::uuid
        ) AS result`,
        [refundId, type, applicantId + '/' + refundId + '/' + type + '/' + fileId + '.pdf',
            type.toLowerCase() + '-proof.pdf', 'application/pdf', 120,
            'a'.repeat(64), actor]
    );
}
async function decide(refundId, action, actor = ids.finance, reason = null) {
    return query(
        'SELECT public.kdj_admin_decide_refund_request($1::uuid,$2::text,$3::text,$4::uuid) AS result',
        [refundId, action, reason, actor]
    );
}
async function transfer(refundId, actor = ids.finance) {
    return query('SELECT public.kdj_admin_complete_refund_transfer($1::uuid,$2::uuid) AS result', [refundId, actor]);
}

async function main() {
    await db.exec(bootstrap);

    const before = await query(`
        SELECT p.proname,p.proowner::text AS owner,p.proacl::text AS acl,
            p.proconfig::text AS config,p.prosecdef AS security_definer
        FROM pg_catalog.pg_proc p
        WHERE p.oid IN (
            'public.kdj_select_departure_package(uuid,text)'::regprocedure,
            'public.kdj_submit_departure_installment(uuid,integer,text,text,text,bigint,text)'::regprocedure,
            'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)'::regprocedure,
            'public.kdj_get_departure_h45_followup_status(uuid)'::regprocedure,
            'public.kdj_admin_list_departure_h45_followups()'::regprocedure
        ) ORDER BY p.proname`);

    await db.exec(migration);

    const after = await query(`
        SELECT p.proname,p.proowner::text AS owner,p.proacl::text AS acl,
            p.proconfig::text AS config,p.prosecdef AS security_definer
        FROM pg_catalog.pg_proc p
        WHERE p.oid IN (
            'public.kdj_select_departure_package(uuid,text)'::regprocedure,
            'public.kdj_submit_departure_installment(uuid,integer,text,text,text,bigint,text)'::regprocedure,
            'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)'::regprocedure,
            'public.kdj_get_departure_h45_followup_status(uuid)'::regprocedure,
            'public.kdj_admin_list_departure_h45_followups()'::regprocedure
        ) ORDER BY p.proname`);
    assert.deepEqual(after.rows, before.rows, 'Guarded pg_get_functiondef patch must preserve owner/ACL/SECURITY DEFINER/search_path.');

    const policies = await query(`SELECT public,file_size_limit,allowed_mime_types FROM storage.buckets WHERE id='kdj-refund-evidence'`);
    assert.equal(policies.rows.length, 1);
    assert.equal(policies.rows[0].public, false);
    assert.equal(Number(policies.rows[0].file_size_limit), 5242880);
    assert.deepEqual(policies.rows[0].allowed_mime_types, ['application/pdf','image/jpeg','image/png']);

    const paymentPolicy = await query('SELECT refund_policy FROM public.kdj_registration_payments LIMIT 1');
    assert.equal(paymentPolicy.rows[0].refund_policy, 'NON_REFUNDABLE');
    await expectError(
        query(`UPDATE public.kdj_registration_payments SET refund_policy='REFUNDABLE' WHERE pendaftar_id=$1::uuid`, [ids.full]),
        'kdj_registration_payments_refund_policy_check'
    );

    const fullOrder = await selectPackage(ids.full, ids.high);
    assert.equal(Number(fullOrder.total_amount_idr), 39000000);
    const fullOrderId = fullOrder.id;
    await addVerified(fullOrderId, ids.full, 39000000);
    const fullInvoiceBefore = await query(
        `SELECT id,document_number,source_key,amount_idr,document_snapshot
         FROM public.kdj_financial_documents
         WHERE departure_order_id=$1::uuid AND document_type='INVOICE'`,
        [fullOrderId]
    );
    assert.equal(fullInvoiceBefore.rows.length, 1);
    const fullInvoice = fullInvoiceBefore.rows[0];
    const receiptBefore = await query(
        `INSERT INTO public.kdj_financial_documents(
            document_type,document_number,source_key,pendaftar_id,departure_order_id,
            amount_idr,status,document_snapshot
        ) VALUES ('RECEIPT','RCPT-FULL-1','RECEIPT:' || $1::text,$2::uuid,$1::uuid,39000000,'PAID','{"kind":"old-receipt"}'::jsonb)
        RETURNING id`,
        [fullOrderId, ids.full]
    );
    await query(
        `INSERT INTO public.kdj_financial_document_outbox(document_id,status)
         VALUES ($1::uuid,'PENDING')`, [fullInvoice.id]
    );

    const fullRefund = await createRefund({
        orderId: fullOrderId, type: 'FULL_PACKAGE', deduction: 1000000,
        actor: ids.finance, key: 'full-refund-idempotency-001'
    });
    assert.equal(fullRefund.refund_type, 'FULL_PACKAGE');
    assert.equal(Number(fullRefund.gross_amount_idr), 39000000);
    assert.equal(Number(fullRefund.deduction_amount_idr), 1000000);
    assert.equal(Number(fullRefund.net_amount_idr), 38000000);
    await expectError(decide(fullRefund.id, 'APPROVE', ids.finance), 'REFUND_DEDUCTION_EVIDENCE_REQUIRED_BEFORE_APPROVAL');
    await attachEvidence(fullRefund.id, ids.full, 'DEDUCTION', ids.finance);
    await decide(fullRefund.id, 'APPROVE', ids.finance);
    await attachEvidence(fullRefund.id, ids.full, 'TRANSFER', ids.finance);
    await transfer(fullRefund.id, ids.finance);

    const fullOrderAfter = await query(
        `SELECT order_lifecycle_status,cancelled_refund_request_id,cancelled_by_admin_id,cancelled_reason
         FROM public.kdj_departure_orders WHERE id=$1::uuid`, [fullOrderId]
    );
    assert.equal(fullOrderAfter.rows[0].order_lifecycle_status, 'CANCELLED');
    const h45List = await query(
        'SELECT count(*)::integer AS count FROM public.kdj_admin_list_departure_h45_followups() WHERE order_id=$1::uuid',
        [fullOrderId]
    );
    assert.equal(h45List.rows[0].count, 0, 'Admin H-45 list must ignore CANCELLED package orders.');
    assert.equal(fullOrderAfter.rows[0].cancelled_refund_request_id, fullRefund.id);
    assert.equal(fullOrderAfter.rows[0].cancelled_by_admin_id, ids.finance);
    assert.ok(fullOrderAfter.rows[0].cancelled_reason.length >= 3);

    const oldInvoiceAfter = await query(
        `SELECT status,amount_idr,document_number,source_key,document_snapshot
         FROM public.kdj_financial_documents WHERE id=$1::uuid`, [fullInvoice.id]
    );
    assert.equal(oldInvoiceAfter.rows[0].status, 'VOID');
    assert.equal(Number(oldInvoiceAfter.rows[0].amount_idr), 39000000);
    assert.equal(oldInvoiceAfter.rows[0].document_number, fullInvoice.document_number);
    assert.equal(oldInvoiceAfter.rows[0].source_key, fullInvoice.source_key);
    assert.deepEqual(oldInvoiceAfter.rows[0].document_snapshot, fullInvoice.document_snapshot);

    const receiptAfter = await query(
        'SELECT id,document_type,status,amount_idr FROM public.kdj_financial_documents WHERE id=$1::uuid',
        [receiptBefore.rows[0].id]
    );
    assert.equal(receiptAfter.rows[0].document_type, 'RECEIPT');
    assert.equal(receiptAfter.rows[0].status, 'PAID');
    const outboxAfter = await query(
        'SELECT status FROM public.kdj_financial_document_outbox WHERE document_id=$1::uuid',
        [fullInvoice.id]
    );
    assert.equal(outboxAfter.rows[0].status, 'FAILED');

    await expectError(
        query('SELECT public.kdj_get_departure_h45_followup_status($1::uuid)', [fullOrderId]),
        'DEPARTURE_ORDER_NOT_FOUND'
    );

    const reselected = await selectPackage(ids.full, ids.low);
    assert.notEqual(reselected.id, fullOrderId, 'After FULL_PACKAGE refund, applicant must get a new order UUID.');
    assert.equal(reselected.order_lifecycle_status, 'ACTIVE');
    const fullHistory = await query(
        'SELECT id,order_lifecycle_status FROM public.kdj_departure_orders WHERE pendaftar_id=$1::uuid ORDER BY created_at,id',
        [ids.full]
    );
    assert.equal(fullHistory.rows.length, 2);
    assert.equal(fullHistory.rows.filter((row) => row.order_lifecycle_status === 'CANCELLED').length, 1);
    assert.equal(fullHistory.rows.filter((row) => row.order_lifecycle_status === 'ACTIVE').length, 1);
    const sourceKeys = await query(
        'SELECT source_key FROM public.kdj_financial_documents WHERE departure_order_id IN ($1::uuid,$2::uuid) AND document_type=\'INVOICE\' ORDER BY source_key',
        [fullOrderId, reselected.id]
    );
    assert.equal(sourceKeys.rows.length, 2);
    assert.notEqual(sourceKeys.rows[0].source_key, sourceKeys.rows[1].source_key);
    const noZeroInvoices = await query(
        'SELECT count(*)::integer AS count FROM public.kdj_financial_documents WHERE document_type=\'INVOICE\' AND amount_idr<=0'
    );
    assert.equal(noZeroInvoices.rows[0].count, 0);

    const diffOrder = await selectPackage(ids.diff, ids.high);
    assert.equal(Number(diffOrder.total_amount_idr), 39000000);
    await addVerified(diffOrder.id, ids.diff, 39000000);
    await expectError(
        createRefund({ orderId: diffOrder.id, type: 'PACKAGE_PRICE_DIFFERENCE', target: ids.invalid,
            actor: ids.finance, key: 'bad-target-refund-key-01' }),
        'PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR'
    );
    const diffRefund = await createRefund({
        orderId: diffOrder.id, type: 'PACKAGE_PRICE_DIFFERENCE', target: ids.low,
        deduction: 2000000, actor: ids.finance, key: 'diff-refund-idempotency-001'
    });
    assert.equal(Number(diffRefund.gross_amount_idr), 10000000);
    assert.equal(Number(diffRefund.deduction_amount_idr), 2000000);
    assert.equal(Number(diffRefund.net_amount_idr), 8000000);
    assert.equal(diffRefund.target_package_id, ids.low);

    await expectError(
        query('SELECT public.kdj_submit_departure_installment($1::uuid,1000,$2,$3,$4,100,$5)', [
            ids.diff,'test/refund-blocked.pdf','refund-blocked.pdf','application/pdf','a'.repeat(64)
        ]),
        'ACTIVE_REFUND_REQUEST_BLOCKS_INSTALLMENT'
    );
    await expectError(
        query('SELECT public.kdj_admin_change_departure_package($1::uuid,$2,$3,$4,$5,$6)', [
            diffOrder.id, ids.low, ids.high, 39000000, 'Ganti paket saat refund aktif', ids.finance
        ]),
        'ACTIVE_REFUND_REQUEST_BLOCKS_PACKAGE_CHANGE'
    );

    await attachEvidence(diffRefund.id, ids.diff, 'DEDUCTION', ids.finance);
    await decide(diffRefund.id, 'APPROVE', ids.finance);
    await attachEvidence(diffRefund.id, ids.diff, 'TRANSFER', ids.finance);
    await transfer(diffRefund.id, ids.finance);
    const diffOrderAfter = await query(
        `SELECT package_id,base_amount_idr,discount_amount_idr,total_amount_idr,paid_amount_idr,
            remaining_amount_idr,payment_status,order_lifecycle_status
         FROM public.kdj_departure_orders WHERE id=$1::uuid`, [diffOrder.id]
    );
    assert.equal(diffOrderAfter.rows[0].package_id, ids.low);
    assert.equal(Number(diffOrderAfter.rows[0].base_amount_idr), 30000000);
    assert.equal(Number(diffOrderAfter.rows[0].discount_amount_idr), 1000000);
    assert.equal(Number(diffOrderAfter.rows[0].total_amount_idr), 29000000);
    assert.equal(Number(diffOrderAfter.rows[0].paid_amount_idr), 29000000);
    assert.equal(Number(diffOrderAfter.rows[0].remaining_amount_idr), 0);
    assert.equal(diffOrderAfter.rows[0].payment_status, 'PAID');
    assert.equal(diffOrderAfter.rows[0].order_lifecycle_status, 'ACTIVE');
    const generalPromo = await query(
        `SELECT referral_code_snapshot,referral_platinum_extra_discount_snapshot_idr
         FROM public.kdj_registration_payments WHERE pendaftar_id=$1::uuid`, [ids.diff]
    );
    assert.equal(generalPromo.rows[0].referral_code_snapshot, 'GENERAL_PROMO');
    assert.equal(Number(generalPromo.rows[0].referral_platinum_extra_discount_snapshot_idr), 1000000);

    const pendingOrder = await selectPackage(ids.pending, ids.high);
    await query(
        `INSERT INTO public.kdj_departure_installments(
            order_id,pendaftar_id,installment_no,amount_idr,status
        ) VALUES ($1::uuid,$2::uuid,1,100000,'PENDING_VERIFICATION')`,
        [pendingOrder.id, ids.pending]
    );
    await expectError(
        createRefund({ orderId: pendingOrder.id, actor: ids.finance, key: 'pending-review-refund-01' }),
        'REFUND_PENDING_INSTALLMENT_REVIEW'
    );

    const zeroOrder = await selectPackage(ids.zero, ids.high);
    await addVerified(zeroOrder.id, ids.zero, 39000000);
    await expectError(
        createRefund({ orderId: zeroOrder.id, deduction: 39000000,
            actor: ids.finance, key: 'zero-net-refund-key-001' }),
        'REFUND_NET_AMOUNT_MUST_BE_POSITIVE'
    );
    await expectError(
        query(`INSERT INTO public.refund_requests(
            order_id,pendaftar_id,refund_type,exception_category,status,source_package_id,
            source_package_name,source_package_base_amount_idr,source_package_discount_amount_idr,
            source_order_total_amount_idr,gross_amount_idr,deduction_amount_idr,net_amount_idr,
            request_reason,requested_by_admin_id,idempotency_key
        ) VALUES ($1::uuid,$2::uuid,'FULL_PACKAGE','APPROVED_EXCEPTION','REQUESTED',$3,'Test',40000000,1000000,39000000,
            39000000,1000000,39000000,'Alasan memadai',$4,'invalid-reconciliation-01')`,
            [zeroOrder.id,ids.zero,ids.high,ids.finance]),
        'refund_requests_amount_reconciliation_check'
    );
    await expectError(
        query(`INSERT INTO public.refund_requests(
            order_id,pendaftar_id,refund_type,exception_category,status,source_package_id,
            source_package_name,source_package_base_amount_idr,source_package_discount_amount_idr,
            source_order_total_amount_idr,gross_amount_idr,deduction_amount_idr,net_amount_idr,
            request_reason,requested_by_admin_id,idempotency_key
        ) VALUES ($1::uuid,$2::uuid,'FULL_PACKAGE','APPROVED_EXCEPTION','REQUESTED',$3,'Test',40000000,1000000,39000000,
            39000000,1000000,38000000,'Alasan memadai',$4,'missing-deduction-reason-01')`,
            [zeroOrder.id,ids.zero,ids.high,ids.finance]),
        'refund_requests_deduction_reason_check'
    );

    const superOrder = await selectPackage(ids.superCase, ids.high);
    await addVerified(superOrder.id, ids.superCase, 39000000);
    const superRefund = await createRefund({
        orderId: superOrder.id, actor: ids.super,
        key: 'super-admin-single-actor-01'
    });
    await decide(superRefund.id, 'APPROVE', ids.super);
    await attachEvidence(superRefund.id, ids.superCase, 'TRANSFER', ids.super);
    await transfer(superRefund.id, ids.super);
    const superStatus = await query('SELECT status FROM public.refund_requests WHERE id=$1::uuid', [superRefund.id]);
    assert.equal(superStatus.rows[0].status, 'TRANSFERRED');

    await expectError(
        query('DELETE FROM public.refund_requests WHERE id=$1::uuid', [superRefund.id]),
        'REFUND_REQUEST_HARD_DELETE_FORBIDDEN'
    );

    const eventAudit = await query(
        `SELECT event_type,refund_request_id FROM public.kdj_departure_payment_events
         WHERE refund_request_id IN ($1::uuid,$2::uuid,$3::uuid)
         ORDER BY created_at`,
        [fullRefund.id,diffRefund.id,superRefund.id]
    );
    assert.ok(eventAudit.rows.some((row) => row.event_type === 'REFUND_REQUESTED' && row.refund_request_id === fullRefund.id));
    assert.ok(eventAudit.rows.some((row) => row.event_type === 'REFUND_TRANSFERRED' && row.refund_request_id === diffRefund.id));

    const acl = await query(`
        SELECT
          has_function_privilege('anon','public.kdj_admin_create_refund_request(uuid,text,text,text,integer,text,text,text,uuid)','EXECUTE') AS anon_rpc,
          has_function_privilege('authenticated','public.kdj_admin_complete_refund_transfer(uuid,uuid)','EXECUTE') AS auth_rpc,
          has_function_privilege('service_role','public.kdj_admin_create_refund_request(uuid,text,text,text,integer,text,text,text,uuid)','EXECUTE') AS service_rpc,
          has_table_privilege('anon','public.refund_requests','SELECT') AS anon_select,
          has_table_privilege('authenticated','public.refund_requests','SELECT') AS auth_select,
          has_table_privilege('service_role','public.refund_requests','SELECT') AS service_select,
          has_table_privilege('service_role','public.refund_requests','DELETE') AS service_delete
    `);
    assert.deepEqual(acl.rows[0], {
        anon_rpc: false, auth_rpc: false, service_rpc: true,
        anon_select: false, auth_select: false, service_select: true, service_delete: false
    });

    const cancellationCheck = await query(
        `SELECT pg_catalog.pg_get_constraintdef(oid) AS definition
         FROM pg_catalog.pg_constraint
         WHERE conrelid='public.kdj_departure_orders'::regclass
           AND conname='kdj_departure_orders_cancel_metadata_check'`
    );
    assert.match(cancellationCheck.rows[0].definition, /CANCELLED/);

    console.log('[PASS] D-04a PGlite migration: non-refundable registration fee; order ACTIVE/CANCELLED partial uniqueness; full refund -> VOID/CANCELLED/new package order; unique source keys; untouched receipts/installments; package difference with deductions and GENERAL_PROMO snapshot; eligibility; pending gate; active refund blocks; Finance/Super Admin single actor; evidence prerequisites; no zero-net refund; append-only refund rows; H-45 active-only; strict RPC/RLS privileges.');
    await db.close();
}

main().catch(async (error) => {
    console.error(error);
    await db.close();
    process.exitCode = 1;
});
