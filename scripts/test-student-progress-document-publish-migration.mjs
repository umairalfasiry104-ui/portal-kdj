import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261227173000_kdj_student_progress_document_publish_v1.sql'), 'utf8');
const db = new PGlite();

const applicantId = '10000000-0000-4000-8000-000000000001';
const visaApplicantId = '10000000-0000-4000-8000-000000000002';
const verifierId = '20000000-0000-4000-8000-000000000002';
const financeId = '20000000-0000-4000-8000-000000000003';
const consultantId = '20000000-0000-4000-8000-000000000004';
const viewerId = '20000000-0000-4000-8000-000000000005';
const legacyPublishedId = '30000000-0000-4000-8000-000000000002';

const bootstrap = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE public.admins (
    id uuid PRIMARY KEY,
    is_active boolean NOT NULL DEFAULT true,
    disabled_at timestamptz,
    role text NOT NULL
);
CREATE TABLE public.pendaftar (id uuid PRIMARY KEY, status_pendaftaran text NOT NULL);
CREATE TABLE public.kdj_student_progress (
    pendaftar_id uuid PRIMARY KEY REFERENCES public.pendaftar(id),
    progress_status text NOT NULL DEFAULT 'TRANSLATION_AND_CAMPUS_REGISTRATION',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.kdj_departure_orders (
    pendaftar_id uuid PRIMARY KEY REFERENCES public.pendaftar(id),
    payment_status text NOT NULL DEFAULT 'UNPAID'
);
CREATE TABLE public.kdj_student_progress_documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    document_type text NOT NULL CHECK (document_type IN ('SUKETMAH', 'LOA', 'VISA', 'TICKET')),
    version_no integer NOT NULL CHECK (version_no > 0),
    object_path text NOT NULL,
    original_filename text NOT NULL CHECK (length(original_filename) BETWEEN 1 AND 255),
    mime_type text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
    size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
    sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
    uploaded_by_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
    uploaded_at timestamptz NOT NULL DEFAULT now(),
    is_current boolean NOT NULL DEFAULT true,
    supersedes_id uuid REFERENCES public.kdj_student_progress_documents(id) ON DELETE RESTRICT,
    note text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (pendaftar_id, document_type, version_no)
);
CREATE UNIQUE INDEX kdj_student_progress_documents_current
    ON public.kdj_student_progress_documents(pendaftar_id, document_type)
    WHERE is_current IS TRUE;

