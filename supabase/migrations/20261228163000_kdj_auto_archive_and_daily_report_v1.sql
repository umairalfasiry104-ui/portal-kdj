-- D-06a: additive soft auto-archive, immutable audit, OTP/WA unarchive and
-- a read-only daily-report supplement. No V2 snapshot or delivery contract is replaced.
BEGIN;

ALTER TABLE public.pendaftar
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN archive_source text,
    ADD COLUMN archive_reason text,
    ADD COLUMN last_login_at timestamptz,
    ADD COLUMN last_activity_at timestamptz,
    ADD COLUMN form_started_at timestamptz,
    ADD CONSTRAINT pendaftar_archive_source_check
        CHECK (archive_source IS NULL OR archive_source IN ('AUTO_INACTIVE_30D', 'MANUAL_ADMIN')),
    ADD CONSTRAINT pendaftar_archive_reason_length_check
        CHECK (archive_reason IS NULL OR pg_catalog.length(archive_reason) <= 1000),
    ADD CONSTRAINT pendaftar_archive_state_consistency_check
        CHECK (
            (archived_at IS NULL AND archive_source IS NULL AND archive_reason IS NULL)
            OR
            (archived_at IS NOT NULL AND archive_source IS NOT NULL)
        );

CREATE INDEX pendaftar_active_archive_lookup_idx
    ON public.pendaftar(created_at DESC, id)
    WHERE archived_at IS NULL;

CREATE INDEX pendaftar_archived_lookup_idx
    ON public.pendaftar(archived_at DESC, id)
    WHERE archived_at IS NOT NULL;

COMMENT ON COLUMN public.pendaftar.archived_at IS
    'D-06 soft archive timestamp. NULL means active; archive data is never hard-deleted.';
COMMENT ON COLUMN public.pendaftar.archive_source IS
    'D-06 archive origin: AUTO_INACTIVE_30D or MANUAL_ADMIN. NULL while active.';
COMMENT ON COLUMN public.pendaftar.last_login_at IS
    'Last successfully verified OTP login observed by the Portal.';
COMMENT ON COLUMN public.pendaftar.last_activity_at IS
    'Last genuine customer/form activity observed by an authorized Portal or WhatsApp path.';
COMMENT ON COLUMN public.pendaftar.form_started_at IS
    'First time the applicant form was started or saved; never reset after first write.';

CREATE TABLE public.kdj_pendaftar_archive_events (
    id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    pendaftar_id uuid NOT NULL
        REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
    action text NOT NULL
        CHECK (action IN ('ARCHIVED', 'RESTORED', 'AUTO_UNARCHIVED')),
    source text NOT NULL
        CHECK (source IN (
            'AUTO_INACTIVE_30D', 'MANUAL_ADMIN',
            'AUTO_OTP_LOGIN', 'AUTO_WHATSAPP_INBOUND'
        )),
    actor_admin_id uuid
        REFERENCES public.admins(id) ON DELETE RESTRICT,
    actor_role text
        CHECK (actor_role IS NULL OR actor_role IN (
            'Super Admin', 'Admin Konsultan', 'Admin Verifikator',
            'Admin Keuangan', 'Admin Viewer'
        )),
    reason text NOT NULL
        CHECK (pg_catalog.length(pg_catalog.btrim(reason)) BETWEEN 3 AND 1000),
    snapshot_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
    CONSTRAINT kdj_pendaftar_archive_actor_consistency_check
        CHECK (
            (actor_admin_id IS NULL AND actor_role IS NULL)
            OR
            (actor_admin_id IS NOT NULL AND actor_role IS NOT NULL)
        ),
    CONSTRAINT kdj_pendaftar_archive_action_source_check
        CHECK (
            (action = 'ARCHIVED' AND source IN ('AUTO_INACTIVE_30D', 'MANUAL_ADMIN'))
            OR
            (action = 'RESTORED' AND source = 'MANUAL_ADMIN')
            OR
            (action = 'AUTO_UNARCHIVED' AND source IN ('AUTO_OTP_LOGIN', 'AUTO_WHATSAPP_INBOUND'))
        )
);

CREATE INDEX kdj_pendaftar_archive_events_date_idx
    ON public.kdj_pendaftar_archive_events(created_at DESC, action);

CREATE INDEX kdj_pendaftar_archive_events_applicant_idx
    ON public.kdj_pendaftar_archive_events(pendaftar_id, created_at DESC);

