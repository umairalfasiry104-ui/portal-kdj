-- D-03b2: data-driven departure package master and applicant eligibility.
-- Additive only: order and financial-document snapshots remain untouched.
BEGIN;

ALTER TABLE public.kdj_departure_packages
    ADD COLUMN IF NOT EXISTS is_platinum boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 100,
    ADD COLUMN IF NOT EXISTS updated_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT pg_catalog.now();

ALTER TABLE public.kdj_departure_packages
    ADD CONSTRAINT kdj_departure_packages_sort_order_check
    CHECK (sort_order >= 0);

CREATE UNIQUE INDEX IF NOT EXISTS kdj_departure_packages_name_normalized_uidx
    ON public.kdj_departure_packages (pg_catalog.lower(pg_catalog.btrim(name)));

UPDATE public.kdj_departure_packages
SET sort_order = CASE id
    WHEN 'SIAP_KULIAH' THEN 10
    WHEN 'SIAP_KULIAH_PLUS' THEN 20
    WHEN 'PLATINUM_SYARIAH' THEN 30
    WHEN 'PLATINUM_EKONOMI' THEN 40
    ELSE sort_order
END;

INSERT INTO public.kdj_departure_packages (
    id, name, base_price_idr, description, includes_ticket_visa,
    is_active, is_platinum, sort_order
)
VALUES (
    'PLATINUM_DIROSAT_ISLAMIYAH',
    'Platinum Dirosat Islamiyah',
    54500000,
    'Seluruh fasilitas Paket Siap Kuliah+ ditambah Kursus Bahasa Arab 3 bulan, sewa apartemen 1 bulan pertama, uang pangkal universitas, UKT semester 1, Medical Check-Up, koper 28 inci, dan asuransi kesehatan.',
    true,
    true,
    true,
    50
)
ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    base_price_idr = EXCLUDED.base_price_idr,
    description = EXCLUDED.description,
    includes_ticket_visa = EXCLUDED.includes_ticket_visa,
    is_active = EXCLUDED.is_active,
    is_platinum = EXCLUDED.is_platinum,
    sort_order = EXCLUDED.sort_order,
    updated_at = pg_catalog.now();

CREATE TABLE public.kdj_departure_package_eligibility (
    package_id text NOT NULL
        REFERENCES public.kdj_departure_packages(id) ON DELETE RESTRICT,
    campus text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(campus)) > 0),
    major text,
    all_majors boolean NOT NULL DEFAULT false,
    updated_by_admin_id uuid REFERENCES public.admins(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT kdj_departure_package_eligibility_mode_check
        CHECK (all_majors IS FALSE OR major IS NULL)
);

CREATE UNIQUE INDEX kdj_departure_package_eligibility_exact_uidx
    ON public.kdj_departure_package_eligibility(package_id, campus, major)
    WHERE major IS NOT NULL AND all_majors IS FALSE;
CREATE UNIQUE INDEX kdj_departure_package_eligibility_null_uidx
    ON public.kdj_departure_package_eligibility(package_id, campus)
    WHERE major IS NULL;

CREATE INDEX kdj_departure_package_eligibility_campus_major_idx
    ON public.kdj_departure_package_eligibility(campus, major, package_id);

ALTER TABLE public.kdj_departure_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kdj_departure_package_eligibility ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_departure_package_eligibility FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.kdj_departure_package_eligibility TO service_role;

REVOKE ALL ON TABLE public.kdj_departure_packages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.kdj_departure_packages TO service_role;
REVOKE DELETE ON TABLE public.kdj_departure_packages FROM service_role;

COMMENT ON TABLE public.kdj_departure_package_eligibility IS
    'Exact campus/major eligibility. all_majors=true with major NULL is a campus wildcard; all_majors=false with major NULL is an explicit no-major choice (Markaz Lughah).';
COMMENT ON COLUMN public.kdj_departure_packages.sort_order IS
    'Stable display order for the Admin and applicant package lists.';
COMMENT ON COLUMN public.kdj_departure_packages.updated_by_admin_id IS
    'Last Super Admin who changed this package master row.';

