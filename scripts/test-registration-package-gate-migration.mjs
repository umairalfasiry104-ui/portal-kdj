import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261228100000_kdj_registration_package_gate_v1.sql'),
  'utf8'
);
const db = new PGlite();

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
  no_wa text NOT NULL UNIQUE,
  nama_lengkap text,
  tanggal_lahir date,
  jenis_kelamin text,
  alamat_lengkap text,
  asal_sekolah text,
  tahun_lulus integer,
  pilihan_kampus text,
  pilihan_jurusan text,
  status_pendaftaran text NOT NULL DEFAULT 'Draft',
  status_pembayaran text NOT NULL DEFAULT 'Belum Bayar',
  bukti_bayar_url text,
  nominal_tagihan integer NOT NULL DEFAULT 1500000,
  passport_status text NOT NULL DEFAULT 'BELUM_ADA'
    CHECK (passport_status IN ('SUDAH_ADA', 'BELUM_ADA')),
  catatan_pembayaran text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.kdj_registration_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pendaftar_id uuid NOT NULL UNIQUE REFERENCES public.pendaftar(id),
  invoice_ref text NOT NULL UNIQUE,
  amount_idr integer NOT NULL CHECK (amount_idr > 0),
  payment_method text NOT NULL DEFAULT 'MANUAL_TRANSFER',
  status text NOT NULL DEFAULT 'PENDING_PAYMENT'
    CHECK (status IN ('PENDING_PAYMENT','PROOF_SUBMITTED','REVISION_REQUIRED','PAID','EXPIRED','REOPENED')),
  initial_submission_at timestamptz NOT NULL,
  deadline_at timestamptz NOT NULL,
  current_proof_id uuid,
  paid_at timestamptz,
  verified_by uuid,
  verified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.kdj_registration_payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES public.kdj_registration_payments(id),
  pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
  event_type text NOT NULL,
  previous_status text,
  new_status text,
  actor_type text NOT NULL,
  actor_admin_id uuid,
  reason text,
  evidence jsonb
);

CREATE TABLE public.kdj_registration_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
  event_type text NOT NULL,
  previous_status text,
  new_status text,
  actor_type text NOT NULL,
  actor_admin_id uuid,
  reason text
);

CREATE TABLE public.dokumen_pendaftar (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
  jenis_dokumen text NOT NULL,
  file_path text NOT NULL,
  status_dokumen text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now()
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
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.kdj_departure_payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id),
  pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
  event_type text NOT NULL,
  amount_idr integer,
  previous_paid_amount_idr integer,
  new_paid_amount_idr integer,
  remaining_amount_idr integer,
  actor_type text NOT NULL,
  actor_admin_id uuid,
  note text
);

CREATE TABLE public.kdj_registration_payment_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES public.kdj_registration_payments(id),
  attempt_no integer NOT NULL,
  object_path text NOT NULL,
  original_filename text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text,
  status text NOT NULL DEFAULT 'SUBMITTED',
  is_current boolean NOT NULL DEFAULT true,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_reason text
);

