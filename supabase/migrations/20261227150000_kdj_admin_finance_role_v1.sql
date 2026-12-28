BEGIN;

-- Add the Finance role without changing any of the four existing role labels.
-- The role-per-role unique active index is intentionally left untouched.
DO $migration$
DECLARE
    v_definition text;
BEGIN
    SELECT pg_catalog.pg_get_constraintdef(c.oid)
      INTO v_definition
      FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'public.admins'::pg_catalog.regclass
       AND c.conname = 'admins_role_check'
       AND c.contype = 'c';

    IF v_definition IS NULL
       OR pg_catalog.strpos(v_definition, '''Super Admin''') = 0
       OR pg_catalog.strpos(v_definition, '''Admin Verifikator''') = 0
       OR pg_catalog.strpos(v_definition, '''Admin Konsultan''') = 0
       OR pg_catalog.strpos(v_definition, '''Admin Viewer''') = 0
       OR pg_catalog.strpos(v_definition, '''Admin Keuangan''') > 0 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_ADMIN_ROLE_CHECK_SOURCE_MISMATCH';
    END IF;

    ALTER TABLE public.admins
        DROP CONSTRAINT admins_role_check;

    ALTER TABLE public.admins
        ADD CONSTRAINT admins_role_check
        CHECK (role IN (
            'Super Admin',
            'Admin Verifikator',
            'Admin Konsultan',
            'Admin Viewer',
            'Admin Keuangan'
        ));
END;
$migration$;

COMMIT;
