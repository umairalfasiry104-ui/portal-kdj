-- KDJ PRODUCTION ROLLBACK — KDJ-ADMIN-VERIFIER-FINANCE-2026-12-12-01
-- Run only after rolling back the Portal/Bot application to the previous release.
-- SAFETY: refuse to drop the Outbox if events exist. Export/reconcile events first.
-- Replaces the two payment RPCs with their exact pre-change Production definitions.
-- CREATE OR REPLACE preserves existing owner and ACLs.

BEGIN;

DO $guard$
BEGIN
  IF to_regclass('public.kdj_registration_status_notification_outbox') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.kdj_registration_status_notification_outbox) THEN
    RAISE EXCEPTION 'Rollback blocked: registration status Outbox contains rows. Export/reconcile events before removing the new schema.';
  END IF;
END;
$guard$;

DROP FUNCTION IF EXISTS public.kdj_admin_update_pendaftar_with_docs_and_notification(uuid, text, text, text, jsonb);
DROP FUNCTION IF EXISTS public.kdj_claim_registration_status_notifications(integer);
DROP FUNCTION IF EXISTS public.kdj_finish_registration_status_notification(uuid, uuid, text, text, text);
DROP FUNCTION IF EXISTS public.kdj_retry_registration_status_notification(uuid, boolean, uuid, text);

