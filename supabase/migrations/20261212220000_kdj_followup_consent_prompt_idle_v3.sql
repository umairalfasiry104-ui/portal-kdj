-- KDJ-WA-FU-3.0: ask for optional follow-up consent only near the end
-- of the 24-hour WhatsApp customer-service window, and only for an Admin-confirmed
-- DINGIN/NORMAL lead. PROSPEK, active conversations, registrations, bookings,
-- HUMAN handovers, opted-out users and previous prompt recipients are excluded.
BEGIN;

ALTER TABLE public.kdj_followup_profiles
    ADD COLUMN IF NOT EXISTS consent_prompt_claim_token uuid,
    ADD COLUMN IF NOT EXISTS consent_prompt_lease_expires_at timestamptz,
    ADD COLUMN IF NOT EXISTS consent_prompt_sequence_id uuid,
    ADD COLUMN IF NOT EXISTS consent_prompt_send_started_at timestamptz,
    ADD COLUMN IF NOT EXISTS consent_prompt_outcome text,
    ADD COLUMN IF NOT EXISTS consent_prompt_failure_code text,
    ADD COLUMN IF NOT EXISTS consent_prompt_attempt_count integer NOT NULL DEFAULT 0;

ALTER TABLE public.kdj_followup_profiles
    DROP CONSTRAINT IF EXISTS kdj_followup_profiles_consent_prompt_outcome_check;
ALTER TABLE public.kdj_followup_profiles
    ADD CONSTRAINT kdj_followup_profiles_consent_prompt_outcome_check
    CHECK (consent_prompt_outcome IS NULL OR consent_prompt_outcome IN ('SENT','FAILED','UNKNOWN'));