ALTER TABLE public.kdj_pendaftar_archive_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kdj_pendaftar_archive_events
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.kdj_pendaftar_archive_events TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_prevent_pendaftar_archive_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PENDAFTAR_ARCHIVE_EVENT_APPEND_ONLY';
END;
$function$;

ALTER FUNCTION public.kdj_prevent_pendaftar_archive_event_mutation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.kdj_prevent_pendaftar_archive_event_mutation()
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_prevent_pendaftar_archive_event_mutation() TO postgres;

CREATE TRIGGER trg_kdj_pendaftar_archive_events_append_only
BEFORE UPDATE OR DELETE ON public.kdj_pendaftar_archive_events
FOR EACH ROW EXECUTE FUNCTION public.kdj_prevent_pendaftar_archive_event_mutation();

COMMENT ON TABLE public.kdj_pendaftar_archive_events IS
    'D-06 append-only archive/restore ledger. UPDATE and DELETE are rejected by trigger; hard delete of pendaftar is blocked by FK RESTRICT.';

-- A SHA-256 sender_key is not reversible. Bot message-handler constructs it as
-- sha256(msg.from); known numeric JIDs are matched by hashing supported phone aliases
-- with @c.us/@s.whatsapp.net, and mapped LIDs by hashing wa_contact_identity_map.chat_id.
-- kdj_bot_activity_events uses an account-unmappable HMAC fingerprint and is therefore
-- deliberately not treated as a per-applicant join source. Add a durable account link
-- before using that ledger for eligibility; do not guess or reverse a hash.