-- The basic packages apply to every selectable major at the three offline campuses.
-- Umum is still blocked by the eligibility helper and by the existing selection RPC guard.
INSERT INTO public.kdj_departure_package_eligibility(package_id, campus, major, all_majors)
SELECT package_id, campus, NULL, true
FROM (VALUES
    ('SIAP_KULIAH'::text), ('SIAP_KULIAH_PLUS'::text)
) AS packages(package_id)
CROSS JOIN (VALUES
    ('University of Jordan'::text),
    ('Yarmouk University'::text),
    ('WISE University'::text)
) AS campuses(campus)
ON CONFLICT DO NOTHING;

-- Platinum Syariah / Sastra Arab includes current selectable majors and exact legacy values.
INSERT INTO public.kdj_departure_package_eligibility(package_id, campus, major, all_majors)
SELECT 'PLATINUM_SYARIAH', campus, major, false
FROM (VALUES
    ('University of Jordan'::text),
    ('Yarmouk University'::text),
    ('WISE University'::text)
) AS campuses(campus)
CROSS JOIN (VALUES
    ('Fiqh wa Ushul'::text),
    ('Ushuluddin'::text),
    ('Sastra Arab'::text),
    ('Syariah'::text),
    ('Aqidah'::text),
    ('Fiqh wa Ushuluhu'::text),
    ('Bahasa & Sastra Arab'::text),
    ('Syariah / Ushuluddin'::text)
) AS majors(major)
ON CONFLICT DO NOTHING;