-- Latest D-02a version of the function: the Markaz Lughah NULL-major
-- exception is already present before D-03a1 is applied.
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
  SELECT * INTO v_pendaftar FROM public.pendaftar WHERE id = p_pendaftar_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND'; END IF;

  IF NULLIF(pg_catalog.btrim(v_pendaftar.nama_lengkap), '') IS NULL
     OR v_pendaftar.tanggal_lahir IS NULL
     OR NULLIF(pg_catalog.btrim(v_pendaftar.jenis_kelamin), '') IS NULL
     OR NULLIF(pg_catalog.btrim(v_pendaftar.alamat_lengkap), '') IS NULL
     OR NULLIF(pg_catalog.btrim(v_pendaftar.asal_sekolah), '') IS NULL
     OR v_pendaftar.tahun_lulus IS NULL
     OR NULLIF(pg_catalog.btrim(v_pendaftar.pilihan_kampus), '') IS NULL
     OR (
       NULLIF(pg_catalog.btrim(v_pendaftar.pilihan_jurusan), '') IS NULL
       AND v_pendaftar.pilihan_kampus <> 'Markaz Lughah (WISE University)'
       ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INITIAL_REGISTRATION_DATA_INCOMPLETE';
  END IF;

  IF v_pendaftar.status_pendaftaran IS NULL
     OR v_pendaftar.status_pendaftaran NOT IN ('Draft', 'draft_berkas') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REGISTRATION_STATE_NOT_ELIGIBLE_FOR_PAYMENT';
  END IF;

  SELECT * INTO v_payment
  FROM public.kdj_registration_payments
  WHERE pendaftar_id = p_pendaftar_id
  FOR UPDATE;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', true, 'created', false, 'payment_id', v_payment.id,
      'invoice_ref', v_payment.invoice_ref, 'amount_idr', v_payment.amount_idr,
      'status', v_payment.status, 'deadline_at', v_payment.deadline_at
    );
  END IF;

  IF v_pendaftar.status_pembayaran IN ('Lunas', 'Menunggu Verifikasi', 'Ditolak')
     OR NULLIF(pg_catalog.btrim(v_pendaftar.bukti_bayar_url), '') IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'code', 'LEGACY_PAYMENT_REQUIRES_RECONCILIATION');
  END IF;

  v_invoice_ref := 'KDJ-REG-' || pg_catalog.upper(
    pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 12)
  );

  INSERT INTO public.kdj_registration_payments (
    pendaftar_id, invoice_ref, amount_idr, payment_method, status,
    initial_submission_at, deadline_at
  )
  VALUES (
    p_pendaftar_id, v_invoice_ref, 1500000, 'MANUAL_TRANSFER', 'PENDING_PAYMENT',
    pg_catalog.now(), pg_catalog.now() + interval '24 hours'
  )
  ON CONFLICT (pendaftar_id) DO NOTHING
  RETURNING * INTO v_payment;

  IF v_payment.id IS NOT NULL THEN
    v_inserted := true;
    INSERT INTO public.kdj_registration_payment_events (
      payment_id, pendaftar_id, event_type, previous_status, new_status, actor_type, reason
    ) VALUES (
      v_payment.id, p_pendaftar_id, 'INITIAL_FORM_SUBMITTED', NULL, 'PENDING_PAYMENT',
      'CUSTOMER', 'Initial registration form accepted; 24-hour payment deadline created by server.'
    );
    INSERT INTO public.kdj_registration_events (
      pendaftar_id, event_type, previous_status, new_status, actor_type, reason
    ) VALUES (
      p_pendaftar_id, 'INITIAL_FORM_SUBMITTED', NULL, 'PENDING_PAYMENT',
      'CUSTOMER', 'Initial registration data completed and submitted.'
    ) ON CONFLICT DO NOTHING;
  ELSE
    SELECT * INTO v_payment FROM public.kdj_registration_payments WHERE pendaftar_id = p_pendaftar_id;
  END IF;

  UPDATE public.pendaftar
  SET nominal_tagihan = 1500000,
      status_pembayaran = CASE v_payment.status
        WHEN 'PAID' THEN 'Lunas'
        WHEN 'PROOF_SUBMITTED' THEN 'Menunggu Verifikasi'
        WHEN 'REVISION_REQUIRED' THEN 'Ditolak'
        ELSE 'Belum Bayar'
      END,
      updated_at = pg_catalog.now()
  WHERE id = p_pendaftar_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true, 'created', v_inserted, 'payment_id', v_payment.id,
    'invoice_ref', v_payment.invoice_ref, 'amount_idr', v_payment.amount_idr,
    'status', v_payment.status, 'deadline_at', v_payment.deadline_at
  );
