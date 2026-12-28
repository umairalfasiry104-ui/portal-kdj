-- D-02a: additive applicant registration form v2.
-- Existing applicant/document tables and historical values are preserved.
BEGIN;

ALTER TABLE public.pendaftar
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS passport_status text,
  ADD COLUMN IF NOT EXISTS is_minor boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS parent_consent_granted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS parent_consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS parent_consent_version text,
  ADD COLUMN IF NOT EXISTS ijazah_original_confirmed boolean NOT NULL DEFAULT false;

UPDATE public.pendaftar AS applicant
SET passport_status = CASE
  WHEN NULLIF(pg_catalog.btrim(applicant.no_paspor), '') IS NOT NULL
    OR EXISTS (
      SELECT 1
      FROM public.dokumen_pendaftar AS passport_doc
      WHERE passport_doc.pendaftar_id = applicant.id
        AND pg_catalog.lower(pg_catalog.btrim(passport_doc.jenis_dokumen)) IN ('paspor', 'passport')
    )
    THEN 'SUDAH_ADA'
  ELSE 'BELUM_ADA'
END
WHERE applicant.passport_status IS NULL;

UPDATE public.pendaftar
SET is_minor = CASE
  WHEN tanggal_lahir IS NULL THEN false
  ELSE (tanggal_lahir + interval '18 years')::date > (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date
END;

ALTER TABLE public.pendaftar
  ALTER COLUMN passport_status SET DEFAULT 'BELUM_ADA',
  ALTER COLUMN passport_status SET NOT NULL;

ALTER TABLE public.pendaftar
  ADD CONSTRAINT pendaftar_passport_status_check
    CHECK (passport_status IN ('SUDAH_ADA', 'BELUM_ADA')),
  ADD CONSTRAINT pendaftar_email_normalized_check
    CHECK (
      email IS NULL OR (
        email = pg_catalog.lower(pg_catalog.btrim(email))
        AND pg_catalog.length(email) BETWEEN 3 AND 254
        AND email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
      )
    ),
  ADD CONSTRAINT pendaftar_parent_consent_consistency_check
    CHECK (
      (parent_consent_granted IS FALSE AND parent_consent_at IS NULL)
      OR (parent_consent_granted IS TRUE AND parent_consent_at IS NOT NULL)
    );

CREATE UNIQUE INDEX IF NOT EXISTS pendaftar_email_lower_unique_idx
  ON public.pendaftar (pg_catalog.lower(pg_catalog.btrim(email)))
  WHERE email IS NOT NULL AND pg_catalog.btrim(email) <> '';

-- Remove the old local-only CHECK before converting legacy values;
-- re-add a stricter E.164 CHECK after the conversion completes.
ALTER TABLE public.pendaftar
  DROP CONSTRAINT IF EXISTS pendaftar_parent_guardian_wa_local_check;

UPDATE public.pendaftar
SET no_wa_orang_tua_wali = '+62' || pg_catalog.substr(no_wa_orang_tua_wali, 2)
WHERE no_wa_orang_tua_wali ~ '^08[0-9]{8,13}$';

ALTER TABLE public.pendaftar
  ADD CONSTRAINT pendaftar_parent_guardian_wa_e164_check
    CHECK (
      no_wa_orang_tua_wali IS NULL
      OR no_wa_orang_tua_wali ~ '^\+[1-9][0-9]{7,14}$'
    );

ALTER TABLE public.dokumen_pendaftar
  ADD COLUMN IF NOT EXISTS uploaded_by_admin_id uuid
    REFERENCES public.admins(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.pendaftar.email IS
  'Applicant contact email; normalized to lower-case and unique when non-empty.';
COMMENT ON COLUMN public.pendaftar.passport_status IS
  'Applicant passport availability: SUDAH_ADA or BELUM_ADA. Existing passport documents are retained when status changes.';
COMMENT ON COLUMN public.pendaftar.is_minor IS
  'Server-calculated minor flag using Asia/Jakarta calendar date.';
COMMENT ON COLUMN public.pendaftar.parent_consent_granted IS
  'Explicit applicant confirmation that parent/guardian consent has been obtained.';
COMMENT ON COLUMN public.pendaftar.parent_consent_at IS
  'Server timestamp for parent/guardian consent confirmation.';
COMMENT ON COLUMN public.pendaftar.parent_consent_version IS
  'Version of the parent/guardian consent text shown to the applicant.';
COMMENT ON COLUMN public.pendaftar.ijazah_original_confirmed IS
  'Applicant attestation that the uploaded Ijazah is a scan of the original diploma; temporary SKL is not accepted.';
COMMENT ON COLUMN public.dokumen_pendaftar.uploaded_by_admin_id IS
  'Admin uploader for documents uploaded on behalf of an applicant; NULL for applicant uploads.';

-- Patch the latest existing package-selection RPC using its live definition.
-- CREATE OR REPLACE preserves owner and ACL; the assertions below verify
-- SECURITY DEFINER, search_path, owner, and ACL are unchanged.
DO $patch_departure_package$
DECLARE
  v_oid oid := 'public.kdj_select_departure_package(uuid,text)'::regprocedure;
  v_definition text;
  v_needle text := $needle$IF v_pendaftar.status_pendaftaran <> 'Approved' THEN$needle$;
  v_replacement text := $replacement$IF COALESCE(pg_catalog.lower(pg_catalog.btrim(v_pendaftar.pilihan_jurusan)), '') = 'umum' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'BLOCKED_UMUM_CONSULTATION';
    END IF;

    IF v_pendaftar.status_pendaftaran <> 'Approved' THEN$replacement$;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_config text[];
  v_before_security boolean;
  v_after_owner oid;
  v_after_acl aclitem[];
  v_after_config text[];
  v_after_security boolean;
BEGIN
  SELECT pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
  INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
  FROM pg_catalog.pg_proc p
  WHERE p.oid = v_oid;

  IF v_definition IS NULL THEN
    RAISE EXCEPTION 'D-02a: kdj_select_departure_package(uuid,text) not found';
  END IF;
  IF v_before_security IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
    WHERE cfg = 'search_path=""'
  ) THEN
    RAISE EXCEPTION 'D-02a: unexpected SECURITY DEFINER/search_path on kdj_select_departure_package';
  END IF;

  IF position('BLOCKED_UMUM_CONSULTATION' IN v_definition) > 0 THEN
    IF position(v_replacement IN v_definition) = 0 THEN
      RAISE EXCEPTION 'D-02a: conflicting Umum guard already exists';
    END IF;
  ELSE
    IF (length(v_definition) - length(replace(v_definition, v_needle, ''))) / length(v_needle) <> 1 THEN
      RAISE EXCEPTION 'D-02a: expected exactly one package RPC insertion point';
    END IF;
    EXECUTE replace(v_definition, v_needle, v_replacement);
  END IF;

  SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
  INTO v_after_owner, v_after_acl, v_after_config, v_after_security
  FROM pg_catalog.pg_proc p
  WHERE p.oid = v_oid;

  IF v_after_owner IS DISTINCT FROM v_before_owner
     OR v_after_acl IS DISTINCT FROM v_before_acl
     OR v_after_config IS DISTINCT FROM v_before_config
     OR v_after_security IS DISTINCT FROM v_before_security THEN
    RAISE EXCEPTION 'D-02a: package RPC owner, ACL, SECURITY DEFINER, or search_path changed';
  END IF;
END;
$patch_departure_package$;

-- The invoice RPC originally requires a non-empty major. Markaz Lughah is
-- intentionally major-less, so permit NULL/blank only for that exact campus.
-- Apply a single guarded source replacement while preserving function security.
DO $patch_registration_invoice$
DECLARE
  v_oid oid := 'public.kdj_start_registration_payment(uuid)'::regprocedure;
  v_definition text;
  v_needle text := $needle$OR NULLIF(pg_catalog.btrim(v_pendaftar.pilihan_jurusan), '') IS NULL THEN$needle$;
  v_replacement text := $replacement$OR (
       NULLIF(pg_catalog.btrim(v_pendaftar.pilihan_jurusan), '') IS NULL
       AND v_pendaftar.pilihan_kampus <> 'Markaz Lughah (WISE University)'
       ) THEN$replacement$;
  v_before_owner oid;
  v_before_acl aclitem[];
  v_before_config text[];
  v_before_security boolean;
  v_after_owner oid;
  v_after_acl aclitem[];
  v_after_config text[];
  v_after_security boolean;
BEGIN
  SELECT pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
  INTO v_definition, v_before_owner, v_before_acl, v_before_config, v_before_security
  FROM pg_catalog.pg_proc p
  WHERE p.oid = v_oid;

  IF v_definition IS NULL THEN
    RAISE EXCEPTION 'D-02a: kdj_start_registration_payment(uuid) not found';
  END IF;
  IF v_before_security IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
    WHERE cfg = 'search_path=""'
  ) THEN
    RAISE EXCEPTION 'D-02a: unexpected SECURITY DEFINER/search_path on kdj_start_registration_payment';
  END IF;

  IF position('v_pendaftar.pilihan_kampus <> ''Markaz Lughah (WISE University)''' IN v_definition) > 0 THEN
    IF position(v_replacement IN v_definition) = 0 THEN
      RAISE EXCEPTION 'D-02a: conflicting Markaz invoice guard already exists';
    END IF;
  ELSE
    IF (length(v_definition) - length(replace(v_definition, v_needle, ''))) / length(v_needle) <> 1 THEN
      RAISE EXCEPTION 'D-02a: expected exactly one invoice RPC major insertion point';
    END IF;
    EXECUTE replace(v_definition, v_needle, v_replacement);
  END IF;

  SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
  INTO v_after_owner, v_after_acl, v_after_config, v_after_security
  FROM pg_catalog.pg_proc p
  WHERE p.oid = v_oid;

  IF v_after_owner IS DISTINCT FROM v_before_owner
     OR v_after_acl IS DISTINCT FROM v_before_acl
     OR v_after_config IS DISTINCT FROM v_before_config
     OR v_after_security IS DISTINCT FROM v_before_security THEN
    RAISE EXCEPTION 'D-02a: invoice RPC owner, ACL, SECURITY DEFINER, or search_path changed';
  END IF;
END;
$patch_registration_invoice$;

COMMIT;