CREATE OR REPLACE FUNCTION public.kdj_ensure_student_progress_for_approved(p_pendaftar_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
    INSERT INTO public.kdj_student_progress(pendaftar_id)
    VALUES (p_pendaftar_id)
    ON CONFLICT (pendaftar_id) DO NOTHING;
END;
$function$;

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
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_pendaftar public.pendaftar%ROWTYPE;
    v_existing public.kdj_student_progress_documents%ROWTYPE;
    v_version integer;
    v_new public.kdj_student_progress_documents%ROWTYPE;
BEGIN
    SELECT * INTO v_admin FROM public.admins
    WHERE id = p_actor_admin_id AND is_active IS TRUE AND disabled_at IS NULL
      AND role = 'Super Admin' FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'STUDENT_PROGRESS_SUPER_ADMIN_REQUIRED';
    END IF;
    SELECT * INTO v_pendaftar FROM public.pendaftar WHERE id = p_pendaftar_id FOR SHARE;
    IF NOT FOUND OR v_pendaftar.status_pendaftaran <> 'Approved' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PENDAFTAR_NOT_APPROVED';
    END IF;
    PERFORM public.kdj_ensure_student_progress_for_approved(p_pendaftar_id);
    SELECT * INTO v_existing FROM public.kdj_student_progress_documents
    WHERE pendaftar_id = p_pendaftar_id AND document_type = p_document_type AND is_current IS TRUE
    FOR UPDATE;
    SELECT COALESCE(MAX(version_no), 0) + 1 INTO v_version
    FROM public.kdj_student_progress_documents
    WHERE pendaftar_id = p_pendaftar_id AND document_type = p_document_type;
    UPDATE public.kdj_student_progress_documents SET is_current = false
    WHERE pendaftar_id = p_pendaftar_id AND document_type = p_document_type AND is_current IS TRUE;
    INSERT INTO public.kdj_student_progress_documents (
        pendaftar_id, document_type, version_no, object_path, original_filename,
        mime_type, size_bytes, sha256, uploaded_by_admin_id, is_current,
        supersedes_id, note
    ) VALUES (
        p_pendaftar_id, p_document_type, v_version, p_object_path, p_original_filename,
        p_mime_type, p_size_bytes, p_sha256, p_actor_admin_id, true,
        v_existing.id, p_note
    ) RETURNING * INTO v_new;
    RETURN jsonb_build_object('success', true, 'document_id', v_new.id);
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_admin_record_student_progress_document(uuid,text,text,text,text,bigint,text,uuid,text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_record_student_progress_document(uuid,text,text,text,text,bigint,text,uuid,text)
    TO service_role;

INSERT INTO public.admins(id, role) VALUES
    ('20000000-0000-4000-8000-000000000001', 'Super Admin'),
    ('20000000-0000-4000-8000-000000000002', 'Admin Verifikator'),
    ('20000000-0000-4000-8000-000000000003', 'Admin Keuangan'),
    ('20000000-0000-4000-8000-000000000004', 'Admin Konsultan'),
    ('20000000-0000-4000-8000-000000000005', 'Admin Viewer');
INSERT INTO public.pendaftar(id, status_pendaftaran) VALUES
    ('10000000-0000-4000-8000-000000000001', 'Approved'),
    ('10000000-0000-4000-8000-000000000002', 'Approved');
INSERT INTO public.kdj_departure_orders(pendaftar_id, payment_status) VALUES
    ('10000000-0000-4000-8000-000000000001', 'PAID'),
    ('10000000-0000-4000-8000-000000000002', 'UNPAID');
INSERT INTO public.kdj_student_progress_documents (
    id, pendaftar_id, document_type, version_no, object_path, original_filename,
    mime_type, size_bytes, uploaded_by_admin_id, is_current, supersedes_id
) VALUES
    ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001',
     'LOA', 1, 'progress/10000000-0000-4000-8000-000000000001/loa/old.pdf',
     'loa-old.pdf', 'application/pdf', 100, '20000000-0000-4000-8000-000000000001', false, NULL),
    ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001',
     'LOA', 2, 'progress/10000000-0000-4000-8000-000000000001/loa/current.pdf',
     'loa-current.pdf', 'application/pdf', 100, '20000000-0000-4000-8000-000000000001', true,
     '30000000-0000-4000-8000-000000000001');