CREATE OR REPLACE FUNCTION public.kdj_claim_followup_consent_prompts(
    p_limit integer DEFAULT 10,
    p_lease_seconds integer DEFAULT 120
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_phone text;
    v_profile public.kdj_followup_profiles%ROWTYPE;
    v_deliveries jsonb := '[]'::jsonb;
    v_token uuid;
    v_count integer := 0;
BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 25
       OR p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 600
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FOLLOWUP_CONSENT_PROMPT_BATCH';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.kdj_system_controls WHERE id=1)
       OR EXISTS (
            SELECT 1 FROM public.kdj_system_controls c
            WHERE c.id=1 AND (
                c.global_safe_mode IS TRUE
                OR EXISTS (
                    SELECT 1
                    FROM pg_catalog.unnest(COALESCE(c.paused_modules, ARRAY[]::text[])) AS u(module_name)
                    WHERE pg_catalog.lower(pg_catalog.btrim(u.module_name)) IN ('followup','followups','fu','bot','whatsapp')
                )
            )
       )
    THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'paused',true,'reason','GLOBAL_SAFE_MODE_OR_FOLLOWUP_MODULE_PAUSED','deliveries',v_deliveries);
    END IF;

    FOR v_phone IN
        SELECT p.phone_local
        FROM public.kdj_followup_profiles p
        JOIN public.kdj_lead_qualifications q ON q.phone_local=p.phone_local
        JOIN public.kdj_followup_conversation_state cs ON cs.phone_local=p.phone_local
        WHERE p.sequence_status='AWAITING_CONSENT'
          AND p.consent_granted IS FALSE
          AND p.opted_out_at IS NULL
          AND p.admin_stopped_at IS NULL
          AND p.consent_prompted_at IS NULL
          AND p.last_inbound_at IS NOT NULL
          -- 15-minute safety margin before the 24-hour service window closes.
          AND p.last_inbound_at <= pg_catalog.now() - interval '23 hours 45 minutes'
          AND p.last_inbound_at > pg_catalog.now() - interval '24 hours'
          AND q.qualification_status='CONFIRMED'
          AND q.confirmed_category='DINGIN'
          AND q.confirmed_operational_status='NORMAL'
          AND cs.conversation_status='ACTIVE'
          AND cs.session_snapshot->>'state'='ai_mode'
          AND cs.last_inbound_at=p.last_inbound_at
          AND NOT EXISTS (
              SELECT 1 FROM public.pendaftar pnd
              WHERE pnd.no_wa = ANY(private.kdj_supported_phone_aliases(p.phone_local))
                AND (
                    pnd.chat_handler='HUMAN'
                    OR (COALESCE(pg_catalog.btrim(pnd.status_pendaftaran),'')<>'' AND
                        pg_catalog.lower(pg_catalog.btrim(pnd.status_pendaftaran)) NOT IN ('draft','leads baru','lead baru'))
                    OR COALESCE(pg_catalog.btrim(pnd.nama_lengkap),'')<>''
                    OR COALESCE(pg_catalog.btrim(pnd.pilihan_kampus),'')<>''
                    OR COALESCE(pg_catalog.btrim(pnd.pilihan_jurusan),'')<>''
                    OR COALESCE(pg_catalog.btrim(pnd.no_paspor),'')<>''
                    OR COALESCE(pg_catalog.btrim(pnd.tempat_lahir),'')<>''
                    OR pnd.tanggal_lahir IS NOT NULL
                    OR COALESCE(pg_catalog.btrim(pnd.alamat_lengkap),'')<>''
                    OR COALESCE(pg_catalog.btrim(pnd.asal_sekolah),'')<>''
                    OR pnd.tahun_lulus IS NOT NULL
                    OR EXISTS (SELECT 1 FROM public.dokumen_pendaftar d WHERE d.pendaftar_id=pnd.id)
                )
          )
          AND NOT EXISTS (
              SELECT 1 FROM public.jadwal_konsultasi b
              WHERE b.no_wa IN (p.phone_local,'62'||pg_catalog.substr(p.phone_local,2))
                AND b.status='Terjadwal'
                AND b.jadwal_pilihan>=pg_catalog.now()
          )
          AND (
              p.consent_prompt_lease_expires_at IS NULL
              OR p.consent_prompt_lease_expires_at <= pg_catalog.now()
          )
          AND p.consent_prompt_attempt_count < 3
          AND p.consent_prompt_send_started_at IS NULL
        ORDER BY p.last_inbound_at
        LIMIT p_limit
    LOOP
        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_phone,0));

        SELECT * INTO v_profile
        FROM public.kdj_followup_profiles
        WHERE phone_local=v_phone
        FOR UPDATE;

        IF NOT FOUND
           OR v_profile.sequence_status<>'AWAITING_CONSENT'
           OR v_profile.consent_granted IS TRUE
           OR v_profile.opted_out_at IS NOT NULL
           OR v_profile.admin_stopped_at IS NOT NULL
           OR v_profile.consent_prompted_at IS NOT NULL
           OR v_profile.last_inbound_at IS NULL
           OR v_profile.last_inbound_at > pg_catalog.now()-interval '23 hours 45 minutes'
           OR v_profile.last_inbound_at <= pg_catalog.now()-interval '24 hours'
           OR v_profile.consent_prompt_attempt_count >= 3
           OR v_profile.consent_prompt_send_started_at IS NOT NULL
           OR (v_profile.consent_prompt_lease_expires_at IS NOT NULL AND v_profile.consent_prompt_lease_expires_at > pg_catalog.now())
        THEN
            CONTINUE;
        END IF;

        IF NOT EXISTS (
            SELECT 1
            FROM public.kdj_lead_qualifications q
            WHERE q.phone_local=v_phone
              AND q.qualification_status='CONFIRMED'
              AND q.confirmed_category='DINGIN'
              AND q.confirmed_operational_status='NORMAL'
        ) OR NOT EXISTS (
            SELECT 1
            FROM public.kdj_followup_conversation_state cs
            WHERE cs.phone_local=v_phone
              AND cs.conversation_status='ACTIVE'
              AND cs.session_snapshot->>'state'='ai_mode'
              AND cs.last_inbound_at=v_profile.last_inbound_at
        ) THEN
            CONTINUE;
        END IF;

        v_token := pg_catalog.gen_random_uuid();
        UPDATE public.kdj_followup_profiles
        SET consent_prompt_claimed_at=pg_catalog.now(),
            consent_prompt_version='KDJ-WA-FU-3.0',
            consent_prompt_claim_token=v_token,
            consent_prompt_lease_expires_at=pg_catalog.now()+pg_catalog.make_interval(secs=>p_lease_seconds),
            consent_prompt_sequence_id=v_profile.sequence_id,
            consent_prompt_send_started_at=NULL,
            consent_prompt_outcome=NULL,
            consent_prompt_attempt_count=consent_prompt_attempt_count+1,
            updated_at=pg_catalog.now()
        WHERE phone_local=v_phone;

        v_deliveries := v_deliveries || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
                'phone_local',v_phone,
                'sequence_id',v_profile.sequence_id,
                'last_inbound_at',v_profile.last_inbound_at,
                'last_inbound_message_id',v_profile.last_inbound_message_id,
                'claim_token',v_token
            )
        );
        v_count := v_count+1;
    END LOOP;

    RETURN pg_catalog.jsonb_build_object('success',true,'claimed',v_count,'deliveries',v_deliveries);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_mark_followup_consent_prompt_send_started(
    p_phone_local text,
    p_sequence_id uuid,
    p_last_inbound_message_id text,
    p_claim_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_profile public.kdj_followup_profiles%ROWTYPE;
BEGIN
    IF p_phone_local IS NULL OR p_phone_local !~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'
       OR p_sequence_id IS NULL OR p_claim_token IS NULL
       OR (p_last_inbound_message_id IS NOT NULL AND length(p_last_inbound_message_id)>200)
    THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='INVALID_FOLLOWUP_CONSENT_PROMPT_SEND_START';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.kdj_system_controls WHERE id=1)
       OR EXISTS (
            SELECT 1 FROM public.kdj_system_controls c
            WHERE c.id=1 AND (
                c.global_safe_mode IS TRUE
                OR EXISTS (
                    SELECT 1
                    FROM pg_catalog.unnest(COALESCE(c.paused_modules, ARRAY[]::text[])) AS u(module_name)
                    WHERE pg_catalog.lower(pg_catalog.btrim(u.module_name)) IN ('followup','followups','fu','bot','whatsapp')
                )
            )
       ) THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'started',false,'reason','GLOBAL_SAFE_MODE_OR_FOLLOWUP_MODULE_PAUSED');
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_phone_local,0));
    SELECT * INTO v_profile
    FROM public.kdj_followup_profiles
    WHERE phone_local=p_phone_local
    FOR UPDATE;

    IF NOT FOUND
       OR v_profile.consent_prompt_claim_token IS DISTINCT FROM p_claim_token
       OR v_profile.consent_prompt_sequence_id IS DISTINCT FROM p_sequence_id
       OR v_profile.sequence_id IS DISTINCT FROM p_sequence_id
       OR v_profile.last_inbound_message_id IS DISTINCT FROM p_last_inbound_message_id
       OR v_profile.consent_prompt_version IS DISTINCT FROM 'KDJ-WA-FU-3.0'
       OR v_profile.consent_prompted_at IS NOT NULL
       OR v_profile.sequence_status IS DISTINCT FROM 'AWAITING_CONSENT'
       OR v_profile.consent_prompt_send_started_at IS NOT NULL
       OR v_profile.consent_prompt_lease_expires_at <= pg_catalog.now()
       OR v_profile.last_inbound_at IS NULL
       OR v_profile.last_inbound_at > pg_catalog.now()-interval '23 hours 45 minutes'
       OR v_profile.last_inbound_at <= pg_catalog.now()-interval '24 hours'
       OR v_profile.consent_granted IS TRUE
       OR v_profile.opted_out_at IS NOT NULL
       OR v_profile.admin_stopped_at IS NOT NULL
    THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'started',false,'reason','CONSENT_PROMPT_CLAIM_STALE_OR_WINDOW_CLOSED');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.kdj_lead_qualifications q
        WHERE q.phone_local=p_phone_local
          AND q.qualification_status='CONFIRMED'
          AND q.confirmed_category='DINGIN'
          AND q.confirmed_operational_status='NORMAL'
    ) OR NOT EXISTS (
        SELECT 1 FROM public.kdj_followup_conversation_state cs
        WHERE cs.phone_local=p_phone_local
          AND cs.conversation_status='ACTIVE'
          AND cs.session_snapshot->>'state'='ai_mode'
          AND cs.last_inbound_at=v_profile.last_inbound_at
    ) THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'started',false,'reason','LEAD_OR_CONVERSATION_NO_LONGER_ELIGIBLE');
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.pendaftar p
        WHERE p.no_wa=ANY(private.kdj_supported_phone_aliases(p_phone_local))
          AND (
              p.chat_handler='HUMAN'
              OR (COALESCE(pg_catalog.btrim(p.status_pendaftaran),'')<>'' AND
                  pg_catalog.lower(pg_catalog.btrim(p.status_pendaftaran)) NOT IN ('draft','leads baru','lead baru'))
              OR COALESCE(pg_catalog.btrim(p.nama_lengkap),'')<>''
              OR COALESCE(pg_catalog.btrim(p.pilihan_kampus),'')<>''
              OR COALESCE(pg_catalog.btrim(p.pilihan_jurusan),'')<>''
              OR COALESCE(pg_catalog.btrim(p.no_paspor),'')<>''
              OR COALESCE(pg_catalog.btrim(p.tempat_lahir),'')<>''
              OR p.tanggal_lahir IS NOT NULL
              OR COALESCE(pg_catalog.btrim(p.alamat_lengkap),'')<>''
              OR COALESCE(pg_catalog.btrim(p.asal_sekolah),'')<>''
              OR p.tahun_lulus IS NOT NULL
              OR EXISTS (SELECT 1 FROM public.dokumen_pendaftar d WHERE d.pendaftar_id=p.id)
          )
    ) OR EXISTS (
        SELECT 1 FROM public.jadwal_konsultasi b
        WHERE b.no_wa IN (p_phone_local,'62'||pg_catalog.substr(p_phone_local,2))
          AND b.status='Terjadwal'
          AND b.jadwal_pilihan>=pg_catalog.now()
    ) THEN
        RETURN pg_catalog.jsonb_build_object('success',true,'started',false,'reason','HUMAN_OR_BOOKING_NOW_ACTIVE');
    END IF;

    UPDATE public.kdj_followup_profiles
    SET consent_prompt_send_started_at=pg_catalog.now(),
        updated_at=pg_catalog.now()
    WHERE phone_local=p_phone_local;

    RETURN pg_catalog.jsonb_build_object('success',true,'started',true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_finish_followup_consent_prompt_v3(
    p_phone_local text,
    p_claim_token uuid,
    p_outcome text,
    p_message_id text DEFAULT NULL,
    p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_rows integer;
BEGIN
    IF p_phone_local IS NULL OR p_phone_local !~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'
       OR p_claim_token IS NULL
       OR p_outcome IS NULL OR p_outcome NOT IN ('SENT','FAILED','UNKNOWN')
       OR (p_message_id IS NOT NULL AND length(p_message_id)>200)
       OR (p_reason IS NOT NULL AND length(p_reason)>500)
    THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='INVALID_FOLLOWUP_CONSENT_PROMPT_FINISH';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_phone_local,0));
    UPDATE public.kdj_followup_profiles
    SET consent_prompted_at=CASE WHEN p_outcome IN ('SENT','UNKNOWN') THEN pg_catalog.now() ELSE consent_prompted_at END,
        consent_prompt_message_id=CASE WHEN p_outcome IN ('SENT','UNKNOWN') THEN p_message_id ELSE consent_prompt_message_id END,
        consent_prompt_outcome=p_outcome,
        consent_prompt_failure_code=CASE WHEN p_outcome='FAILED' THEN pg_catalog.left(p_reason,120) ELSE NULL END,
        consent_prompt_claimed_at=NULL,
        consent_prompt_claim_token=NULL,
        consent_prompt_lease_expires_at=NULL,
        consent_prompt_send_started_at=NULL,
        updated_at=pg_catalog.now()
    WHERE phone_local=p_phone_local
      AND consent_prompt_claim_token=p_claim_token
      AND consent_prompt_version='KDJ-WA-FU-3.0'
      AND consent_prompted_at IS NULL;

    GET DIAGNOSTICS v_rows=ROW_COUNT;
    RETURN pg_catalog.jsonb_build_object('success',true,'updated',v_rows=1,'outcome',p_outcome);