CREATE OR REPLACE FUNCTION private.kdj_is_pendaftar_auto_archive_eligible(
    p_pendaftar_id uuid,
    p_cutoff timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_p public.pendaftar%ROWTYPE;
    v_aliases text[];
    v_hashes text[] := ARRAY[]::text[];
    v_table text;
    v_column text;
    v_alias text;
    v_digits text;
    v_jid text;
    v_found boolean;
BEGIN
    IF p_pendaftar_id IS NULL OR p_cutoff IS NULL THEN
        RETURN false;
    END IF;

    SELECT * INTO v_p
    FROM public.pendaftar
    WHERE id = p_pendaftar_id;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    -- Exact OTP-only initial state. Non-NULL defaults are compared to their
    -- verified initial values rather than incorrectly requiring every column NULL.
    IF v_p.archived_at IS NOT NULL
       OR v_p.status_pendaftaran IS DISTINCT FROM 'draft_berkas'
       OR v_p.status_pembayaran IS DISTINCT FROM 'Belum Bayar'
       OR v_p.form_started_at IS NOT NULL
       OR v_p.chat_handler IS DISTINCT FROM 'BOT'
       OR NULLIF(pg_catalog.btrim(v_p.phone), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.nama_leads), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.nama_lengkap), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.tempat_lahir), '') IS NOT NULL
       OR v_p.tanggal_lahir IS NOT NULL
       OR v_p.jenis_kelamin IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.nik), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.alamat), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.alamat_lengkap), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.asal_sekolah), '') IS NOT NULL
       OR v_p.tahun_lulus IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.pilihan_kampus), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.pilihan_jurusan), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.universitas), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.jurusan), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.nama_wali), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.hubungan_wali), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.telepon_wali), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.nomor_kontak_wali), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.nama_orang_tua_wali), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.no_wa_orang_tua_wali), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.email), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.no_paspor), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.lead_source), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.bukti_bayar_url), '') IS NOT NULL
       OR v_p.nominal_tagihan IS DISTINCT FROM 1500000::numeric
       OR NULLIF(pg_catalog.btrim(v_p.catatan_admin), '') IS NOT NULL
       OR NULLIF(pg_catalog.btrim(v_p.catatan_pembayaran), '') IS NOT NULL
       OR v_p.followup_consent IS DISTINCT FROM false
       OR v_p.followup_consent_updated_at IS NOT NULL
       OR v_p.passport_status IS DISTINCT FROM 'BELUM_ADA'
       OR v_p.is_minor IS DISTINCT FROM false
       OR v_p.parent_consent_granted IS DISTINCT FROM false
       OR v_p.parent_consent_at IS NOT NULL
       OR v_p.parent_consent_version IS NOT NULL
       OR v_p.ijazah_original_confirmed IS DISTINCT FROM false
       OR v_p.student_progress IS DISTINCT FROM
            '{"progress_status":"TRANSLATION_AND_CAMPUS_REGISTRATION"}'::jsonb
       OR GREATEST(
            COALESCE(v_p.last_login_at, v_p.created_at),
            COALESCE(v_p.last_activity_at, v_p.created_at),
            v_p.created_at,
            v_p.updated_at
          ) >= p_cutoff THEN
        RETURN false;
    END IF;

    v_aliases := private.kdj_supported_phone_aliases(v_p.no_wa);
    IF COALESCE(pg_catalog.cardinality(v_aliases), 0) = 0 THEN
        RETURN false;
    END IF;

    -- Every direct pendaftar_id ledger is mandatory. Missing tables/columns mean
    -- schema drift and fail closed; any row means the account has activity.
    FOREACH v_table IN ARRAY ARRAY[
        'dokumen_pendaftar',
        'kdj_registration_events',
        'kdj_registration_payments',
        'kdj_registration_payment_events',
        'kdj_registration_status_notification_outbox',
        'kdj_student_progress',
        'kdj_student_progress_documents',
        'kdj_student_progress_document_events',
        'kdj_student_progress_events',
        'kdj_departure_orders',
        'kdj_departure_installments',
        'kdj_departure_payment_events',
        'refund_requests',
        'kdj_financial_documents',
        'kdj_business_event_notification_outbox',
        'kdj_handover_sessions',
        'kdj_conversation_messages'
    ] LOOP
        IF pg_catalog.to_regclass('public.' || v_table) IS NULL
           OR NOT EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = v_table
                  AND column_name = 'pendaftar_id'
           ) THEN
            RETURN false;
        END IF;

        EXECUTE pg_catalog.format(
            'SELECT EXISTS (SELECT 1 FROM public.%I WHERE pendaftar_id = $1)',
            v_table
        )
        INTO v_found
        USING p_pendaftar_id;

        IF v_found THEN
            RETURN false;
        END IF;
    END LOOP;

    -- Phone-linked activity is checked against the canonical number and all
    -- ID/JO/YE aliases, not only the literal formatting stored by older rows.
    FOR v_table, v_column IN
        SELECT item.table_name, item.column_name
        FROM (VALUES
            ('jadwal_konsultasi', 'no_wa'),
            ('kdj_lead_qualifications', 'phone_local'),
            ('kdj_lead_qualification_events', 'phone_local'),
            ('kdj_followup_profiles', 'phone_local'),
            ('kdj_followup_jobs', 'phone_local'),
            ('kdj_followup_consent_events', 'phone_local'),
            ('kdj_followup_control_events', 'phone_local'),
            ('kdj_followup_conversation_state', 'phone_local'),
            ('kdj_followup_cloud_reply_events', 'phone_local'),
            ('kdj_handover_sessions', 'phone_local'),
            ('kdj_conversation_messages', 'phone_local'),
            ('wa_contact_identity_map', 'phone_local')
        ) AS item(table_name, column_name)
    LOOP
        IF pg_catalog.to_regclass('public.' || v_table) IS NULL
           OR NOT EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = v_table
                  AND column_name = v_column
           ) THEN
            RETURN false;
        END IF;

        EXECUTE pg_catalog.format(
            'SELECT EXISTS (
                SELECT 1 FROM public.%I
                WHERE %I = ANY($1)
                   OR private.kdj_normalize_supported_phone(%I) = $2
            )',
            v_table, v_column, v_column
        )
        INTO v_found
        USING v_aliases, v_p.no_wa;

        IF v_found THEN
            RETURN false;
        END IF;
    END LOOP;

    -- Child ledgers whose ownership is inherited through a parent relation.
    IF pg_catalog.to_regclass('public.kdj_registration_payment_proofs') IS NULL
       OR pg_catalog.to_regclass('public.kdj_departure_h45_exceptions') IS NULL
       OR pg_catalog.to_regclass('public.kdj_departure_batch_events') IS NULL
       OR pg_catalog.to_regclass('public.kdj_financial_document_events') IS NULL
       OR pg_catalog.to_regclass('public.kdj_financial_document_outbox') IS NULL
       OR pg_catalog.to_regclass('public.booking_notification_outbox') IS NULL
       OR pg_catalog.to_regclass('public.kdj_followup_wweb_events') IS NULL THEN
        RETURN false;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.kdj_registration_payment_proofs proof
        JOIN public.kdj_registration_payments payment ON payment.id = proof.payment_id
        WHERE payment.pendaftar_id = p_pendaftar_id
    ) OR EXISTS (
        SELECT 1
        FROM public.kdj_departure_h45_exceptions exception_row
        JOIN public.kdj_departure_orders order_row ON order_row.id = exception_row.order_id
        WHERE order_row.pendaftar_id = p_pendaftar_id
    ) OR EXISTS (
        SELECT 1
        FROM public.kdj_departure_batch_events event_row
        JOIN public.kdj_departure_orders order_row ON order_row.id = event_row.order_id
        WHERE order_row.pendaftar_id = p_pendaftar_id
    ) OR EXISTS (
        SELECT 1
        FROM public.kdj_financial_document_events event_row
        JOIN public.kdj_financial_documents document_row ON document_row.id = event_row.document_id
        WHERE document_row.pendaftar_id = p_pendaftar_id
    ) OR EXISTS (
        SELECT 1
        FROM public.kdj_financial_document_outbox outbox_row
        JOIN public.kdj_financial_documents document_row ON document_row.id = outbox_row.document_id
        WHERE document_row.pendaftar_id = p_pendaftar_id
    ) OR EXISTS (
        SELECT 1
        FROM public.booking_notification_outbox outbox_row
        JOIN public.jadwal_konsultasi booking_row ON booking_row.id = outbox_row.booking_id
        WHERE booking_row.no_wa = ANY(v_aliases)
           OR private.kdj_normalize_supported_phone(booking_row.no_wa) = v_p.no_wa
    ) OR EXISTS (
        SELECT 1
        FROM public.kdj_followup_wweb_events event_row
        JOIN public.kdj_followup_jobs job_row ON job_row.id = event_row.job_id
        WHERE job_row.phone_local = ANY(v_aliases)
           OR private.kdj_normalize_supported_phone(job_row.phone_local) = v_p.no_wa
    ) THEN
        RETURN false;
    END IF;

    -- sender_key is sha256(msg.from), not a phone. Match exact hashes of numeric
    -- WA JIDs created from all supported aliases and any mapped LID chat_id.
    FOREACH v_alias IN ARRAY v_aliases LOOP
        v_digits := pg_catalog.regexp_replace(v_alias, '[^0-9]', '', 'g');
        IF v_digits <> '' THEN
            FOREACH v_jid IN ARRAY ARRAY[
                v_digits || '@c.us',
                v_digits || '@s.whatsapp.net'
            ] LOOP
                v_hashes := pg_catalog.array_append(
                    v_hashes,
                    pg_catalog.encode(
                        pg_catalog.sha256(pg_catalog.convert_to(v_jid, 'UTF8')),
                        'hex'
                    )
                );
            END LOOP;
        END IF;
    END LOOP;

    SELECT COALESCE(
        pg_catalog.array_agg(
            pg_catalog.encode(
                pg_catalog.sha256(pg_catalog.convert_to(identity_row.chat_id, 'UTF8')),
                'hex'
            )
        ),
        ARRAY[]::text[]
    )
    INTO v_hashes
    FROM public.wa_contact_identity_map identity_row
    WHERE identity_row.phone_local = ANY(v_aliases)
       OR private.kdj_normalize_supported_phone(identity_row.phone_local) = v_p.no_wa;

    -- Re-add numeric JID hashes after mapped identity aggregation.
    FOREACH v_alias IN ARRAY v_aliases LOOP
        v_digits := pg_catalog.regexp_replace(v_alias, '[^0-9]', '', 'g');
        IF v_digits <> '' THEN
            v_hashes := pg_catalog.array_append(v_hashes,
                pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_digits || '@c.us', 'UTF8')), 'hex'));
            v_hashes := pg_catalog.array_append(v_hashes,
                pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_digits || '@s.whatsapp.net', 'UTF8')), 'hex'));
        END IF;
    END LOOP;

    IF pg_catalog.to_regclass('public.kdj_whatsapp_inbound_events') IS NULL
       OR NOT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'kdj_whatsapp_inbound_events'
              AND column_name = 'sender_key'
       ) THEN
        RETURN false;
    END IF;

    EXECUTE
        'SELECT EXISTS (
            SELECT 1 FROM public.kdj_whatsapp_inbound_events
            WHERE sender_key = ANY($1)
        )'
    INTO v_found
    USING v_hashes;

    IF v_found THEN
        RETURN false;
    END IF;

    RETURN true;