`;

async function one(sql, params = []) {
    const result = await db.query(sql, params);
    return result.rows[0] || null;
}

async function recordDocument(pendaftarId, type, actorId, name) {
    const objectPath = 'progress/' + pendaftarId + '/' + type.toLowerCase() + '/' + name;
    return one(
        'SELECT public.kdj_admin_record_student_progress_document($1::uuid, $2::text, $3::text, $4::text, $5::text, 100::bigint, NULL::text, $6::uuid, NULL::text) AS result',
        [pendaftarId, type, objectPath, name, 'application/pdf', actorId]
    );
}

try {
    await db.exec(bootstrap);

    const before = await one("SELECT p.proowner::text AS owner, p.proacl::text AS acl, p.proconfig::text AS config, p.prosecdef AS security_definer FROM pg_catalog.pg_proc p WHERE p.oid = 'public.kdj_admin_record_student_progress_document(uuid,text,text,text,text,bigint,text,uuid,text)'::regprocedure");

    await db.exec(migration);

    const after = await one("SELECT p.proowner::text AS owner, p.proacl::text AS acl, p.proconfig::text AS config, p.prosecdef AS security_definer FROM pg_catalog.pg_proc p WHERE p.oid = 'public.kdj_admin_record_student_progress_document(uuid,text,text,text,text,bigint,text,uuid,text)'::regprocedure");
    assert.deepEqual(after, before, 'Existing upload RPC owner, ACL, SECURITY DEFINER and search_path must be preserved.');

    const legacyRows = await db.query("SELECT id, document_status, published_by, published_at, is_current FROM public.kdj_student_progress_documents ORDER BY version_no");
    assert.equal(legacyRows.rows[0].document_status, 'UPLOADED_DRAFT');
    assert.equal(legacyRows.rows[0].is_current, false);
    assert.equal(legacyRows.rows[1].document_status, 'PUBLISHED');
    assert.equal(legacyRows.rows[1].published_by, null, 'Backfill must not invent a publish actor.');
    assert.equal(legacyRows.rows[1].published_at, null, 'Backfill must not invent a publish timestamp.');

    const upload = await recordDocument(applicantId, 'LOA', verifierId, 'revised-loa.pdf');
    const uploadedId = upload.result.document_id;
    const afterUpload = await one('SELECT document_status, is_current FROM public.kdj_student_progress_documents WHERE id = $1::uuid', [uploadedId]);
    assert.deepEqual(afterUpload, { document_status: 'UPLOADED_DRAFT', is_current: false });

    const activeBeforePublish = await one('SELECT id, document_status, is_current FROM public.kdj_student_progress_documents WHERE id = $1::uuid', [legacyPublishedId]);
    assert.deepEqual(activeBeforePublish, { id: legacyPublishedId, document_status: 'PUBLISHED', is_current: true }, 'Uploading a revision must not displace the published/current version.');

    await db.query('SELECT public.kdj_admin_publish_student_progress_document($1::uuid, $2::uuid, false)', [uploadedId, verifierId]);
    const afterPublish = await db.query("SELECT id, document_status, is_current, published_by FROM public.kdj_student_progress_documents WHERE pendaftar_id = $1::uuid AND document_type = 'LOA' ORDER BY version_no", [applicantId]);
    assert.equal(afterPublish.rows.filter((row) => row.is_current).length, 1, 'Publish must be atomic and preserve the unique current invariant.');
    assert.equal(afterPublish.rows[1].document_status, 'PUBLISHED');
    assert.equal(afterPublish.rows[1].is_current, false);
    assert.equal(afterPublish.rows[2].document_status, 'PUBLISHED');
    assert.equal(afterPublish.rows[2].is_current, true);
    assert.equal(afterPublish.rows[2].published_by, verifierId);

    await db.query("SELECT public.kdj_admin_unpublish_student_progress_document($1::uuid, $2::uuid, 'Dokumen perlu diperbaiki')", [uploadedId, verifierId]);
    const applicantVisibleAfterUnpublish = await one("SELECT count(*)::integer AS count FROM public.kdj_student_progress_documents WHERE id = $1::uuid AND document_status = 'PUBLISHED' AND is_current IS TRUE", [uploadedId]);
    assert.equal(applicantVisibleAfterUnpublish.count, 0, 'Unpublish must immediately remove the document from applicant visibility.');

    await db.query(
        'SELECT public.kdj_admin_publish_student_progress_document($1::uuid, $2::uuid, false)',
        [legacyPublishedId, verifierId]
    );
    const restoredHistoricalVersion = await one(
        'SELECT document_status, is_current, published_by FROM public.kdj_student_progress_documents WHERE id = $1::uuid',
        [legacyPublishedId]
    );
    assert.deepEqual(restoredHistoricalVersion, {
        document_status: 'PUBLISHED',
        is_current: true,
        published_by: verifierId
    }, 'A historical Published version can be explicitly restored as the current version.');

    const visaUpload = await recordDocument(visaApplicantId, 'VISA', verifierId, 'visa.pdf');
    const visaId = visaUpload.result.document_id;
    await assert.rejects(
        db.query('SELECT public.kdj_admin_publish_student_progress_document($1::uuid, $2::uuid, false)', [visaId, verifierId]),
        (error) => String(error?.message || '').includes('UNPAID_WARNING_ACK_REQUIRED')
    );
    await db.query('SELECT public.kdj_admin_publish_student_progress_document($1::uuid, $2::uuid, true)', [visaId, verifierId]);
    const visaState = await one('SELECT document_status, is_current, unpaid_warning_ack FROM public.kdj_student_progress_documents WHERE id = $1::uuid', [visaId]);
    assert.deepEqual(visaState, { document_status: 'PUBLISHED', is_current: true, unpaid_warning_ack: true });

    for (const deniedAdminId of [financeId, consultantId, viewerId]) {
        await assert.rejects(
            recordDocument(applicantId, 'SUKETMAH', deniedAdminId, 'blocked-' + deniedAdminId + '.pdf'),
            (error) => String(error?.message || '').includes('42501') || String(error?.message || '').includes('STUDENT_PROGRESS_DOCUMENT_ADMIN_REQUIRED')
        );
        await assert.rejects(
            db.query('SELECT public.kdj_admin_publish_student_progress_document($1::uuid, $2::uuid, false)', [visaId, deniedAdminId]),
            (error) => String(error?.message || '').includes('42501') || String(error?.message || '').includes('STUDENT_PROGRESS_DOCUMENT_ADMIN_REQUIRED')
        );
        await assert.rejects(
            db.query("SELECT public.kdj_admin_unpublish_student_progress_document($1::uuid, $2::uuid, 'Alasan uji akses ditolak')", [visaId, deniedAdminId]),
            (error) => String(error?.message || '').includes('42501') || String(error?.message || '').includes('STUDENT_PROGRESS_DOCUMENT_ADMIN_REQUIRED')
        );
    }

    const eventCount = await one('SELECT count(*)::integer AS count FROM public.kdj_student_progress_document_events');
    assert.ok(eventCount.count >= 6, 'Upload, publish, unpublish, and restore events must be persisted in the ledger.');
    await assert.rejects(
        db.query("UPDATE public.kdj_student_progress_document_events SET reason = 'mutated'"),
        (error) => String(error?.message || '').includes('STUDENT_PROGRESS_DOCUMENT_EVENT_APPEND_ONLY')
    );
    await assert.rejects(
        db.query('DELETE FROM public.kdj_student_progress_document_events'),
        (error) => String(error?.message || '').includes('STUDENT_PROGRESS_DOCUMENT_EVENT_APPEND_ONLY')
    );

    const roleAcl = await one("SELECT has_table_privilege('service_role', 'public.kdj_student_progress_document_events', 'SELECT') AS can_select, has_table_privilege('service_role', 'public.kdj_student_progress_document_events', 'INSERT') AS can_insert, has_table_privilege('service_role', 'public.kdj_student_progress_document_events', 'UPDATE') AS can_update, has_table_privilege('service_role', 'public.kdj_student_progress_document_events', 'DELETE') AS can_delete, has_table_privilege('authenticated', 'public.kdj_student_progress_document_events', 'SELECT') AS auth_select");
    assert.deepEqual(roleAcl, { can_select: true, can_insert: true, can_update: false, can_delete: false, auth_select: false });

    console.log('[PASS] PGlite: legacy current docs backfill as PUBLISHED with NULL actor/timestamp; historical non-current versions remain inaccessible.');
    console.log('[PASS] PGlite: Verifikator upload stores a draft without replacing the active Published version.');
    console.log('[PASS] PGlite: Publish is atomic; Unpublish immediately removes applicant visibility and records append-only events.');
    console.log('[PASS] PGlite: Finance, Consultant, and Viewer are denied; unpaid Visa requires and records warning acknowledgement.');
    console.log('[PASS] PGlite: existing upload RPC owner, ACL, SECURITY DEFINER and search_path are preserved; event ledger is immutable.');
} finally {
    await db.close();
}
