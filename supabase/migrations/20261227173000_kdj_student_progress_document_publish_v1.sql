-- D-02b: Admin-managed publication lifecycle for departure documents.
-- The existing registration-status outbox is restricted to registration/payment
-- snapshots; document lifecycle remains in its dedicated immutable event ledger.
-- Document publish notifications are a small D-05 follow-up gap. No new outbox.
BEGIN;

ALTER TABLE public.kdj_student_progress_documents
    ADD COLUMN IF NOT EXISTS document_status text NOT NULL DEFAULT 'UPLOADED_DRAFT',
    ADD COLUMN IF NOT EXISTS published_by uuid REFERENCES public.admins(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS published_at timestamptz,
    ADD COLUMN IF NOT EXISTS unpublish_reason text,
    ADD COLUMN IF NOT EXISTS unpaid_warning_ack boolean NOT NULL DEFAULT false;

ALTER TABLE public.kdj_student_progress_documents
    ADD CONSTRAINT kdj_student_progress_document_status_check
    CHECK (document_status IN ('UPLOADED_DRAFT', 'PUBLISHED', 'UNPUBLISHED'));

-- Existing current documents were already visible to applicants. Preserve that
-- access as Published, but do not invent an actor or a historical timestamp.
UPDATE public.kdj_student_progress_documents
SET document_status = 'PUBLISHED',
    published_by = NULL,
    published_at = NULL
WHERE is_current IS TRUE;

-- Historical non-current versions are deliberately not applicant-visible.
UPDATE public.kdj_student_progress_documents
SET document_status = 'UPLOADED_DRAFT',
    published_by = NULL,
    published_at = NULL,
    unpaid_warning_ack = false
WHERE is_current IS FALSE;

ALTER TABLE public.kdj_student_progress_documents
    ADD CONSTRAINT kdj_student_progress_document_unpublished_not_current_check
    CHECK (document_status <> 'UNPUBLISHED' OR is_current IS FALSE);

CREATE INDEX IF NOT EXISTS kdj_student_progress_documents_status_lookup_idx
    ON public.kdj_student_progress_documents
       (pendaftar_id, document_type, document_status, is_current);

CREATE TABLE public.kdj_student_progress_document_events (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    document_id uuid NOT NULL
        REFERENCES public.kdj_student_progress_documents(id) ON DELETE RESTRICT,
    pendaftar_id uuid NOT NULL
        REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    event_type text NOT NULL
        CHECK (event_type IN ('UPLOAD', 'PUBLISH', 'UNPUBLISH')),
    before_status text
        CHECK (before_status IS NULL OR before_status IN ('UPLOADED_DRAFT', 'PUBLISHED', 'UNPUBLISHED')),
    after_status text NOT NULL
        CHECK (after_status IN ('UPLOADED_DRAFT', 'PUBLISHED', 'UNPUBLISHED')),
    actor_admin_id uuid NOT NULL
        REFERENCES public.admins(id) ON DELETE RESTRICT,
    reason text,
    unpaid_warning_ack boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT kdj_student_progress_document_events_reason_length_check
        CHECK (reason IS NULL OR pg_catalog.length(reason) <= 1000)
);

CREATE INDEX kdj_student_progress_document_events_document_idx
    ON public.kdj_student_progress_document_events(document_id, created_at DESC);
CREATE INDEX kdj_student_progress_document_events_applicant_idx
    ON public.kdj_student_progress_document_events(pendaftar_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.kdj_prevent_student_progress_document_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_EVENT_APPEND_ONLY';
END;
$function$;

CREATE TRIGGER trg_kdj_student_progress_document_events_append_only
BEFORE UPDATE OR DELETE ON public.kdj_student_progress_document_events
FOR EACH ROW
EXECUTE FUNCTION public.kdj_prevent_student_progress_document_event_mutation();

ALTER TABLE public.kdj_student_progress_document_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_student_progress_document_events
    FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.kdj_student_progress_document_events TO service_role;

-- Guard the source function before replacing it. CREATE OR REPLACE deliberately
-- preserves its owner and existing EXECUTE ACL; unrelated RPCs are not touched.
DO $migration_guard$
DECLARE
    v_definition text;
    v_proc record;
BEGIN
    v_definition := pg_catalog.pg_get_functiondef(
        'public.kdj_admin_record_student_progress_document(uuid,text,text,text,text,bigint,text,uuid,text)'::pg_catalog.regprocedure
    );

    SELECT prosecdef, proconfig
    INTO v_proc
    FROM pg_catalog.pg_proc
    WHERE oid = 'public.kdj_admin_record_student_progress_document(uuid,text,text,text,text,bigint,text,uuid,text)'::pg_catalog.regprocedure;

    IF pg_catalog.strpos(v_definition, 'AND role = ''Super Admin''') = 0
       OR v_definition NOT LIKE '%SECURITY DEFINER%'
       OR v_proc.prosecdef IS DISTINCT FROM true
       OR NOT ('search_path=""' = ANY(COALESCE(v_proc.proconfig, ARRAY[]::text[]))) THEN
        RAISE EXCEPTION 'D-02b guard failed: final upload RPC definition/security configuration differs from inspected baseline.';
    END IF;
END;
$migration_guard$;

CREATE OR REPLACE FUNCTION public.kdj_admin_record_student_progress_document(
    p_pendaftar_id uuid,
    p_document_type text,
    p_object_path text,
    p_original_filename text,
    p_mime_type text,
    p_size_bytes bigint,
    p_sha256 text,
    p_actor_admin_id uuid,
    p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_pendaftar public.pendaftar%ROWTYPE;
    v_latest public.kdj_student_progress_documents%ROWTYPE;
    v_version integer;
    v_new public.kdj_student_progress_documents%ROWTYPE;
BEGIN
    IF p_pendaftar_id IS NULL
       OR p_document_type IS NULL OR p_document_type NOT IN ('SUKETMAH', 'LOA', 'VISA', 'TICKET')
       OR p_object_path IS NULL OR pg_catalog.length(p_object_path) > 500
       OR p_original_filename IS NULL OR pg_catalog.length(p_original_filename) NOT BETWEEN 1 AND 255
       OR p_mime_type IS NULL OR p_mime_type NOT IN ('application/pdf', 'image/jpeg', 'image/png')
       OR p_size_bytes IS NULL OR p_size_bytes NOT BETWEEN 1 AND 5242880
       OR (p_sha256 IS NOT NULL AND p_sha256 !~ '^[0-9a-f]{64}$')
       OR p_actor_admin_id IS NULL
       OR (p_note IS NOT NULL AND pg_catalog.length(p_note) > 1000) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_STUDENT_PROGRESS_DOCUMENT_PAYLOAD';
    END IF;

    IF p_object_path NOT LIKE 'progress/' || p_pendaftar_id::text || '/' || pg_catalog.lower(p_document_type) || '/%'
       OR p_object_path ~ '(^/|(^|/)\.\.?(/|$)|\\|://|[[:cntrl:]])' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_STUDENT_PROGRESS_STORAGE_PATH';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Verifikator')
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_ADMIN_REQUIRED';
    END IF;

    -- Parent-row serialization protects version sequencing and active publication.
    SELECT * INTO v_pendaftar
    FROM public.pendaftar
    WHERE id = p_pendaftar_id
    FOR UPDATE;

    IF NOT FOUND OR v_pendaftar.status_pendaftaran <> 'Approved' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PENDAFTAR_NOT_APPROVED';
    END IF;

    PERFORM public.kdj_ensure_student_progress_for_approved(p_pendaftar_id);

    SELECT * INTO v_latest
    FROM public.kdj_student_progress_documents
    WHERE pendaftar_id = p_pendaftar_id
      AND document_type = p_document_type
    ORDER BY version_no DESC
    LIMIT 1
    FOR UPDATE;

    SELECT COALESCE(pg_catalog.max(version_no), 0) + 1
    INTO v_version
    FROM public.kdj_student_progress_documents
    WHERE pendaftar_id = p_pendaftar_id
      AND document_type = p_document_type;

    -- Drafts never displace the applicant's published/current document.
    INSERT INTO public.kdj_student_progress_documents (
        pendaftar_id, document_type, version_no, object_path,
        original_filename, mime_type, size_bytes, sha256,
        uploaded_by_admin_id, is_current, supersedes_id, note,
        document_status, published_by, published_at, unpublish_reason, unpaid_warning_ack
    )
    VALUES (
        p_pendaftar_id, p_document_type, v_version, p_object_path,
        p_original_filename, p_mime_type, p_size_bytes, p_sha256,
        p_actor_admin_id, false, v_latest.id, NULLIF(pg_catalog.btrim(p_note), ''),
        'UPLOADED_DRAFT', NULL, NULL, NULL, false
    )
    RETURNING * INTO v_new;

    INSERT INTO public.kdj_student_progress_document_events (
        document_id, pendaftar_id, event_type, before_status, after_status,
        actor_admin_id, reason, unpaid_warning_ack
    )
    VALUES (
        v_new.id, p_pendaftar_id, 'UPLOAD', NULL, 'UPLOADED_DRAFT',
        p_actor_admin_id, NULLIF(pg_catalog.btrim(p_note), ''), false
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'document_id', v_new.id,
        'pendaftar_id', p_pendaftar_id,
        'document_type', p_document_type,
        'version_no', v_version,
        'document_status', v_new.document_status,
        'is_current', v_new.is_current,
        'uploaded_at', v_new.uploaded_at
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_publish_student_progress_document(
    p_document_id uuid,
    p_actor_admin_id uuid,
    p_unpaid_warning_ack boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_pendaftar public.pendaftar%ROWTYPE;
    v_pendaftar_id uuid;
    v_document public.kdj_student_progress_documents%ROWTYPE;
    v_payment_status text;
    v_previous_status text;
    v_is_unpaid boolean := false;
    v_ack boolean := false;
BEGIN
    IF p_document_id IS NULL OR p_actor_admin_id IS NULL
       OR p_unpaid_warning_ack IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_STUDENT_PROGRESS_DOCUMENT_PUBLISH';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Verifikator')
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_ADMIN_REQUIRED';
    END IF;

    SELECT p.pendaftar_id INTO v_pendaftar_id
    FROM public.kdj_student_progress_documents AS p
    WHERE p.id = p_document_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_NOT_FOUND';
    END IF;

    SELECT * INTO v_pendaftar
    FROM public.pendaftar
    WHERE id = v_pendaftar_id
    FOR UPDATE;
    IF NOT FOUND OR v_pendaftar.status_pendaftaran <> 'Approved' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PENDAFTAR_NOT_APPROVED';
    END IF;

    SELECT * INTO v_document
    FROM public.kdj_student_progress_documents
    WHERE id = p_document_id
      AND pendaftar_id = v_pendaftar.id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_NOT_FOUND';
    END IF;

    IF v_document.is_current IS TRUE THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_ALREADY_CURRENT';
    END IF;
    v_previous_status := v_document.document_status;

    IF v_document.document_type IN ('VISA', 'TICKET') THEN
        SELECT payment_status INTO v_payment_status
        FROM public.kdj_departure_orders
        WHERE pendaftar_id = v_pendaftar.id
        FOR SHARE;
        v_is_unpaid := COALESCE(v_payment_status, 'UNPAID') <> 'PAID';
        IF v_is_unpaid AND p_unpaid_warning_ack IS NOT TRUE THEN
            RAISE EXCEPTION USING
                ERRCODE = '22023',
                MESSAGE = 'UNPAID_WARNING_ACK_REQUIRED';
        END IF;
        v_ack := v_is_unpaid AND p_unpaid_warning_ack IS TRUE;
    END IF;

    UPDATE public.kdj_student_progress_documents
    SET is_current = false
    WHERE pendaftar_id = v_pendaftar.id
      AND document_type = v_document.document_type
      AND is_current IS TRUE
      AND id <> p_document_id;

    UPDATE public.kdj_student_progress_documents
    SET document_status = 'PUBLISHED',
        is_current = true,
        published_by = p_actor_admin_id,
        published_at = pg_catalog.now(),
        unpublish_reason = NULL,
        unpaid_warning_ack = v_ack
    WHERE id = p_document_id
    RETURNING * INTO v_document;

    INSERT INTO public.kdj_student_progress_document_events (
        document_id, pendaftar_id, event_type, before_status, after_status,
        actor_admin_id, reason, unpaid_warning_ack
    )
    VALUES (
        v_document.id, v_document.pendaftar_id, 'PUBLISH',
        v_previous_status, 'PUBLISHED', p_actor_admin_id, NULL, v_ack
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'document_id', v_document.id,
        'document_status', v_document.document_status,
        'is_current', v_document.is_current,
        'published_by', v_document.published_by,
        'published_at', v_document.published_at,
        'unpaid_warning_ack', v_document.unpaid_warning_ack
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_admin_unpublish_student_progress_document(
    p_document_id uuid,
    p_actor_admin_id uuid,
    p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_pendaftar public.pendaftar%ROWTYPE;
    v_pendaftar_id uuid;
    v_document public.kdj_student_progress_documents%ROWTYPE;
    v_previous_status text;
BEGIN
    IF p_document_id IS NULL OR p_actor_admin_id IS NULL
       OR p_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_STUDENT_PROGRESS_DOCUMENT_UNPUBLISH';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role IN ('Super Admin', 'Admin Verifikator')
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_ADMIN_REQUIRED';
    END IF;

    SELECT p.pendaftar_id INTO v_pendaftar_id
    FROM public.kdj_student_progress_documents AS p
    WHERE p.id = p_document_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_NOT_FOUND';
    END IF;

    SELECT * INTO v_pendaftar
    FROM public.pendaftar
    WHERE id = v_pendaftar_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;

    SELECT * INTO v_document
    FROM public.kdj_student_progress_documents
    WHERE id = p_document_id
      AND pendaftar_id = v_pendaftar.id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_NOT_FOUND';
    END IF;

    IF v_document.document_status <> 'PUBLISHED' OR v_document.is_current IS NOT TRUE THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'STUDENT_PROGRESS_DOCUMENT_NOT_PUBLISHED';
    END IF;

    v_previous_status := v_document.document_status;

    UPDATE public.kdj_student_progress_documents
    SET document_status = 'UNPUBLISHED',
        is_current = false,
        unpublish_reason = pg_catalog.btrim(p_reason)
    WHERE id = p_document_id
    RETURNING * INTO v_document;

    INSERT INTO public.kdj_student_progress_document_events (
        document_id, pendaftar_id, event_type, before_status, after_status,
        actor_admin_id, reason, unpaid_warning_ack
    )
    VALUES (
        v_document.id, v_document.pendaftar_id, 'UNPUBLISH',
        v_previous_status, 'UNPUBLISHED', p_actor_admin_id,
        pg_catalog.btrim(p_reason), false
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'document_id', v_document.id,
        'document_status', v_document.document_status,
        'is_current', v_document.is_current,
        'unpublish_reason', v_document.unpublish_reason
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_prevent_student_progress_document_event_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_publish_student_progress_document(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kdj_admin_unpublish_student_progress_document(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.kdj_admin_publish_student_progress_document(uuid, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_unpublish_student_progress_document(uuid, uuid, text) TO service_role;

COMMIT;