EXCEPTION
    WHEN OTHERS THEN
        -- Any unexpected schema/function/alias/hash lookup error must never
        -- turn an uncertain account into an archive candidate.
        RETURN false;
END;
$function$;

ALTER FUNCTION private.kdj_is_pendaftar_auto_archive_eligible(uuid, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.kdj_is_pendaftar_auto_archive_eligible(uuid, timestamptz)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.kdj_is_pendaftar_auto_archive_eligible(uuid, timestamptz) TO postgres;

CREATE OR REPLACE FUNCTION public.kdj_preview_auto_archive_candidates(
    p_inactive_days integer DEFAULT 30,
    p_limit integer DEFAULT 200
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_cutoff timestamptz;
    v_total integer;
    v_candidates jsonb;
BEGIN
    IF p_inactive_days IS NULL OR p_inactive_days < 30
       OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_AUTO_ARCHIVE_ARGUMENTS';
    END IF;

    v_cutoff := pg_catalog.now() - pg_catalog.make_interval(days => p_inactive_days);

    SELECT pg_catalog.count(*)::integer
    INTO v_total
    FROM public.pendaftar p
    WHERE private.kdj_is_pendaftar_auto_archive_eligible(p.id, v_cutoff);

    SELECT COALESCE(
        pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_object(
                'pendaftar_id', candidate.id,
                'no_wa', candidate.no_wa,
                'created_at', candidate.created_at,
                'last_login_at', candidate.last_login_at,
                'last_activity_at', candidate.last_activity_at,
                'inactive_since', GREATEST(
                    COALESCE(candidate.last_login_at, candidate.created_at),
                    COALESCE(candidate.last_activity_at, candidate.created_at),
                    candidate.created_at,
                    candidate.updated_at
                )
            ) ORDER BY candidate.created_at, candidate.id
        ),
        '[]'::jsonb
    )
    INTO v_candidates
    FROM (
        SELECT p.*
        FROM public.pendaftar p
        WHERE private.kdj_is_pendaftar_auto_archive_eligible(p.id, v_cutoff)
        ORDER BY p.created_at, p.id
        LIMIT p_limit
    ) AS candidate;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'inactive_days', p_inactive_days,
        'cutoff', v_cutoff,
        'total_candidates', v_total,
        'returned_candidates', pg_catalog.jsonb_array_length(v_candidates),
        'candidates', v_candidates
    );
