-- D-03a1: registration fee amount, strict server-side reopen window,
-- and fail-closed package eligibility. Additive only; no ledger/table duplication.
BEGIN;

-- 1) Change the amount for newly-created registration payments only.
-- Keep the latest D-02a Markaz Lughah exception and preserve all existing rows.
DO $patch_registration_payment_amount$
DECLARE
  v_oid oid := 'public.kdj_start_registration_payment(uuid)'::regprocedure;
  v_definition text;
  v_invoice_needle text := $needle$p_pendaftar_id, v_invoice_ref, 1500000, 'MANUAL_TRANSFER', 'PENDING_PAYMENT',$needle$;
  v_invoice_replacement text := $replacement$p_pendaftar_id, v_invoice_ref, 2000000, 'MANUAL_TRANSFER', 'PENDING_PAYMENT',$replacement$;
  v_nominal_needle text := $needle$SET nominal_tagihan = 1500000,$needle$;
  v_nominal_replacement text := $replacement$SET nominal_tagihan = v_payment.amount_idr,$replacement$;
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
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid = v_oid;

  v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

  IF v_definition IS NULL THEN
    RAISE EXCEPTION 'D-03a1: kdj_start_registration_payment(uuid) not found';
  END IF;
  IF v_before_security IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
    WHERE cfg = 'search_path=""'
  ) THEN
    RAISE EXCEPTION 'D-03a1: unexpected SECURITY DEFINER/search_path on registration payment RPC';
  END IF;
  IF pg_catalog.strpos(v_definition, 'Markaz Lughah (WISE University)') = 0 THEN
    RAISE EXCEPTION 'D-03a1: latest Markaz Lughah major exception is missing';
  END IF;

  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_invoice_needle, '')))
       / pg_catalog.length(v_invoice_needle) <> 1
     OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_nominal_needle, '')))
       / pg_catalog.length(v_nominal_needle) <> 1 THEN
    RAISE EXCEPTION 'D-03a1: registration payment amount source does not match the expected latest definition';
  END IF;

  v_definition := pg_catalog.replace(v_definition, v_invoice_needle, v_invoice_replacement);
  v_definition := pg_catalog.replace(v_definition, v_nominal_needle, v_nominal_replacement);
  EXECUTE v_definition;

  SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
  INTO v_after_owner, v_after_acl, v_after_config, v_after_security
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid = v_oid;

  IF v_after_owner IS DISTINCT FROM v_before_owner
     OR v_after_acl IS DISTINCT FROM v_before_acl
     OR v_after_config IS DISTINCT FROM v_before_config
     OR v_after_security IS DISTINCT FROM v_before_security THEN
    RAISE EXCEPTION 'D-03a1: registration payment RPC owner, ACL, SECURITY DEFINER, or search_path changed';
  END IF;
END;
$patch_registration_payment_amount$;

-- 2) Reopen always calculates a fresh 24-hour deadline inside PostgreSQL.
-- p_new_deadline remains in the signature for RPC compatibility, but is ignored.
-- amount_idr is deliberately untouched; the existing PAYMENT_REOPENED trigger
-- supersedes the previous invoice and snapshots this same amount in its replacement.
DO $patch_registration_payment_reopen$
DECLARE
  v_oid oid := 'public.kdj_admin_reopen_registration_payment(uuid,timestamp with time zone,text,uuid)'::regprocedure;
  v_definition text;
  v_validation_needle text := $needle$IF p_payment_id IS NULL OR p_new_deadline IS NULL
       OR p_new_deadline <= pg_catalog.now()
       OR p_reason IS NULL OR length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000
       OR p_actor_admin_id IS NULL THEN$needle$;
  v_validation_replacement text := $replacement$IF p_payment_id IS NULL
       OR p_reason IS NULL OR length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000
       OR p_actor_admin_id IS NULL THEN$replacement$;
  v_declare_needle text := $needle$v_previous_status text;
BEGIN$needle$;
  v_declare_replacement text := $replacement$v_previous_status text;
    v_new_deadline timestamptz;
BEGIN
    v_new_deadline := pg_catalog.now() + interval '24 hours';$replacement$;
  v_deadline_needle text := $needle$deadline_at = p_new_deadline,$needle$;
  v_deadline_replacement text := $replacement$deadline_at = v_new_deadline,$replacement$;
  v_evidence_needle text := $needle$pg_catalog.jsonb_build_object('new_deadline_at', p_new_deadline)$needle$;
  v_evidence_replacement text := $replacement$pg_catalog.jsonb_build_object('new_deadline_at', v_new_deadline)$replacement$;
  v_return_needle text := $needle$'status', 'REOPENED', 'deadline_at', p_new_deadline$needle$;
  v_return_replacement text := $replacement$'status', 'REOPENED', 'deadline_at', v_new_deadline$replacement$;
  v_finance_gate constant text := 'AND role IN (''Super Admin'', ''Admin Keuangan'')';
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
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid = v_oid;

  v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

  IF v_definition IS NULL THEN
    RAISE EXCEPTION 'D-03a1: kdj_admin_reopen_registration_payment RPC not found';
  END IF;
  IF v_before_security IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
    WHERE cfg = 'search_path=""'
  ) THEN
    RAISE EXCEPTION 'D-03a1: unexpected SECURITY DEFINER/search_path on reopen RPC';
  END IF;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_finance_gate, '')))
       / pg_catalog.length(v_finance_gate) <> 1 THEN
    RAISE EXCEPTION 'D-03a1: latest Super Admin/Admin Keuangan role gate missing or ambiguous';
  END IF;

  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_validation_needle, '')))
       / pg_catalog.length(v_validation_needle) <> 1
     OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_declare_needle, '')))
       / pg_catalog.length(v_declare_needle) <> 1
     OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_deadline_needle, '')))
       / pg_catalog.length(v_deadline_needle) <> 1
     OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_evidence_needle, '')))
       / pg_catalog.length(v_evidence_needle) <> 1
     OR (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_return_needle, '')))
       / pg_catalog.length(v_return_needle) <> 1 THEN
    RAISE EXCEPTION 'D-03a1: reopen RPC source does not match expected latest definition';
  END IF;

  v_definition := pg_catalog.replace(v_definition, v_validation_needle, v_validation_replacement);
  v_definition := pg_catalog.replace(v_definition, v_declare_needle, v_declare_replacement);
  v_definition := pg_catalog.replace(v_definition, v_deadline_needle, v_deadline_replacement);
  v_definition := pg_catalog.replace(v_definition, v_evidence_needle, v_evidence_replacement);
  v_definition := pg_catalog.replace(v_definition, v_return_needle, v_return_replacement);
  EXECUTE v_definition;

  SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
  INTO v_after_owner, v_after_acl, v_after_config, v_after_security
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid = v_oid;

  IF v_after_owner IS DISTINCT FROM v_before_owner
     OR v_after_acl IS DISTINCT FROM v_before_acl
     OR v_after_config IS DISTINCT FROM v_before_config
     OR v_after_security IS DISTINCT FROM v_before_security THEN
    RAISE EXCEPTION 'D-03a1: reopen RPC owner, ACL, SECURITY DEFINER, or search_path changed';
  END IF;