END;
$function$;

-- Accept both historical v2 and delayed v3 consent evidence. Existing v2 events
-- remain immutable and are never relabelled as v3.
CREATE OR REPLACE FUNCTION public.kdj_set_followup_consent(
    p_phone_local text,
    p_consented boolean,
    p_source text,
    p_text_version text,
    p_consent_text text,
    p_evidence jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_event_id uuid;
    v_status text;
    v_expected_text text;
BEGIN
    IF p_phone_local IS NULL
       OR p_phone_local !~ '^(08[0-9]{8,11}|9627[0-9]{8}|967(70|71|72|73|77)[0-9]{7})$'
       OR p_consented IS NULL
       OR p_source IS NULL
       OR p_source NOT IN ('PORTAL', 'WHATSAPP')
       OR p_text_version IS NULL
       OR length(p_text_version) NOT BETWEEN 1 AND 80
       OR p_consent_text IS NULL
       OR length(p_consent_text) NOT BETWEEN 10 AND 1000
       OR pg_catalog.jsonb_typeof(COALESCE(p_evidence, '{}'::jsonb)) <> 'object'
    THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_FOLLOWUP_CONSENT_PAYLOAD';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_phone_local, 0));

    IF p_consented IS TRUE THEN
        IF p_text_version='KDJ-WA-FU-2.0' THEN
            v_expected_text := 'Saya setuju menerima maksimal 3 pesan tindak lanjut WhatsApp dari Kuliah di Jordan (KDJ) terkait pertanyaan saya sebelumnya, pada sekitar H+1, H+3, dan H+7 setelah percakapan. Saya dapat menghentikannya kapan saja dengan membalas STOP.';
        ELSIF p_text_version='KDJ-WA-FU-3.0' AND p_source='WHATSAPP' THEN
            v_expected_text := '*Persetujuan Pesan Tindak Lanjut KDJ (Opsional)*

Apakah Kakak bersedia menerima maksimal 3 pesan tindak lanjut WhatsApp dari Kuliah di Jordan (KDJ) terkait pertanyaan Kakak sebelumnya, sekitar H+1, H+3, dan H+7 setelah percakapan?

Balas *SETUJU FU* jika bersedia. Jika tidak, abaikan pesan ini; tindak lanjut tidak akan dikirim tanpa persetujuan. Kakak dapat berhenti kapan saja dengan membalas *STOP*.';
        ELSE
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='FOLLOWUP_CONSENT_VERSION_MISMATCH';
        END IF;
        IF p_consent_text IS DISTINCT FROM v_expected_text THEN
            RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='FOLLOWUP_CONSENT_VERSION_MISMATCH';
        END IF;
    END IF;

    IF p_consented IS TRUE AND p_source='WHATSAPP' AND (
        NOT EXISTS (
            SELECT 1 FROM public.kdj_followup_profiles p
            WHERE p.phone_local=p_phone_local
              AND p.consent_prompt_version=p_text_version
              AND p.consent_prompted_at IS NOT NULL
        )
    ) THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='FOLLOWUP_WHATSAPP_CONSENT_PROMPT_NOT_SENT';
    END IF;

    INSERT INTO public.kdj_followup_consent_events(
        phone_local,action,source,text_version,consent_text,evidence
    )
    VALUES(
        p_phone_local,
        CASE WHEN p_consented THEN 'GRANTED' ELSE 'WITHDRAWN' END,
        p_source,p_text_version,p_consent_text,
        pg_catalog.jsonb_strip_nulls(COALESCE(p_evidence,'{}'::jsonb))
    )
    RETURNING id INTO v_event_id;

    INSERT INTO public.kdj_followup_profiles(
        phone_local,consent_granted,consent_source,consent_text_version,consented_at,
        consent_evidence,opted_out_at,sequence_status,stop_reason,updated_at
    )
    VALUES(
        p_phone_local,p_consented,
        CASE WHEN p_consented THEN p_source ELSE NULL END,
        CASE WHEN p_consented THEN p_text_version ELSE NULL END,
        CASE WHEN p_consented THEN pg_catalog.now() ELSE NULL END,
        CASE WHEN p_consented THEN COALESCE(p_evidence,'{}'::jsonb) ELSE '{}'::jsonb END,
        CASE WHEN p_consented THEN NULL ELSE pg_catalog.now() END,
        CASE WHEN p_consented THEN 'AWAITING_INBOUND' ELSE 'STOPPED' END,
        CASE WHEN p_consented THEN NULL ELSE 'CONSENT_WITHDRAWN' END,
        pg_catalog.now()
    )
    ON CONFLICT(phone_local) DO UPDATE SET
        consent_granted=EXCLUDED.consent_granted,
        consent_source=EXCLUDED.consent_source,
        consent_text_version=EXCLUDED.consent_text_version,
        consented_at=EXCLUDED.consented_at,
        consent_evidence=EXCLUDED.consent_evidence,
        opted_out_at=EXCLUDED.opted_out_at,
        sequence_status=CASE
            WHEN public.kdj_followup_profiles.admin_stopped_at IS NOT NULL THEN 'STOPPED'
            WHEN NOT EXCLUDED.consent_granted THEN 'STOPPED'
            WHEN public.kdj_followup_profiles.last_inbound_at IS NOT NULL THEN 'AWAITING_IDLE'
            ELSE 'AWAITING_INBOUND'
        END,
        stop_reason=CASE
            WHEN public.kdj_followup_profiles.admin_stopped_at IS NOT NULL THEN 'ADMIN_STOP'
            WHEN NOT EXCLUDED.consent_granted THEN 'CONSENT_WITHDRAWN'
            ELSE NULL
        END,
        updated_at=pg_catalog.now();

    IF NOT p_consented THEN
        UPDATE public.kdj_followup_jobs
        SET status='CANCELLED',stop_reason='CONSENT_WITHDRAWN',updated_at=pg_catalog.now()
        WHERE phone_local=p_phone_local AND status IN ('HELD_COMPLIANCE','SCHEDULED','PROCESSING');

        UPDATE public.kdj_followup_conversation_state
        SET conversation_status='CLOSED',updated_at=pg_catalog.now()
        WHERE phone_local=p_phone_local;
    END IF;

    SELECT sequence_status INTO v_status
    FROM public.kdj_followup_profiles
    WHERE phone_local=p_phone_local;

    RETURN pg_catalog.jsonb_build_object(
        'success',true,'consent_granted',p_consented,
        'consent_event_id',v_event_id,'sequence_status',v_status
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_claim_followup_consent_prompts(integer,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_mark_followup_consent_prompt_send_started(text,uuid,text,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.kdj_finish_followup_consent_prompt_v3(text,uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_claim_followup_consent_prompts(integer,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_mark_followup_consent_prompt_send_started(text,uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.kdj_finish_followup_consent_prompt_v3(text,uuid,text,text,text) TO service_role;

COMMIT;