END;
$function$;

ALTER FUNCTION public.kdj_preview_auto_archive_candidates(integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.kdj_preview_auto_archive_candidates(integer, integer)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_preview_auto_archive_candidates(integer, integer)
    TO postgres, service_role;

CREATE OR REPLACE FUNCTION public.kdj_run_auto_archive(
    p_inactive_days integer DEFAULT 30,
    p_limit integer DEFAULT 200,
    p_actor_admin_id uuid DEFAULT NULL,
    p_actor_role text DEFAULT NULL,
    p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_cutoff timestamptz;
    v_archive_source text;
    v_reason text;
    v_actor_id uuid;
    v_actor_role text;
    v_row record;
    v_archived integer := 0;
    v_ids jsonb := '[]'::jsonb;
BEGIN
    IF p_inactive_days IS NULL OR p_inactive_days < 30
       OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500
       OR ((p_actor_admin_id IS NULL) <> (p_actor_role IS NULL)) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_AUTO_ARCHIVE_ARGUMENTS';
    END IF;

    IF p_actor_admin_id IS NULL THEN
        v_archive_source := 'AUTO_INACTIVE_30D';
        v_reason := COALESCE(
            NULLIF(pg_catalog.btrim(p_reason), ''),
            'Akun OTP-only tidak memiliki aktivitas sama sekali selama lebih dari 30 hari.'
        );
        v_actor_id := NULL;
        v_actor_role := NULL;
    ELSE
        SELECT admin_row.id, admin_row.role
        INTO v_actor_id, v_actor_role
        FROM public.admins admin_row
        WHERE admin_row.id = p_actor_admin_id
          AND admin_row.is_active IS TRUE
          AND admin_row.disabled_at IS NULL
          AND admin_row.role = 'Super Admin'
          AND p_actor_role = 'Super Admin'
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SUPER_ADMIN_REQUIRED_FOR_MANUAL_AUTO_ARCHIVE';
        END IF;

        v_archive_source := 'MANUAL_ADMIN';
        v_reason := COALESCE(
            NULLIF(pg_catalog.btrim(p_reason), ''),
            'Auto-archive whitelist dijalankan oleh Super Admin.'
        );
    END IF;

    IF pg_catalog.length(v_reason) NOT BETWEEN 3 AND 1000 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_AUTO_ARCHIVE_REASON';
    END IF;

    v_cutoff := pg_catalog.now() - pg_catalog.make_interval(days => p_inactive_days);

    FOR v_row IN
        SELECT p.id
        FROM public.pendaftar p
        WHERE private.kdj_is_pendaftar_auto_archive_eligible(p.id, v_cutoff)
        ORDER BY p.created_at, p.id
        LIMIT p_limit
        FOR UPDATE OF p SKIP LOCKED
    LOOP
        -- Re-check under the pendaftar row lock; a stale preview is never authority.
        IF private.kdj_is_pendaftar_auto_archive_eligible(v_row.id, v_cutoff) THEN
            UPDATE public.pendaftar
            SET archived_at = pg_catalog.now(),
                archive_source = v_archive_source,
                archive_reason = v_reason
            WHERE id = v_row.id
              AND archived_at IS NULL;

            IF FOUND THEN
                INSERT INTO public.kdj_pendaftar_archive_events (
                    pendaftar_id, action, source, actor_admin_id, actor_role,
                    reason, snapshot_meta
                )
                VALUES (
                    v_row.id, 'ARCHIVED', v_archive_source, v_actor_id, v_actor_role,
                    v_reason,
                    pg_catalog.jsonb_build_object(
                        'inactive_days', p_inactive_days,
                        'cutoff', v_cutoff,
                        'archive_source', v_archive_source
                    )
                );

                v_archived := v_archived + 1;
                v_ids := v_ids || pg_catalog.jsonb_build_array(v_row.id);
            END IF;
        END IF;
    END LOOP;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'archived_count', v_archived,
        'archive_source', v_archive_source,
        'archived_pendaftar_ids', v_ids
    );
END;
$function$;

ALTER FUNCTION public.kdj_run_auto_archive(integer, integer, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.kdj_run_auto_archive(integer, integer, uuid, text, text)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_run_auto_archive(integer, integer, uuid, text, text)
    TO postgres, service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_restore_archived_pendaftar(
    p_pendaftar_id uuid,
    p_actor_admin_id uuid,
    p_actor_role text,
    p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_p public.pendaftar%ROWTYPE;
BEGIN
    IF p_pendaftar_id IS NULL OR p_actor_admin_id IS NULL
       OR p_reason IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_ARCHIVE_RESTORE_ARGUMENTS';
    END IF;

    IF p_actor_role IS DISTINCT FROM 'Super Admin' THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SUPER_ADMIN_REQUIRED_FOR_ARCHIVE_RESTORE';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role = 'Super Admin'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SUPER_ADMIN_REQUIRED_FOR_ARCHIVE_RESTORE';
    END IF;

    SELECT * INTO v_p
    FROM public.pendaftar
    WHERE id = p_pendaftar_id
    FOR UPDATE;

    IF NOT FOUND OR v_p.archived_at IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'ARCHIVED_PENDAFTAR_NOT_FOUND';
    END IF;

    UPDATE public.pendaftar
    SET archived_at = NULL,
        archive_source = NULL,
        archive_reason = NULL,
        last_activity_at = pg_catalog.now()
    WHERE id = p_pendaftar_id;

    INSERT INTO public.kdj_pendaftar_archive_events (
        pendaftar_id, action, source, actor_admin_id, actor_role,
        reason, snapshot_meta
    )
    VALUES (
        p_pendaftar_id, 'RESTORED', 'MANUAL_ADMIN', v_admin.id, v_admin.role,
        pg_catalog.btrim(p_reason),
        pg_catalog.jsonb_build_object(
            'previous_archive_source', v_p.archive_source,
            'previous_archived_at', v_p.archived_at
        )
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'pendaftar_id', p_pendaftar_id,
        'restored_at', pg_catalog.now()
    );
END;
$function$;

ALTER FUNCTION public.kdj_admin_restore_archived_pendaftar(uuid, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.kdj_admin_restore_archived_pendaftar(uuid, uuid, text, text)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_admin_restore_archived_pendaftar(uuid, uuid, text, text)
    TO postgres, service_role;

CREATE OR REPLACE FUNCTION public.kdj_auto_unarchive_pendaftar(
    p_pendaftar_id uuid,
    p_source text,
    p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_p public.pendaftar%ROWTYPE;
    v_restored boolean := false;
    v_reason text;
BEGIN
    IF p_pendaftar_id IS NULL
       OR p_source IS NULL
       OR p_source NOT IN ('AUTO_OTP_LOGIN', 'AUTO_WHATSAPP_INBOUND') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_AUTO_UNARCHIVE_SOURCE';
    END IF;

    v_reason := COALESCE(
        NULLIF(pg_catalog.btrim(p_reason), ''),
        CASE p_source
            WHEN 'AUTO_OTP_LOGIN' THEN 'Akun aktif kembali setelah verifikasi OTP berhasil.'
            ELSE 'Akun aktif kembali setelah pesan WhatsApp inbound asli diterima.'
        END
    );

    IF pg_catalog.length(v_reason) NOT BETWEEN 3 AND 1000 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_AUTO_UNARCHIVE_REASON';
    END IF;

    SELECT * INTO v_p
    FROM public.pendaftar
    WHERE id = p_pendaftar_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;

    UPDATE public.pendaftar
    SET archived_at = NULL,
        archive_source = NULL,
        archive_reason = NULL,
        last_login_at = CASE
            WHEN p_source = 'AUTO_OTP_LOGIN' THEN pg_catalog.now()
            ELSE last_login_at
        END,
        last_activity_at = pg_catalog.now()
    WHERE id = p_pendaftar_id;

    IF v_p.archived_at IS NOT NULL THEN
        INSERT INTO public.kdj_pendaftar_archive_events (
            pendaftar_id, action, source, reason, snapshot_meta
        )
        VALUES (
            p_pendaftar_id, 'AUTO_UNARCHIVED', p_source, v_reason,
            pg_catalog.jsonb_build_object(
                'previous_archive_source', v_p.archive_source,
                'previous_archived_at', v_p.archived_at
            )
        );
        v_restored := true;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'unarchived', v_restored,
        'source', p_source,
        'pendaftar_id', p_pendaftar_id
    );
END;
$function$;

ALTER FUNCTION public.kdj_auto_unarchive_pendaftar(uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.kdj_auto_unarchive_pendaftar(uuid, text, text)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_auto_unarchive_pendaftar(uuid, text, text)
    TO postgres, service_role;

CREATE OR REPLACE FUNCTION public.kdj_record_pendaftar_form_started(
    p_pendaftar_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF p_pendaftar_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PENDAFTAR_ID_REQUIRED';
    END IF;

    UPDATE public.pendaftar
    SET form_started_at = COALESCE(form_started_at, pg_catalog.now()),
        last_activity_at = pg_catalog.now()
    WHERE id = p_pendaftar_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'pendaftar_id', p_pendaftar_id,
        'form_started_at', (
            SELECT form_started_at FROM public.pendaftar WHERE id = p_pendaftar_id
        )
    );
END;
$function$;

ALTER FUNCTION public.kdj_record_pendaftar_form_started(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.kdj_record_pendaftar_form_started(uuid)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_record_pendaftar_form_started(uuid)
    TO postgres, service_role;

CREATE OR REPLACE FUNCTION public.kdj_get_admin_daily_report_d06_supplement(
    p_report_date date
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_start timestamptz;
    v_end timestamptz;
    v_today date;
    v_refunds jsonb;
    v_orders jsonb;
    v_payments jsonb;
    v_handovers jsonb;
    v_outbox jsonb;
    v_archive jsonb;
BEGIN
    v_today := (pg_catalog.now() AT TIME ZONE 'Asia/Jakarta')::date;
    IF p_report_date IS NULL OR p_report_date >= v_today THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_D06_DAILY_REPORT_DATE';
    END IF;

    v_start := p_report_date::timestamp AT TIME ZONE 'Asia/Jakarta';
    v_end := (p_report_date + 1)::timestamp AT TIME ZONE 'Asia/Jakarta';

    SELECT pg_catalog.jsonb_build_object(
        'total', COALESCE(pg_catalog.sum(status_count), 0),
        'by_status', COALESCE(pg_catalog.jsonb_object_agg(status, status_count), '{}'::jsonb)
    )
    INTO v_refunds
    FROM (
        SELECT status, pg_catalog.count(*)::integer AS status_count
        FROM public.refund_requests
        WHERE created_at >= v_start AND created_at < v_end
        GROUP BY status
    ) refund_counts;

    SELECT pg_catalog.jsonb_build_object(
        'created_on_date', pg_catalog.count(*)::integer,
        'active_now', pg_catalog.count(*) FILTER (WHERE order_lifecycle_status = 'ACTIVE')::integer,
        'cancelled_on_date', pg_catalog.count(*) FILTER (
            WHERE order_lifecycle_status = 'CANCELLED'
              AND cancelled_at >= v_start AND cancelled_at < v_end
        )::integer,
        'by_payment_status', COALESCE((
            SELECT pg_catalog.jsonb_object_agg(payment_status, amount)
            FROM (
                SELECT payment_status, pg_catalog.count(*)::integer AS amount
                FROM public.kdj_departure_orders
                WHERE created_at >= v_start AND created_at < v_end
                GROUP BY payment_status
            ) status_counts
        ), '{}'::jsonb)
    )
    INTO v_orders
    FROM public.kdj_departure_orders
    WHERE created_at >= v_start AND created_at < v_end;

    SELECT pg_catalog.jsonb_build_object(
        'event_count', pg_catalog.count(*)::integer,
        'by_event_type', COALESCE(pg_catalog.jsonb_object_agg(event_type, event_count), '{}'::jsonb),
        'verified_amount_idr', COALESCE(pg_catalog.sum(verified_amount_idr), 0)
    )
    INTO v_payments
    FROM (
        SELECT
            event_type,
            pg_catalog.count(*)::integer AS event_count,
            pg_catalog.sum(amount_idr) FILTER (WHERE event_type = 'INSTALLMENT_VERIFIED') AS verified_amount_idr
        FROM public.kdj_departure_payment_events
        WHERE created_at >= v_start AND created_at < v_end
        GROUP BY event_type
    ) payment_counts;

    SELECT pg_catalog.jsonb_build_object(
        'opened_on_date', (
            SELECT pg_catalog.count(*)::integer
            FROM public.kdj_handover_sessions
            WHERE started_at >= v_start AND started_at < v_end
        ),
        'open_now', (
            SELECT pg_catalog.count(*)::integer
            FROM public.kdj_handover_sessions
            WHERE status = 'OPEN'
        )
    )
    INTO v_handovers;

    SELECT pg_catalog.jsonb_build_object(
        'created_on_date', pg_catalog.count(*)::integer,
        'unknown_created_on_date', pg_catalog.count(*) FILTER (WHERE status = 'UNKNOWN')::integer,
        'unknown_current', (
            SELECT pg_catalog.count(*)::integer
            FROM public.kdj_business_event_notification_outbox
            WHERE status = 'UNKNOWN'
        ),
        'by_status', COALESCE(pg_catalog.jsonb_object_agg(status, status_count), '{}'::jsonb)
    )
    INTO v_outbox
    FROM (
        SELECT status, pg_catalog.count(*)::integer AS status_count
        FROM public.kdj_business_event_notification_outbox
        WHERE created_at >= v_start AND created_at < v_end
        GROUP BY status
    ) outbox_counts;

    SELECT pg_catalog.jsonb_build_object(
        'archived_on_date', pg_catalog.count(*) FILTER (
            WHERE action = 'ARCHIVED' AND created_at >= v_start AND created_at < v_end
        )::integer,
        'restored_on_date', pg_catalog.count(*) FILTER (
            WHERE action = 'RESTORED' AND created_at >= v_start AND created_at < v_end
        )::integer,
        'auto_unarchived_on_date', pg_catalog.count(*) FILTER (
            WHERE action = 'AUTO_UNARCHIVED' AND created_at >= v_start AND created_at < v_end
        )::integer,
        'total_archived_now', (
            SELECT pg_catalog.count(*)::integer
            FROM public.pendaftar
            WHERE archived_at IS NOT NULL
        )
    )
    INTO v_archive
    FROM public.kdj_pendaftar_archive_events
    WHERE created_at >= v_start AND created_at < v_end;

    RETURN pg_catalog.jsonb_build_object(
        'report_date', p_report_date,
        'timezone', 'Asia/Jakarta',
        'refund_requests', COALESCE(v_refunds, '{"total":0,"by_status":{}}'::jsonb),
        'departure_orders', COALESCE(v_orders, '{"created_on_date":0,"active_now":0,"cancelled_on_date":0,"by_payment_status":{}}'::jsonb),
        'departure_payments', COALESCE(v_payments, '{"event_count":0,"by_event_type":{},"verified_amount_idr":0}'::jsonb),
        'handover_sessions', COALESCE(v_handovers, '{"opened_on_date":0,"open_now":0}'::jsonb),
        'business_event_notification_outbox', COALESCE(v_outbox, '{"created_on_date":0,"unknown_created_on_date":0,"unknown_current":0,"by_status":{}}'::jsonb),
        'archive', COALESCE(v_archive, '{"archived_on_date":0,"restored_on_date":0,"auto_unarchived_on_date":0,"total_archived_now":0}'::jsonb)
    );
END;
$function$;

ALTER FUNCTION public.kdj_get_admin_daily_report_d06_supplement(date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.kdj_get_admin_daily_report_d06_supplement(date)
    FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.kdj_get_admin_daily_report_d06_supplement(date)
    TO postgres, service_role;

COMMIT;