END;
$patch_registration_payment_reopen$;

-- 3) DB is the final authority for departure-package eligibility.
-- Preserve D-02a's Umum block and status gate; use the existing payment and
-- document ledgers. The passport document is conditional on SUDAH_ADA.
DO $patch_departure_package_gate$
DECLARE
  v_oid oid := 'public.kdj_select_departure_package(uuid,text)'::regprocedure;
  v_definition text;
  v_needle text := $needle$IF v_pendaftar.status_pendaftaran <> 'Approved' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'APPLICATION_NOT_APPROVED';
    END IF;$needle$;
  v_replacement text := $replacement$IF v_pendaftar.status_pendaftaran <> 'Approved' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'APPLICATION_NOT_APPROVED';
    END IF;

    IF v_pendaftar.passport_status IS NULL
       OR v_pendaftar.passport_status NOT IN ('SUDAH_ADA', 'BELUM_ADA') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PASSPORT_STATUS_UNRESOLVED';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.kdj_registration_payments AS payment
        WHERE payment.pendaftar_id = p_pendaftar_id
          AND payment.status = 'PAID'
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REGISTRATION_PAYMENT_NOT_PAID';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM (VALUES ('pasfoto'), ('ijazah'), ('transkrip'), ('akta_kelahiran')) AS required_doc(document_type)
        WHERE NOT EXISTS (
            SELECT 1
            FROM public.dokumen_pendaftar AS document
            WHERE document.pendaftar_id = p_pendaftar_id
              AND pg_catalog.lower(pg_catalog.btrim(document.jenis_dokumen)) = required_doc.document_type
              AND document.status_dokumen = 'approved'
        )
    ) OR EXISTS (
        SELECT 1
        FROM public.dokumen_pendaftar AS document
        WHERE document.pendaftar_id = p_pendaftar_id
          AND pg_catalog.lower(pg_catalog.btrim(document.jenis_dokumen))
              IN ('pasfoto', 'ijazah', 'transkrip', 'akta_kelahiran')
          AND document.status_dokumen IS DISTINCT FROM 'approved'
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REQUIRED_DOCUMENTS_NOT_APPROVED';
    END IF;

    IF v_pendaftar.passport_status = 'SUDAH_ADA' AND (
        NOT EXISTS (
            SELECT 1
            FROM public.dokumen_pendaftar AS document
            WHERE document.pendaftar_id = p_pendaftar_id
              AND pg_catalog.lower(pg_catalog.btrim(document.jenis_dokumen)) IN ('paspor', 'passport')
              AND document.status_dokumen = 'approved'
        )
        OR EXISTS (
            SELECT 1
            FROM public.dokumen_pendaftar AS document
            WHERE document.pendaftar_id = p_pendaftar_id
              AND pg_catalog.lower(pg_catalog.btrim(document.jenis_dokumen)) IN ('paspor', 'passport')
              AND document.status_dokumen IS DISTINCT FROM 'approved'
        )
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'REQUIRED_DOCUMENTS_NOT_APPROVED';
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
  SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
  INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid = v_oid;

  v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

  IF v_definition IS NULL THEN
    RAISE EXCEPTION 'D-03a1: kdj_select_departure_package(uuid,text) not found';
  END IF;
  IF v_before_security IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
    WHERE cfg = 'search_path=""'
  ) THEN
    RAISE EXCEPTION 'D-03a1: unexpected SECURITY DEFINER/search_path on package RPC';
  END IF;
  IF pg_catalog.strpos(v_definition, 'BLOCKED_UMUM_CONSULTATION') = 0 THEN
    RAISE EXCEPTION 'D-03a1: latest BLOCKED_UMUM_CONSULTATION guard missing';
  END IF;

  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
       / pg_catalog.length(v_needle) <> 1 THEN
    RAISE EXCEPTION 'D-03a1: package RPC source does not match expected D-02a approved-status guard';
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
    RAISE EXCEPTION 'D-03a1: package RPC owner, ACL, SECURITY DEFINER, or search_path changed';
  END IF;
END;
$patch_departure_package_gate$;

COMMIT;
