BEGIN;

-- Keep the per-account permission ceiling aligned with the PRD v1.0 H-45
-- exception approval permission already present in the Portal permission registry.
DO $migration$
DECLARE
  v_definition text;
  v_old constant text := $old$'pendaftar.finance.read', 'pendaftar.finance.write',
          'pendaftar.registration_payment.review', 'pendaftar.registration_payment.reopen',$old$;
  v_new constant text := $new$'pendaftar.finance.read', 'pendaftar.finance.write',
          'pendaftar.finance.h45_exception.approve',
          'pendaftar.registration_payment.review', 'pendaftar.registration_payment.reopen',$new$;
  v_occurrences integer;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef(
    'public.kdj_admin_lifecycle_manage(uuid, integer, text, uuid, jsonb)'::regprocedure
  );

  v_occurrences := (
    pg_catalog.length(v_definition)
    - pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
  ) / pg_catalog.length(v_old);

  IF v_occurrences <> 1 THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'KDJ_ADMIN_H45_PERMISSION_CEILING_SOURCE_MISMATCH';
  END IF;

  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$migration$;

COMMENT ON FUNCTION public.kdj_admin_lifecycle_manage(uuid, integer, text, uuid, jsonb)
IS 'Super Admin-only Admin account lifecycle and per-account permission overrides. Admin Keuangan permission ceiling includes PRD v1.0 H-45 special-schedule approval.';

COMMIT;