-- The two specialist Platinum packages only match their exact major.
INSERT INTO public.kdj_departure_package_eligibility(package_id, campus, major, all_majors)
SELECT package_id, campus, major, false
FROM (VALUES
    ('PLATINUM_EKONOMI'::text, 'Ekonomi Syariah'::text),
    ('PLATINUM_DIROSAT_ISLAMIYAH'::text, 'Dirosat Islamiyah'::text)
) AS packages(package_id, major)
CROSS JOIN (VALUES
    ('University of Jordan'::text),
    ('Yarmouk University'::text),
    ('WISE University'::text)
) AS campuses(campus)
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.kdj_is_departure_package_eligible(
    p_package_id text,
    p_campus text,
    p_major text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
    SELECT CASE
        WHEN p_package_id IS NULL
          OR NULLIF(pg_catalog.btrim(p_campus), '') IS NULL
          OR (
                NULLIF(pg_catalog.btrim(COALESCE(p_major, '')), '') IS NULL
                AND pg_catalog.btrim(p_campus) <> 'Markaz Lughah (WISE University)'
             )
          OR pg_catalog.lower(pg_catalog.btrim(COALESCE(p_major, ''))) = 'umum'
            THEN false
        ELSE EXISTS (
            SELECT 1
            FROM public.kdj_departure_packages AS package
            JOIN public.kdj_departure_package_eligibility AS eligibility
              ON eligibility.package_id = package.id
            WHERE package.id = p_package_id
              AND package.is_active IS TRUE
              AND eligibility.campus = pg_catalog.btrim(p_campus)
              AND (
                    eligibility.all_majors IS TRUE
                    OR (
                        eligibility.all_majors IS FALSE
                        AND eligibility.major IS NOT DISTINCT FROM
                            NULLIF(pg_catalog.btrim(COALESCE(p_major, '')), '')
                    )
              )
        )
    END
$function$;

REVOKE ALL ON FUNCTION public.kdj_is_departure_package_eligible(text, text, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_is_departure_package_eligible(text, text, text)
    TO service_role;

-- A package row is never physically deleted; inactive packages remain addressable
-- by historical departure orders and their financial-document snapshots.
CREATE OR REPLACE FUNCTION public.kdj_prevent_departure_package_hard_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_HARD_DELETE_FORBIDDEN';
END;
$function$;

CREATE TRIGGER trg_kdj_prevent_departure_package_hard_delete
BEFORE DELETE ON public.kdj_departure_packages
FOR EACH ROW EXECUTE FUNCTION public.kdj_prevent_departure_package_hard_delete();

-- Super Admin only: create/update package master and replace its eligibility atomically.
-- There is intentionally no delete action. Existing orders and documents are not rewritten.
CREATE OR REPLACE FUNCTION public.kdj_admin_upsert_departure_package(
    p_package_id text,
    p_name text,
    p_base_price_idr integer,
    p_description text,
    p_includes_ticket_visa boolean,
    p_is_platinum boolean,
    p_is_active boolean,
    p_sort_order integer,
    p_eligibility jsonb,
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
    v_rule jsonb;
    v_campus text;
    v_major text;
    v_all_majors boolean;
    v_rule_count integer := 0;
    v_eligibility jsonb;
BEGIN
    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND role = 'Super Admin'
      AND is_active IS TRUE
      AND disabled_at IS NULL
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PACKAGE_MASTER_SUPER_ADMIN_REQUIRED';
    END IF;

    IF p_package_id IS NULL
       OR p_package_id !~ '^[A-Z0-9][A-Z0-9_]{1,63}$'
       OR p_name IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_name)) NOT BETWEEN 3 AND 160
       OR p_base_price_idr IS NULL OR p_base_price_idr <= 0
       OR p_description IS NULL OR pg_catalog.length(pg_catalog.btrim(p_description)) > 2000
       OR p_includes_ticket_visa IS NULL
       OR p_is_platinum IS NULL
       OR p_is_active IS NULL
       OR p_sort_order IS NULL OR p_sort_order < 0
       OR p_eligibility IS NULL OR pg_catalog.jsonb_typeof(p_eligibility) <> 'array'
       OR pg_catalog.jsonb_array_length(p_eligibility) < 1
       OR pg_catalog.jsonb_array_length(p_eligibility) > 100 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_DEPARTURE_PACKAGE_MASTER_INPUT';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.kdj_departure_packages AS existing
        WHERE existing.id <> p_package_id
          AND pg_catalog.lower(pg_catalog.btrim(existing.name)) =
              pg_catalog.lower(pg_catalog.btrim(p_name))
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'PACKAGE_NAME_ALREADY_EXISTS';
    END IF;

    INSERT INTO public.kdj_departure_packages(
        id, name, base_price_idr, description, includes_ticket_visa,
        is_active, is_platinum, sort_order, updated_by_admin_id, updated_at
    )
    VALUES (
        p_package_id, pg_catalog.btrim(p_name), p_base_price_idr,
        pg_catalog.btrim(p_description), p_includes_ticket_visa,
        p_is_active, p_is_platinum, p_sort_order, v_admin.id, pg_catalog.now()
    )
    ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        base_price_idr = EXCLUDED.base_price_idr,
        description = EXCLUDED.description,
        includes_ticket_visa = EXCLUDED.includes_ticket_visa,
        is_active = EXCLUDED.is_active,
        is_platinum = EXCLUDED.is_platinum,
        sort_order = EXCLUDED.sort_order,
        updated_by_admin_id = EXCLUDED.updated_by_admin_id,
        updated_at = EXCLUDED.updated_at
    RETURNING * INTO v_package;

    DELETE FROM public.kdj_departure_package_eligibility
    WHERE package_id = v_package.id;

    FOR v_rule IN
        SELECT value FROM pg_catalog.jsonb_array_elements(p_eligibility)
    LOOP
        v_campus := NULLIF(pg_catalog.btrim(v_rule->>'campus'), '');
        v_major := NULLIF(pg_catalog.btrim(v_rule->>'major'), '');
        v_all_majors := COALESCE((v_rule->>'all_majors')::boolean, false);

        IF v_campus IS NULL OR v_campus NOT IN (
            'University of Jordan',
            'Yarmouk University',
            'WISE University',
            'WISE Online',
            'Markaz Lughah (WISE University)',
            'Mutah University',
            'WISE'
        ) THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PACKAGE_ELIGIBILITY_CAMPUS';
        END IF;

        IF pg_catalog.lower(COALESCE(v_major, '')) = 'umum' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'BLOCKED_UMUM_CONSULTATION';
        END IF;

        IF v_all_majors IS TRUE AND (
            v_major IS NOT NULL
            OR v_campus NOT IN ('University of Jordan', 'Yarmouk University', 'WISE University')
        ) THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PACKAGE_ELIGIBILITY_WILDCARD';
        END IF;

        IF v_campus = 'Markaz Lughah (WISE University)' THEN
            IF v_major IS NOT NULL OR v_all_majors IS TRUE THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'MARKAZ_LUGHAH_REQUIRES_NULL_MAJOR';
            END IF;
        ELSIF v_campus = 'WISE Online' THEN
            IF v_all_majors IS TRUE OR v_major IS NULL OR v_major NOT IN (
                'Fiqh Syafi''i', 'Fiqh Hanafi', 'Fiqh Maliki'
            ) THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_WISE_ONLINE_MAJOR';
            END IF;
        ELSE
            IF v_major IS NULL AND v_all_majors IS FALSE THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_ELIGIBILITY_MAJOR_REQUIRED';
            END IF;
            IF v_all_majors IS FALSE AND v_major NOT IN (
                'Fiqh wa Ushul', 'Ushuluddin', 'Ekonomi Syariah',
                'Dirosat Islamiyah', 'Sastra Arab',
                'Syariah', 'Aqidah', 'Fiqh wa Ushuluhu',
                'Bahasa & Sastra Arab', 'Syariah / Ushuluddin'
            ) THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PACKAGE_ELIGIBILITY_MAJOR';
            END IF;
        END IF;

        INSERT INTO public.kdj_departure_package_eligibility(
            package_id, campus, major, all_majors, updated_by_admin_id, updated_at
        )
        VALUES (
            v_package.id, v_campus, v_major, v_all_majors, v_admin.id, pg_catalog.now()
        );
        v_rule_count := v_rule_count + 1;
    END LOOP;

    IF v_rule_count = 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_ELIGIBILITY_REQUIRED';
    END IF;

    SELECT COALESCE(
        pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
                'campus', campus,
                'major', major,
                'all_majors', all_majors
            )
            ORDER BY campus, all_majors DESC, major NULLS FIRST
        ),
        '[]'::jsonb
    )
    INTO v_eligibility
    FROM public.kdj_departure_package_eligibility
    WHERE package_id = v_package.id;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'package', pg_catalog.to_jsonb(v_package),
        'eligibility', v_eligibility
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_upsert_departure_package(
    text, text, integer, text, boolean, boolean, boolean, integer, jsonb, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_upsert_departure_package(
    text, text, integer, text, boolean, boolean, boolean, integer, jsonb, uuid
) TO service_role;

-- Guarded patch of the latest D-03b1 package-selection function. Do not replace
-- its business logic, package price snapshot, gate checks, or invoice-lock logic.
DO $patch_applicant_package_eligibility$
DECLARE
    v_oid oid := 'public.kdj_select_departure_package(uuid,text)'::pg_catalog.regprocedure;
    v_definition text;
    v_needle text := $needle$    v_net_amount_idr := public.kdj_resolve_departure_package_net_price(
        p_pendaftar_id, v_pkg.id, v_pkg.base_price_idr
    );$needle$;
    v_replacement text := $replacement$    IF NOT public.kdj_is_departure_package_eligible(
        v_pkg.id, v_pendaftar.pilihan_kampus, v_pendaftar.pilihan_jurusan
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR';
    END IF;

    v_net_amount_idr := public.kdj_resolve_departure_package_net_price(
        p_pendaftar_id, v_pkg.id, v_pkg.base_price_idr
    );$replacement$;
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

    IF v_definition IS NULL
       OR v_before_security IS NOT TRUE
       OR NOT EXISTS (
            SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
            WHERE cfg = 'search_path=""'
       )
       OR pg_catalog.strpos(v_definition, 'BLOCKED_UMUM_CONSULTATION') = 0
       OR pg_catalog.strpos(v_definition, 'PACKAGE_LOCKED_INVOICE_ISSUED') = 0
       OR pg_catalog.strpos(v_definition, 'REGISTRATION_PAYMENT_NOT_PAID') = 0
       OR pg_catalog.strpos(v_definition, 'PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID') = 0 THEN
        RAISE EXCEPTION 'D-03b2: latest D-03b1 package-selection definition/security mismatch';
    END IF;

    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
       / pg_catalog.length(v_needle) <> 1 THEN
        RAISE EXCEPTION 'D-03b2: package-selection eligibility anchor missing or ambiguous';
    END IF;

    EXECUTE pg_catalog.replace(v_definition, v_needle, v_replacement);

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b2: package-selection owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_applicant_package_eligibility$;

-- Guarded patch of the latest D-03b1 manual package-change RPC. Eligibility is
-- checked after the locked order and its existing student lookup; no new row lock
-- is introduced, so D-03a3 order-first/MVCC anti-deadlock ordering is preserved.
DO $patch_admin_manual_package_eligibility$
DECLARE
    v_oid oid := 'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)'::pg_catalog.regprocedure;
    v_definition text;
    v_needle text := $needle$    SELECT * INTO v_registration_payment
    FROM public.kdj_registration_payments$needle$;
    v_replacement text := $replacement$    IF pg_catalog.lower(pg_catalog.btrim(COALESCE(v_student.pilihan_jurusan, ''))) = 'umum' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'BLOCKED_UMUM_CONSULTATION';
    END IF;

    IF NOT public.kdj_is_departure_package_eligible(
        v_package.id, v_student.pilihan_kampus, v_student.pilihan_jurusan
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR';
    END IF;

    SELECT * INTO v_registration_payment
    FROM public.kdj_registration_payments$replacement$;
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

    IF v_definition IS NULL
       OR v_before_security IS NOT TRUE
       OR NOT EXISTS (
            SELECT 1 FROM pg_catalog.unnest(COALESCE(v_before_config, ARRAY[]::text[])) AS cfg
            WHERE cfg = 'search_path=""'
       )
       OR pg_catalog.strpos(v_definition, 'PACKAGE_CHANGE_PENDING_INSTALLMENT_REVIEW') = 0
       OR pg_catalog.strpos(v_definition, 'PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID') = 0
       OR pg_catalog.strpos(v_definition, 'FOR UPDATE') = 0 THEN
        RAISE EXCEPTION 'D-03b2: latest D-03b1 manual package-change definition/security mismatch';
    END IF;

    IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, '')))
       / pg_catalog.length(v_needle) <> 1 THEN
        RAISE EXCEPTION 'D-03b2: manual package-change eligibility anchor missing or ambiguous';
    END IF;

    EXECUTE pg_catalog.replace(v_definition, v_needle, v_replacement);

    SELECT p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_after_owner, v_after_acl, v_after_config, v_after_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;

    IF v_after_owner IS DISTINCT FROM v_before_owner
       OR v_after_acl IS DISTINCT FROM v_before_acl
       OR v_after_config IS DISTINCT FROM v_before_config
       OR v_after_security IS DISTINCT FROM v_before_security THEN
        RAISE EXCEPTION 'D-03b2: manual package-change owner/ACL/SECURITY DEFINER/search_path changed';
    END IF;