END;
$function$;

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
BEGIN
  IF p_payment_id IS NULL OR p_new_deadline IS NULL
       OR p_new_deadline <= pg_catalog.now()
       OR p_reason IS NULL OR length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000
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

  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PAYMENT_REOPEN_ROLE_REQUIRED'; END IF;

  SELECT * INTO v_payment FROM public.kdj_registration_payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REGISTRATION_PAYMENT_NOT_FOUND'; END IF;
  IF v_payment.status NOT IN ('PENDING_PAYMENT', 'REOPENED', 'EXPIRED', 'REVISION_REQUIRED') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PAYMENT_STATE_NOT_REOPENABLE';
  END IF;
  IF v_payment.status IN ('PENDING_PAYMENT', 'REOPENED')
     AND v_payment.deadline_at > pg_catalog.now() THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PAYMENT_DEADLINE_NOT_EXPIRED';
  END IF;
  IF v_payment.status IN ('PENDING_PAYMENT', 'REOPENED', 'REVISION_REQUIRED')
     AND v_payment.deadline_at <= pg_catalog.now() THEN
    v_previous_status := 'EXPIRED';
    INSERT INTO public.kdj_registration_payment_events (
      payment_id, pendaftar_id, event_type, previous_status, new_status, actor_type, reason
    ) VALUES (
      v_payment.id, v_payment.pendaftar_id, 'PAYMENT_EXPIRED',
      v_payment.status, 'EXPIRED', 'SYSTEM',
      'Current payment deadline passed without an eligible proof submission.'
    );
  ELSE
    v_previous_status := v_payment.status;
  END IF;

  UPDATE public.kdj_registration_payments
  SET status = 'REOPENED',
      deadline_at = p_new_deadline,
      updated_at = pg_catalog.now()
  WHERE id = p_payment_id;

  UPDATE public.pendaftar
  SET status_pembayaran = 'Belum Bayar',
      catatan_pembayaran = pg_catalog.btrim(p_reason),
      updated_at = pg_catalog.now()
  WHERE id = v_payment.pendaftar_id;

  INSERT INTO public.kdj_registration_payment_events (
    payment_id, pendaftar_id, event_type, previous_status, new_status,
    actor_type, actor_admin_id, reason, evidence
  ) VALUES (
    p_payment_id, v_payment.pendaftar_id, 'PAYMENT_REOPENED',
    v_previous_status, 'REOPENED', 'ADMIN', p_actor_admin_id,
    pg_catalog.btrim(p_reason),
    pg_catalog.jsonb_build_object('new_deadline_at', p_new_deadline)
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true, 'payment_id', p_payment_id, 'status', 'REOPENED', 'deadline_at', p_new_deadline
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_select_departure_package(p_pendaftar_id uuid, p_package_id text)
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
  SELECT * INTO v_pendaftar FROM public.pendaftar WHERE id = p_pendaftar_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND'; END IF;

  IF COALESCE(pg_catalog.lower(pg_catalog.btrim(v_pendaftar.pilihan_jurusan)), '') = 'umum' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'BLOCKED_UMUM_CONSULTATION';
  END IF;

    IF v_pendaftar.status_pendaftaran <> 'Approved' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'APPLICATION_NOT_APPROVED';
    END IF;

  SELECT * INTO v_pkg FROM public.kdj_departure_packages WHERE id = p_package_id AND is_active IS TRUE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_FOUND_OR_INACTIVE'; END IF;

  SELECT * INTO v_order FROM public.kdj_departure_orders WHERE pendaftar_id = p_pendaftar_id FOR UPDATE;
  IF FOUND THEN
    IF v_order.is_locked IS TRUE OR v_order.paid_amount_idr > 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_ALREADY_LOCKED_CANNOT_CHANGE';
    END IF;
    UPDATE public.kdj_departure_orders
    SET package_id = v_pkg.id, package_name = v_pkg.name, total_amount_idr = v_pkg.base_price_idr,
        remaining_amount_idr = v_pkg.base_price_idr, updated_at = pg_catalog.now()
    WHERE id = v_order.id RETURNING * INTO v_order;
  ELSE
    INSERT INTO public.kdj_departure_orders (
      pendaftar_id, package_id, package_name, total_amount_idr, paid_amount_idr,
      remaining_amount_idr, payment_status, is_locked
    ) VALUES (
      p_pendaftar_id, v_pkg.id, v_pkg.name, v_pkg.base_price_idr, 0,
      v_pkg.base_price_idr, 'UNPAID', false
    ) RETURNING * INTO v_order;
  END IF;

  INSERT INTO public.kdj_departure_payment_events (
    order_id, pendaftar_id, event_type, amount_idr, previous_paid_amount_idr,
    new_paid_amount_idr, remaining_amount_idr, actor_type, note
  ) VALUES (
    v_order.id, p_pendaftar_id, 'PACKAGE_SELECTED', v_order.total_amount_idr, 0,
    0, v_order.remaining_amount_idr, 'STUDENT', 'pendaftar memilih ' || v_pkg.name
  );

  RETURN pg_catalog.jsonb_build_object('success', true, 'order', pg_catalog.to_jsonb(v_order));
END;
$function$;

-- Focused model of the existing proof-submit/review semantics. Its submit path
-- rejects a late upload; the review path intentionally does not reject a proof
-- solely because the 24-hour deadline passed after timely upload.
CREATE OR REPLACE FUNCTION public.kdj_record_registration_payment_proof(
  p_pendaftar_id uuid, p_object_path text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_payment public.kdj_registration_payments%ROWTYPE;
  v_proof_id uuid;
BEGIN
  SELECT * INTO v_payment FROM public.kdj_registration_payments
  WHERE pendaftar_id = p_pendaftar_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REGISTRATION_PAYMENT_NOT_FOUND'; END IF;
  IF v_payment.status NOT IN ('PENDING_PAYMENT', 'REVISION_REQUIRED', 'REOPENED') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PAYMENT_PROOF_STATE_NOT_ELIGIBLE';
  END IF;
  IF pg_catalog.now() > v_payment.deadline_at THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PAYMENT_DEADLINE_PASSED';
  END IF;
  INSERT INTO public.kdj_registration_payment_proofs (payment_id, attempt_no, object_path, original_filename, mime_type, size_bytes)
  VALUES (v_payment.id, 1, p_object_path, 'proof.pdf', 'application/pdf', 100)
  RETURNING id INTO v_proof_id;
  UPDATE public.kdj_registration_payments SET status='PROOF_SUBMITTED', current_proof_id=v_proof_id WHERE id=v_payment.id;
  RETURN pg_catalog.jsonb_build_object('success', true, 'proof_id', v_proof_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_review_registration_payment(p_payment_id uuid, p_proof_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_payment public.kdj_registration_payments%ROWTYPE;
BEGIN
  SELECT * INTO v_payment FROM public.kdj_registration_payments WHERE id=p_payment_id FOR UPDATE;
  IF NOT FOUND OR v_payment.status <> 'PROOF_SUBMITTED' OR v_payment.current_proof_id IS DISTINCT FROM p_proof_id THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'PAYMENT_PROOF_REVIEW_STALE';
  END IF;
  -- Deliberately no deadline predicate here: timely submitted proof remains reviewable.
  UPDATE public.kdj_registration_payment_proofs SET status='APPROVED', reviewed_at=pg_catalog.now()
  WHERE id=p_proof_id AND is_current IS TRUE AND status='SUBMITTED';
  UPDATE public.kdj_registration_payments SET status='PAID', paid_at=pg_catalog.now() WHERE id=p_payment_id;
  RETURN pg_catalog.jsonb_build_object('success', true, 'status', 'PAID');
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_start_registration_payment(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_start_registration_payment(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.kdj_admin_reopen_registration_payment(uuid,timestamptz,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_reopen_registration_payment(uuid,timestamptz,text,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.kdj_select_departure_package(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_select_departure_package(uuid,text) TO service_role;

INSERT INTO public.kdj_departure_packages (id,name,base_price_idr) VALUES ('SIAP_KULIAH','Paket Siap Kuliah',18900000);

INSERT INTO public.admins (id,role,is_active,disabled_at,nama_admin)
VALUES ('90000000-0000-4000-8000-000000000001','Admin Keuangan',true,NULL,'Admin Keuangan');

INSERT INTO public.pendaftar (
 id,no_wa,nama_lengkap,tanggal_lahir,jenis_kelamin,alamat_lengkap,asal_sekolah,
 tahun_lulus,pilihan_kampus,pilihan_jurusan,status_pendaftaran,passport_status
) VALUES
 ('10000000-0000-4000-8000-000000000001','081000000001','Markaz Baru','2000-01-01','Laki-laki','Alamat','MA',2020,'Markaz Lughah (WISE University)',NULL,'draft_berkas','BELUM_ADA'),
 ('10000000-0000-4000-8000-000000000002','081000000002','Legacy 1,5jt','2000-01-01','Laki-laki','Alamat','MA',2020,'University of Jordan','Fiqh wa Ushul','draft_berkas','BELUM_ADA'),
 ('10000000-0000-4000-8000-000000000003','081000000003','Belum PAID','2000-01-01','Laki-laki','Alamat','MA',2020,'University of Jordan','Fiqh wa Ushul','Approved','BELUM_ADA'),
 ('10000000-0000-4000-8000-000000000004','081000000004','Dokumen Belum Approved','2000-01-01','Laki-laki','Alamat','MA',2020,'University of Jordan','Fiqh wa Ushul','Approved','BELUM_ADA'),
 ('10000000-0000-4000-8000-000000000005','081000000005','Passport Pending','2000-01-01','Laki-laki','Alamat','MA',2020,'University of Jordan','Fiqh wa Ushul','Approved','SUDAH_ADA'),
 ('10000000-0000-4000-8000-000000000006','081000000006','Markaz Gate Pass','2000-01-01','Laki-laki','Alamat','MA',2020,'Markaz Lughah (WISE University)',NULL,'Approved','BELUM_ADA'),
 ('10000000-0000-4000-8000-000000000007','081000000007','Umum Block','2000-01-01','Laki-laki','Alamat','MA',2020,'University of Jordan','Umum','Approved','BELUM_ADA');

-- Four required canonical documents, status lowercase as in the active Portal contract.
INSERT INTO public.dokumen_pendaftar (pendaftar_id,jenis_dokumen,file_path,status_dokumen)
SELECT applicants.id, required_doc.document_type, applicants.no_wa || '/' || required_doc.document_type || '.pdf', 'approved'
FROM public.pendaftar AS applicants
CROSS JOIN (VALUES ('pasfoto'),('ijazah'),('transkrip'),('akta_kelahiran')) AS required_doc(document_type)
WHERE applicants.id IN (
 '10000000-0000-4000-8000-000000000001',
 '10000000-0000-4000-8000-000000000002',
 '10000000-0000-4000-8000-000000000003',
 '10000000-0000-4000-8000-000000000004',
 '10000000-0000-4000-8000-000000000005',
 '10000000-0000-4000-8000-000000000006',
 '10000000-0000-4000-8000-000000000007'
);
INSERT INTO public.dokumen_pendaftar (pendaftar_id,jenis_dokumen,file_path,status_dokumen)
VALUES ('10000000-0000-4000-8000-000000000004','ijazah','pending-ijazah.pdf','pending'),
       ('10000000-0000-4000-8000-000000000005','PASSPORT','pending-passport.pdf','pending');

-- PAID test records used by package gate scenarios.
INSERT INTO public.kdj_registration_payments
 (id,pendaftar_id,invoice_ref,amount_idr,status,initial_submission_at,deadline_at)
VALUES
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','INV-LEGACY',1500000,'EXPIRED',now()-interval '3 days',now()-interval '2 days'),
 ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000003','INV-NOT-PAID',2000000,'EXPIRED',now()-interval '2 days',now()-interval '1 day'),
 ('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000004','INV-DOC-PENDING',2000000,'PAID',now()-interval '2 days',now()-interval '1 day'),
 ('20000000-0000-4000-8000-000000000005','10000000-0000-4000-8000-000000000005','INV-PASSPORT-PENDING',2000000,'PAID',now()-interval '2 days',now()-interval '1 day'),
 ('20000000-0000-4000-8000-000000000006','10000000-0000-4000-8000-000000000006','INV-MARKAZ',2000000,'PAID',now()-interval '2 days',now()-interval '1 day'),
 ('20000000-0000-4000-8000-000000000007','10000000-0000-4000-8000-000000000007','INV-UMUM',2000000,'PAID',now()-interval '2 days',now()-interval '1 day');

-- Proof submitted before expiry: status is PROOF_SUBMITTED after the deadline,
-- and Admin verification is still allowed because the review RPC does not
-- re-check the deadline.
INSERT INTO public.pendaftar (id,no_wa,nama_lengkap,status_pendaftaran,status_pembayaran,nominal_tagihan,passport_status)
VALUES ('10000000-0000-4000-8000-000000000008','081000000008','Proof Before Expiry','draft_berkas','Belum Bayar',1500000,'BELUM_ADA');
INSERT INTO public.kdj_registration_payments
 (id,pendaftar_id,invoice_ref,amount_idr,status,initial_submission_at,deadline_at)
VALUES ('20000000-0000-4000-8000-000000000008','10000000-0000-4000-8000-000000000008','INV-PROOF',1500000,'PENDING_PAYMENT',now()-interval '1 day',now()+interval '1 hour');

`;

async function one(sql, params = []) {
  const result = await db.query(sql, params);
  return result.rows[0] || null;
}

async function expectRpcError(sql, params, expectedMessage) {
  await assert.rejects(
    db.query(sql, params),
    (error) => String(error?.message || '').includes(expectedMessage),
    `Expected RPC error ${expectedMessage}`
  );
}

async function functionMeta(signature) {
  return one(`
    SELECT p.proowner::text AS owner, p.proacl::text AS acl,
           p.proconfig::text AS config, p.prosecdef AS security_definer
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = $1::regprocedure
  `, [signature]);
}

try {
  await db.exec(bootstrap);

  const signatures = [
    'public.kdj_start_registration_payment(uuid)',
    'public.kdj_admin_reopen_registration_payment(uuid,timestamptz,text,uuid)',
    'public.kdj_select_departure_package(uuid,text)'
  ];
  const metadataBefore = {};
  for (const signature of signatures) metadataBefore[signature] = await functionMeta(signature);

  await db.exec(migration);

  for (const signature of signatures) {
    assert.deepEqual(await functionMeta(signature), metadataBefore[signature],
      `Function owner/ACL/search_path/SECURITY DEFINER must be preserved: ${signature}`);
  }

  // New invoice: Rp2,000,000 and 24-hour server-side initial deadline.
  const newInvoice = await one(`
    SELECT public.kdj_start_registration_payment('10000000-0000-4000-8000-000000000001') AS result
  `);
  assert.equal(Number(newInvoice.result.amount_idr), 2000000);
  assert.equal(newInvoice.result.created, true);
  assert.equal(Number((await one(`
    SELECT nominal_tagihan AS amount FROM public.pendaftar
    WHERE id='10000000-0000-4000-8000-000000000001'
  `)).amount), 2000000);

  // Markaz Lughah keeps its NULL-major exception after the amount patch.
  const markazInvoice = await one(`
    SELECT pilihan_jurusan,
           (public.kdj_start_registration_payment('10000000-0000-4000-8000-000000000001')->>'success')::boolean AS success
    FROM public.pendaftar WHERE id='10000000-0000-4000-8000-000000000001'
  `);
  assert.equal(markazInvoice.pilihan_jurusan, null);
  assert.equal(markazInvoice.success, true);
  await db.query(`
    UPDATE public.kdj_registration_payments SET status='PAID'
    WHERE pendaftar_id='10000000-0000-4000-8000-000000000001'
  `);
  await db.query(`
    UPDATE public.pendaftar SET status_pendaftaran='Approved'
    WHERE id='10000000-0000-4000-8000-000000000001'
  `);

  // A pre-existing Rp1,500,000 transaction is immutable and is not repriced.
  const legacyBefore = await one(`
    SELECT amount_idr, status, deadline_at
    FROM public.kdj_registration_payments
    WHERE id='20000000-0000-4000-8000-000000000002'
  `);
  const legacyStart = await one(`
    SELECT (public.kdj_start_registration_payment('10000000-0000-4000-8000-000000000002')->>'amount_idr')::integer AS amount
  `);
  const legacyAfter = await one(`
    SELECT amount_idr, status, deadline_at
    FROM public.kdj_registration_payments
    WHERE id='20000000-0000-4000-8000-000000000002'
  `);
  assert.equal(Number(legacyStart.amount), 1500000);
  assert.deepEqual(legacyAfter, legacyBefore);
  assert.equal(Number((await one(`
    SELECT nominal_tagihan AS amount FROM public.pendaftar
    WHERE id='10000000-0000-4000-8000-000000000002'
  `)).amount), 1500000);

  // Malicious client deadline is ignored. Exactly 24 hours is derived from DB now().
  const reopenClock = await one('SELECT now()::timestamptz AS server_now');
  const maliciousDeadline = '2035-01-01T00:00:00Z';
  const reopened = await one(`
    SELECT public.kdj_admin_reopen_registration_payment(
      '20000000-0000-4000-8000-000000000002',
      $1::timestamptz, 'Permintaan perpanjangan', '90000000-0000-4000-8000-000000000001'
    ) AS result
  `, [maliciousDeadline]);
  assert.equal(reopened.result.status, 'REOPENED');
  const reopenDeadline = new Date(reopened.result.deadline_at).getTime();
  const expectedDeadline = new Date(reopenClock.server_now).getTime() + 24 * 60 * 60 * 1000;
  assert.ok(Math.abs(reopenDeadline - expectedDeadline) < 2000,
    'Reopen deadline must be exactly 24 hours from database server time.');
  assert.notEqual(reopenDeadline, new Date(maliciousDeadline).getTime());
  const reopenedPayment = await one(`
    SELECT amount_idr, status, deadline_at
    FROM public.kdj_registration_payments
    WHERE id='20000000-0000-4000-8000-000000000002'
  `);
  assert.equal(Number(reopenedPayment.amount_idr), 1500000);
  assert.equal(reopenedPayment.status, 'REOPENED');

  // Proof uploaded while still in time remains verifiable after its deadline.
  await one(`
    SELECT public.kdj_record_registration_payment_proof(
      '10000000-0000-4000-8000-000000000008', '081000000008/bukti_bayar-proof.pdf'
    ) AS result
  `);
  await db.query(`
    UPDATE public.kdj_registration_payments
    SET deadline_at = now() - interval '1 minute'
    WHERE id='20000000-0000-4000-8000-000000000008'
  `);
  const proofReview = await one(`
    SELECT public.kdj_admin_review_registration_payment(
      '20000000-0000-4000-8000-000000000008',
      (SELECT current_proof_id FROM public.kdj_registration_payments
       WHERE id='20000000-0000-4000-8000-000000000008')
    ) AS result
  `);
  assert.equal(proofReview.result.status, 'PAID');
  assert.equal((await one(`
    SELECT status FROM public.kdj_registration_payments
    WHERE id='20000000-0000-4000-8000-000000000008'
  `)).status, 'PAID');

  // DB package gate rejects a non-PAID registration fee.
  await expectRpcError(
    `SELECT public.kdj_select_departure_package(
      '10000000-0000-4000-8000-000000000003','SIAP_KULIAH'
    )`,
    [],
    'REGISTRATION_PAYMENT_NOT_PAID'
  );

  // DB package gate rejects one required document that is still pending.
  await expectRpcError(
    `SELECT public.kdj_select_departure_package(
      '10000000-0000-4000-8000-000000000004','SIAP_KULIAH'
    )`,
    [],
    'REQUIRED_DOCUMENTS_NOT_APPROVED'
  );

  // PASSPORT/PASPOR normalization is honored; SUDAH_ADA requires approved passport.
  await expectRpcError(
    `SELECT public.kdj_select_departure_package(
      '10000000-0000-4000-8000-000000000005','SIAP_KULIAH'
    )`,
    [],
    'REQUIRED_DOCUMENTS_NOT_APPROVED'
  );

  // The legacy Umum block is preserved and takes priority over package gates.
  await expectRpcError(
    `SELECT public.kdj_select_departure_package(
      '10000000-0000-4000-8000-000000000007','SIAP_KULIAH'
    )`,
    [],
    'BLOCKED_UMUM_CONSULTATION'
  );

  // PAID + four approved mandatory documents + BELUM_ADA passport passes.
  const selected = await one(`
    SELECT public.kdj_select_departure_package(
      '10000000-0000-4000-8000-000000000006','SIAP_KULIAH'
    ) AS result
  `);
  assert.equal(selected.result.success, true);
  assert.equal(selected.result.order.pendaftar_id, '10000000-0000-4000-8000-000000000006');

  // D-02a Markaz NULL-major case also remains eligible once payment/docs are approved.
  const selectedMarkaz = await one(`
    SELECT public.kdj_select_departure_package(
      '10000000-0000-4000-8000-000000000001','SIAP_KULIAH'
    ) AS result
  `);
  assert.equal(selectedMarkaz.result.success, true);

  console.log('[PASS] D-03a1 migration: new registration payment Rp2,000,000; legacy Rp1,500,000 stays immutable.');
  console.log('[PASS] Reopen deadline ignores client time and is derived as database now() + 24 hours; amount is unchanged.');
  console.log('[PASS] Timely proof remains verifiable after deadline; no proof_before_expiry behavior regression.');
  console.log('[PASS] Package gate fail-closed for unpaid fee, missing/unapproved required documents, and conditional passport.');
  console.log('[PASS] Umum guard and Markaz Lughah NULL-major exception are preserved.');
  console.log('[PASS] RPC owner, ACL, SECURITY DEFINER, and search_path are unchanged.');
} finally {
  await db.close();
}