CREATE OR REPLACE FUNCTION public.kdj_admin_reopen_registration_payment(p_payment_id uuid, p_new_deadline timestamp with time zone, p_reason text, p_actor_admin_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_payment public.kdj_registration_payments%ROWTYPE;
    v_previous_status text;
BEGIN
    IF p_payment_id IS NULL OR p_new_deadline IS NULL
       OR p_new_deadline <= pg_catalog.now()
       OR p_reason IS NULL OR length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000
       OR p_actor_admin_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PAYMENT_REOPEN_PAYLOAD';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role = 'Super Admin'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PAYMENT_REOPEN_SUPER_ADMIN_REQUIRED';
    END IF;

    SELECT * INTO v_payment
    FROM public.kdj_registration_payments
    WHERE id = p_payment_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REGISTRATION_PAYMENT_NOT_FOUND';
    END IF;

    IF v_payment.status NOT IN ('PENDING_PAYMENT', 'REOPENED', 'EXPIRED', 'REVISION_REQUIRED') THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PAYMENT_STATE_NOT_REOPENABLE';
    END IF;

    IF v_payment.status IN ('PENDING_PAYMENT', 'REOPENED')
       AND v_payment.deadline_at > pg_catalog.now() THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PAYMENT_DEADLINE_NOT_EXPIRED';
    END IF;

    IF v_payment.status IN ('PENDING_PAYMENT', 'REOPENED', 'REVISION_REQUIRED')
       AND v_payment.deadline_at <= pg_catalog.now() THEN
        v_previous_status := 'EXPIRED';
        INSERT INTO public.kdj_registration_payment_events (
            payment_id, pendaftar_id, event_type, previous_status, new_status,
            actor_type, reason
        )
        VALUES (
            v_payment.id, v_payment.pendaftar_id, 'PAYMENT_EXPIRED',
            v_payment.status, 'EXPIRED', 'SYSTEM',
            'Current payment deadline passed without an eligible proof submission.'
        );
    ELSE
        v_previous_status := v_payment.status;
    END IF;

    UPDATE public.kdj_registration_payments
    SET status = 'REOPENED',
        deadline_at = p_new_deadline,
        updated_at = pg_catalog.now()
    WHERE id = p_payment_id;

    UPDATE public.pendaftar
    SET status_pembayaran = 'Belum Bayar',
        catatan_pembayaran = pg_catalog.btrim(p_reason),
        updated_at = pg_catalog.now()
    WHERE id = v_payment.pendaftar_id;

    INSERT INTO public.kdj_registration_payment_events (
        payment_id, pendaftar_id, event_type, previous_status, new_status,
        actor_type, actor_admin_id, reason, evidence
    )
    VALUES (
        p_payment_id, v_payment.pendaftar_id, 'PAYMENT_REOPENED',
        v_previous_status, 'REOPENED', 'ADMIN', p_actor_admin_id,
        pg_catalog.btrim(p_reason),
        pg_catalog.jsonb_build_object('new_deadline_at', p_new_deadline)
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'payment_id', p_payment_id,
        'status', 'REOPENED', 'deadline_at', p_new_deadline
    );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.kdj_admin_review_registration_payment(p_payment_id uuid, p_proof_id uuid, p_decision text, p_reason text, p_actor_admin_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_admin public.admins%ROWTYPE;
    v_payment public.kdj_registration_payments%ROWTYPE;
    v_proof public.kdj_registration_payment_proofs%ROWTYPE;
    v_pendaftar public.pendaftar%ROWTYPE;
    v_new_status text;
BEGIN
    IF p_payment_id IS NULL OR p_proof_id IS NULL
       OR p_decision IS NULL OR p_decision NOT IN ('APPROVE', 'REJECT')
       OR p_reason IS NULL OR length(pg_catalog.btrim(p_reason)) NOT BETWEEN 3 AND 1000
       OR p_actor_admin_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INVALID_PAYMENT_REVIEW_PAYLOAD';
    END IF;

    SELECT * INTO v_admin
    FROM public.admins
    WHERE id = p_actor_admin_id
      AND is_active IS TRUE
      AND disabled_at IS NULL
      AND role = 'Super Admin'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PAYMENT_REVIEW_SUPER_ADMIN_REQUIRED';
    END IF;

    SELECT * INTO v_payment
    FROM public.kdj_registration_payments
    WHERE id = p_payment_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'REGISTRATION_PAYMENT_NOT_FOUND';
    END IF;

    IF v_payment.status <> 'PROOF_SUBMITTED'
       OR v_payment.current_proof_id IS DISTINCT FROM p_proof_id THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'PAYMENT_PROOF_REVIEW_STALE';
    END IF;

    SELECT * INTO v_proof
    FROM public.kdj_registration_payment_proofs
    WHERE id = p_proof_id
      AND payment_id = p_payment_id
      AND is_current IS TRUE
      AND status = 'SUBMITTED'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'CURRENT_PAYMENT_PROOF_NOT_FOUND';
    END IF;

    SELECT * INTO v_pendaftar
    FROM public.pendaftar
    WHERE id = v_payment.pendaftar_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND';
    END IF;

    IF p_decision = 'APPROVE' THEN
        v_new_status := 'PAID';

        UPDATE public.kdj_registration_payment_proofs
        SET status = 'APPROVED',
            reviewed_by = p_actor_admin_id,
            reviewed_at = pg_catalog.now(),
            review_reason = pg_catalog.btrim(p_reason)
        WHERE id = p_proof_id;

        UPDATE public.kdj_registration_payments
        SET status = 'PAID',
            paid_at = pg_catalog.now(),
            verified_by = p_actor_admin_id,
            verified_at = pg_catalog.now(),
            updated_at = pg_catalog.now()
        WHERE id = p_payment_id;

        UPDATE public.pendaftar
        SET status_pembayaran = 'Lunas',
            bukti_bayar_url = v_proof.object_path,
            catatan_pembayaran = NULL,
            updated_at = pg_catalog.now()
        WHERE id = v_payment.pendaftar_id;

        INSERT INTO public.kdj_registration_events (
            pendaftar_id, event_type, previous_status, new_status,
            actor_type, actor_admin_id, reason
        )
        SELECT v_payment.pendaftar_id, 'REGISTRATION_CLOSED',
               v_pendaftar.status_pembayaran, 'PAID',
               'ADMIN', p_actor_admin_id, pg_catalog.btrim(p_reason)
        WHERE NOT EXISTS (
            SELECT 1 FROM public.kdj_registration_events
            WHERE pendaftar_id = v_payment.pendaftar_id
              AND event_type = 'REGISTRATION_CLOSED'
        );

        INSERT INTO public.kdj_registration_payment_events (
            payment_id, pendaftar_id, event_type, previous_status, new_status,
            proof_id, actor_type, actor_admin_id, reason
        )
        VALUES (
            p_payment_id, v_payment.pendaftar_id, 'PAYMENT_VERIFIED_PAID',
            'PROOF_SUBMITTED', v_new_status, p_proof_id,
            'ADMIN', p_actor_admin_id, pg_catalog.btrim(p_reason)
        );
    ELSE
        v_new_status := 'REVISION_REQUIRED';

        UPDATE public.kdj_registration_payment_proofs
        SET status = 'REJECTED',
            reviewed_by = p_actor_admin_id,
            reviewed_at = pg_catalog.now(),
            review_reason = pg_catalog.btrim(p_reason)
        WHERE id = p_proof_id;

        UPDATE public.kdj_registration_payments
        SET status = 'REVISION_REQUIRED',
            updated_at = pg_catalog.now()
        WHERE id = p_payment_id;

        UPDATE public.pendaftar
        SET status_pembayaran = 'Ditolak',
            catatan_pembayaran = pg_catalog.btrim(p_reason),
            updated_at = pg_catalog.now()
        WHERE id = v_payment.pendaftar_id;

        INSERT INTO public.kdj_registration_payment_events (
            payment_id, pendaftar_id, event_type, previous_status, new_status,
            proof_id, actor_type, actor_admin_id, reason
        )
        VALUES (
            p_payment_id, v_payment.pendaftar_id, 'PROOF_REJECTED',
            'PROOF_SUBMITTED', v_new_status, p_proof_id,
            'ADMIN', p_actor_admin_id, pg_catalog.btrim(p_reason)
        );
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true, 'payment_id', p_payment_id, 'pendaftar_id', v_payment.pendaftar_id,
        'status', v_new_status, 'proof_id', p_proof_id
    );
END;
$function$
;

DROP TABLE IF EXISTS public.kdj_registration_status_notification_outbox;

COMMIT;