END;
$patch_admin_manual_package_eligibility$;

-- The immutable-snapshot price resolver is inspected explicitly and left intact.
DO $assert_latest_package_price_resolver$
DECLARE
    v_oid oid := 'public.kdj_resolve_departure_package_net_price(uuid,text,integer)'::pg_catalog.regprocedure;
    v_definition text;
    v_owner oid;
    v_acl aclitem[];
    v_config text[];
    v_security boolean;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(p.oid), p.proowner, p.proacl, p.proconfig, p.prosecdef
    INTO v_definition, v_owner, v_acl, v_config, v_security
    FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;

    IF v_definition IS NULL
       OR v_security IS NOT TRUE
       OR NOT EXISTS (
            SELECT 1 FROM pg_catalog.unnest(COALESCE(v_config, ARRAY[]::text[])) AS cfg
            WHERE cfg = 'search_path=""'
       )
       OR pg_catalog.strpos(v_definition, 'referral_platinum_extra_discount_snapshot_idr') = 0
       OR pg_catalog.strpos(v_definition, 'is_platinum') = 0
       OR v_owner IS NULL THEN
        RAISE EXCEPTION 'D-03b2: latest D-03b1 package price resolver definition/security mismatch';
    END IF;
END;
$assert_latest_package_price_resolver$;

COMMIT;
