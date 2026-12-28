BEGIN;

-- Update only the issuer signature asset version for documents created from this point forward.
-- Existing document_snapshot values remain immutable and retain their historical signature hash.
DO $migration$
DECLARE
    v_definition text;
    v_old_hash constant text := '82b765625730ec6ab70e9bc0f093ad1c40c3d0d4f643074e22596c9e07ba4c51';
    v_new_hash constant text := 'eb3b78ea4b4efd8c439ddd93c386e902e9da9eb27539b979c53f9617f4dfb835';
    v_occurrences integer;
BEGIN
    v_definition := pg_catalog.pg_get_functiondef(
        'public.kdj_create_financial_document(text,text,uuid,text,uuid,uuid,uuid,integer,timestamp with time zone,jsonb,text,uuid)'::regprocedure
    );

    v_occurrences := (
        pg_catalog.length(v_definition)
        - pg_catalog.length(pg_catalog.replace(v_definition, v_old_hash, ''))
    ) / pg_catalog.length(v_old_hash);

    IF v_occurrences <> 1 THEN
        RAISE EXCEPTION USING
            ERRCODE = '55000',
            MESSAGE = 'KDJ_FINANCIAL_DOCUMENT_ISSUER_SIGNATURE_HASH_SOURCE_MISMATCH';
    END IF;

    v_definition := pg_catalog.replace(v_definition, v_old_hash, v_new_hash);
    EXECUTE v_definition;
END;
$migration$;

COMMENT ON FUNCTION public.kdj_create_financial_document(text, text, uuid, text, uuid, uuid, uuid, integer, timestamp with time zone, jsonb, text, uuid)
IS 'Creates immutable invoice/receipt snapshots. Since signature asset version eb3b78ea4b4efd8c439ddd93c386e902e9da9eb27539b979c53f9617f4dfb835, new snapshots bind to the owner-authorized Cyntia Nabila signature. Existing snapshots are not modified.';

COMMIT;
