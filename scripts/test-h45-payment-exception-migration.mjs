import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readMigration = (name) => fs.readFileSync(path.join(root, 'supabase', 'migrations', name), 'utf8');
const migration = readMigration('20261228103000_kdj_h45_payment_exception_v1.sql');
const db = new PGlite();

const adminIds = {
    super: '90000000-0000-4000-8000-000000000001',
    finance: '90000000-0000-4000-8000-000000000002',
    verifier: '90000000-0000-4000-8000-000000000003',
    consultant: '90000000-0000-4000-8000-000000000004',
    viewer: '90000000-0000-4000-8000-000000000005'
};

const bootstrap = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;

CREATE TABLE public.admins (
    id uuid PRIMARY KEY,
    role text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    disabled_at timestamptz,
    nama_admin text,
    CONSTRAINT admins_role_check CHECK (role IN (
        'Super Admin', 'Admin Verifikator', 'Admin Konsultan', 'Admin Viewer'
    ))
);
CREATE UNIQUE INDEX admins_unique_active_role_idx
    ON public.admins(role) WHERE is_active IS TRUE AND disabled_at IS NULL;

CREATE TABLE public.pendaftar (
    id uuid PRIMARY KEY,
    no_wa text NOT NULL UNIQUE,
    nama_lengkap text,
    nama_leads text,
    nama_orang_tua_wali text,
    no_wa_orang_tua_wali text,
    status_pendaftaran text,
    pilihan_jurusan text
);

INSERT INTO public.admins (id, role, nama_admin) VALUES
    ('90000000-0000-4000-8000-000000000001', 'Super Admin', 'Super Admin'),
    ('90000000-0000-4000-8000-000000000003', 'Admin Verifikator', 'Admin Verifikator'),
    ('90000000-0000-4000-8000-000000000004', 'Admin Konsultan', 'Admin Konsultan'),
    ('90000000-0000-4000-8000-000000000005', 'Admin Viewer', 'Admin Viewer');

-- Minimal registration-finance RPC stubs let the existing D-01a patch execute
-- against the real departure-installment RPC created by the legacy migration.
CREATE OR REPLACE FUNCTION public.kdj_admin_review_registration_payment(uuid, uuid, text, text, uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $stub$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.admins WHERE id = $5 AND is_active IS TRUE
        AND disabled_at IS NULL AND role IN ('Super Admin', 'Admin Verifikator')) THEN
        RAISE EXCEPTION 'ADMIN_ROLE_REQUIRED';
    END IF;
    RETURN '{}'::jsonb;
END; $stub$;

CREATE OR REPLACE FUNCTION public.kdj_admin_reopen_registration_payment(uuid, timestamptz, text, uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $stub$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.admins WHERE id = $4 AND is_active IS TRUE
        AND disabled_at IS NULL AND role IN ('Super Admin', 'Admin Verifikator')) THEN
        RAISE EXCEPTION 'ADMIN_ROLE_REQUIRED';
    END IF;
    RETURN '{}'::jsonb;
END; $stub$;

CREATE OR REPLACE FUNCTION public.kdj_admin_resend_financial_document(uuid, uuid, text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $stub$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.admins WHERE id = $1 AND is_active IS TRUE
        AND disabled_at IS NULL AND role = 'Super Admin') THEN
        RAISE EXCEPTION 'ADMIN_ROLE_REQUIRED';
    END IF;
    RETURN '{}'::jsonb;
END; $stub$;
`;

function isoDate(date) {
    return date.toISOString().slice(0, 10);
}

function addDays(value, days) {
    const date = new Date(`${value}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return isoDate(date);
}

function jakartaToday() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
}

const today = jakartaToday();
const dateH46 = addDays(today, 46);
const dateH45 = addDays(today, 45);
const dateH44 = addDays(today, 44);
const changeMonthStart = isoDate(new Date(Date.UTC(
    Number(today.slice(0, 4)),
    Number(today.slice(5, 7)),
    1
)));
const changeDateA = addDays(changeMonthStart, 5);
const changeDateB = addDays(changeMonthStart, 6);
const changeDueDate = addDays(today, 3);

async function one(sql, params = []) {
    const result = await db.query(sql, params);
    return result.rows[0] || null;
}

async function expectRpcError(sql, params, expectedMessage) {
    await assert.rejects(
        db.query(sql, params),
        (error) => String(error?.message || '').includes(expectedMessage),
        `Expected RPC error ${expectedMessage}`
    );
}

async function functionMeta(signature) {
    return one(`
        SELECT p.proowner::text AS owner, p.proacl::text AS acl,
               p.proconfig::text AS config, p.prosecdef AS security_definer
        FROM pg_catalog.pg_proc AS p
        WHERE p.oid = $1::regprocedure
    `, [signature]);
}

async function createOrder(index, batchDate, options = {}) {
    const applicantId = `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    const orderId = `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    const batchId = `30000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    const batchCode = `H45TEST${String(index).padStart(2, '0')}`;
    await db.query(`
        INSERT INTO public.pendaftar (id, no_wa, nama_lengkap, nama_leads, status_pendaftaran)
        VALUES ($1, $2, $3, $3, 'Approved')
    `, [applicantId, `08100000${String(index).padStart(4, '0')}`, `Applicant ${index}`]);

    const departureDate = batchDate || null;
    const estimatedDate = departureDate ? null : (options.estimatedDate || addDays(today, 30));
    const status = options.status || (departureDate ? 'CONFIRMED' : 'PLANNED');
    await db.query(`
        INSERT INTO public.kdj_departure_batches (
            id, batch_code, name, departure_month, estimated_departure_date,
            confirmed_departure_date, status, created_by_admin_id, updated_by_admin_id
        )
        VALUES (
            $1, $2, $3,
            date_trunc('month', COALESCE($4::date, $5::date))::date,
            $5::date, $4::date, $6, $7, $7
        )
    `, [
        batchId, batchCode, `H45 Test Batch ${index}`, departureDate,
        estimatedDate, status, adminIds.super
    ]);

    await db.query(`
        INSERT INTO public.kdj_departure_orders (
            id, pendaftar_id, package_id, package_name,
            total_amount_idr, paid_amount_idr, remaining_amount_idr,
            payment_status, is_locked, departure_batch_id
        )
        VALUES ($1, $2, 'SIAP_KULIAH', 'Paket Siap Kuliah',
                10000, 0, 10000, 'UNPAID', false, $3)
    `, [orderId, applicantId, batchId]);

    return { applicantId, orderId, batchId };
}

async function submitProof(order, amount, name) {
    const result = await one(`
        SELECT public.kdj_submit_departure_installment(
            $1::uuid, $2::integer, $3::text, 'proof.pdf',
            'application/pdf', 100::bigint, NULL
        ) AS result
    `, [order.applicantId, amount, `test-proof/${name}.pdf`]);
    return result.result;
}

async function statusFor(orderId) {
    const result = await one(`
        SELECT public.kdj_get_departure_h45_followup_status($1::uuid) AS result
    `, [orderId]);
    return result.result;
}

async function approveException(order, approverId, dueDate, reason) {
    const result = await one(`
        SELECT public.kdj_admin_set_departure_h45_exception(
            $1::uuid, $2::date, $3::text, $4::uuid
        ) AS result
    `, [order.orderId, dueDate, reason, approverId]);
    return result.result;
}

try {
    await db.exec(bootstrap);
    await db.exec(readMigration('20261114000000_kdj_departure_packages_and_installments.sql'));
    await db.exec(readMigration('20261118074116_kdj_departure_batches_v1.sql'));
    await db.exec(readMigration('20261118074256_kdj_departure_batches_service_role_acl_hardening.sql'));
    await db.exec(readMigration('20261227150000_kdj_admin_finance_role_v1.sql'));
    await db.query(`
        INSERT INTO public.admins (id, role, nama_admin)
        VALUES ($1, 'Admin Keuangan', 'Admin Finance')
    `, [adminIds.finance]);
    await db.exec(readMigration('20261227153000_kdj_admin_finance_rpc_gates_v1.sql'));

    const signatures = [
        'public.kdj_get_departure_h45_followup_status(uuid)',
        'public.kdj_submit_departure_installment(uuid,integer,text,text,text,bigint,text)',
        'public.kdj_admin_change_departure_batch_date(uuid,date,text,uuid)',
        'public.kdj_admin_review_departure_installment(uuid,text,uuid,text)'
    ];
    const beforeMeta = {};
    for (const signature of signatures) beforeMeta[signature] = await functionMeta(signature);

    await db.exec(migration);

    for (const signature of signatures) {
        assert.deepEqual(await functionMeta(signature), beforeMeta[signature],
            `Owner, ACL, SECURITY DEFINER and search_path must be preserved: ${signature}`);
    }

    // H-46: partial transfer with Rp500 is accepted (no Rp10,000 minimum).
    const h46Order = await createOrder(1, dateH46);
    const h46 = await statusFor(h46Order.orderId);
    assert.equal(h46.h45_due_date, addDays(dateH46, -45));
    assert.equal(h46.payment_restriction_applies, false);
    const h46Submit = await submitProof(h46Order, 500, 'h46');
    assert.equal(h46Submit.success, true);

    // H-45: on the due date, a partial payment remains allowed.
    const h45Order = await createOrder(2, dateH45);
    const h45 = await statusFor(h45Order.orderId);
    assert.equal(h45.payment_restriction_applies, false);
    const h45Submit = await submitProof(h45Order, 500, 'h45');
    assert.equal(h45Submit.success, true);

    // H-44: partial payment is rejected, while the exact remaining balance passes.
    const h44Order = await createOrder(3, dateH44);
    const h44 = await statusFor(h44Order.orderId);
    assert.equal(h44.payment_restriction_applies, true);
    await expectRpcError(`
        SELECT public.kdj_submit_departure_installment(
            $1::uuid, 500, 'test-proof/h44-partial.pdf', 'proof.pdf',
            'application/pdf', 100, NULL
        )
    `, [h44Order.applicantId], 'H45_FULL_PAYMENT_REQUIRED');
    const h44Full = await submitProof(h44Order, 10000, 'h44-full');
    assert.equal(h44Full.success, true);

    // ESTIMATED/PLANNED dates do not switch on the H-45 payment restriction.
    const estimatedOrder = await createOrder(4, null, { estimatedDate: addDays(today, 40), status: 'PLANNED' });
    const estimatedStatus = await statusFor(estimatedOrder.orderId);
    assert.equal(estimatedStatus.h45_followup_determinable, false);
    assert.equal(estimatedStatus.payment_restriction_applies, false);
    assert.equal((await submitProof(estimatedOrder, 500, 'estimated')).success, true);

    // Admin Keuangan approval binds the exception to the current confirmed date.
    const financeOrder = await createOrder(5, dateH44);
    const financeApproval = await approveException(
        financeOrder, adminIds.finance, addDays(today, 2), 'Persetujuan Finance untuk rencana pelunasan.'
    );
    assert.equal(financeApproval.success, true);
    assert.equal(financeApproval.exception.approved_by_role, 'Admin Keuangan');
    assert.equal(financeApproval.exception.bound_confirmed_departure_date, dateH44);
    const financeStatus = await statusFor(financeOrder.orderId);
    assert.equal(financeStatus.h45_exception_active, true);
    assert.equal(financeStatus.payment_restriction_applies, false);
    assert.equal((await submitProof(financeOrder, 500, 'finance-exception')).success, true);

    // Super Admin can also approve an exception.
    const superOrder = await createOrder(6, dateH44);
    const superApproval = await approveException(
        superOrder, adminIds.super, addDays(today, 2), 'Persetujuan Super Admin untuk exception.'
    );
    assert.equal(superApproval.exception.approved_by_role, 'Super Admin');
    assert.equal((await statusFor(superOrder.orderId)).h45_exception_active, true);

    // Verifikator, Konsultan, and Viewer cannot approve an H-45 exception.
    const deniedOrder = await createOrder(7, dateH44);
    for (const deniedId of [adminIds.verifier, adminIds.consultant, adminIds.viewer]) {
        await expectRpcError(`
            SELECT public.kdj_admin_set_departure_h45_exception(
                $1::uuid, $2::date, 'Role denial test', $3::uuid
            )
        `, [deniedOrder.orderId, addDays(today, 2), deniedId], 'H45_EXCEPTION_ADMIN_ROLE_REQUIRED');
    }

    // Expired exceptions do not authorize a partial payment.
    const expiredOrder = await createOrder(8, dateH44);
    await approveException(expiredOrder, adminIds.finance, today, 'Exception untuk uji kedaluwarsa.');
    await db.query(`
        UPDATE public.kdj_departure_h45_exceptions
        SET exception_due_date = $2::date
        WHERE order_id = $1::uuid AND status = 'ACTIVE'
    `, [expiredOrder.orderId, addDays(today, -1)]);
    const expiredStatus = await statusFor(expiredOrder.orderId);
    assert.equal(expiredStatus.h45_exception_status, 'EXPIRED');
    assert.equal(expiredStatus.h45_exception_active, false);
    assert.equal(expiredStatus.payment_restriction_applies, true);
    await expectRpcError(`
        SELECT public.kdj_submit_departure_installment(
            $1::uuid, 500, 'test-proof/expired-partial.pdf', 'proof.pdf',
            'application/pdf', 100, NULL
        )
    `, [expiredOrder.applicantId], 'H45_FULL_PAYMENT_REQUIRED');

    // Changing the confirmed departure date invalidates an approved exception.
    const dateChangeOrder = await createOrder(9, changeDateA);
    await approveException(dateChangeOrder, adminIds.finance, changeDueDate, 'Exception perlu tinjauan ulang saat tanggal berubah.');
    const changed = await one(`
        SELECT public.kdj_admin_change_departure_batch_date(
            $1::uuid, $2::date, 'Perubahan tanggal final untuk uji H-45.', $3::uuid
        ) AS result
    `, [dateChangeOrder.batchId, changeDateB, adminIds.super]);
    assert.equal(changed.result.changed, true);
    const invalidated = await one(`
        SELECT status, invalidated_at, bound_confirmed_departure_date
        FROM public.kdj_departure_h45_exceptions
        WHERE order_id = $1::uuid
    `, [dateChangeOrder.orderId]);
    assert.equal(invalidated.status, 'INVALIDATED_BY_DATE_CHANGE');
    assert.ok(invalidated.invalidated_at);
    assert.equal(isoDate(new Date(invalidated.bound_confirmed_departure_date)), changeDateA);
    assert.equal((await statusFor(dateChangeOrder.orderId)).h45_exception_status, 'INVALIDATED_BY_DATE_CHANGE');
    const invalidationEvent = await one(`
        SELECT count(*)::integer AS count
        FROM public.kdj_departure_payment_events
        WHERE order_id = $1::uuid
          AND event_type = 'H45_EXCEPTION_INVALIDATED_BY_DATE_CHANGE'
    `, [dateChangeOrder.orderId]);
    assert.equal(invalidationEvent.count, 1);

    // A partial proof submitted on H-45 remains reviewable after the batch moves
    // to H-44 (simulating the next WIB day); the review RPC has no H-45 re-check.
    const timelyOrder = await createOrder(10, dateH45);
    const timely = await submitProof(timelyOrder, 500, 'timely-h45');
    assert.equal(timely.success, true);
    await db.query(`
        UPDATE public.kdj_departure_batches
        SET confirmed_departure_date = $2::date
        WHERE id = $1::uuid
    `, [timelyOrder.batchId, dateH44]);
    const timelyReview = await one(`
        SELECT public.kdj_admin_review_departure_installment(
            $1::uuid, 'APPROVE', $2::uuid, NULL
        ) AS result
    `, [timely.installment.id, adminIds.finance]);
    assert.equal(timelyReview.result.success, true);
    assert.equal(timelyReview.result.action, 'APPROVE');

    // Review RPC remains Finance-enabled from D-01a and unchanged by D-03a2.
    const reviewDefinition = (await one(`
        SELECT pg_catalog.pg_get_functiondef(
            'public.kdj_admin_review_departure_installment(uuid,text,uuid,text)'::regprocedure
        ) AS definition
    `)).definition;
    assert.match(reviewDefinition, /role IN \('Super Admin', 'Admin Keuangan'\)/);
    assert.doesNotMatch(reviewDefinition, /role IN \('Super Admin', 'Admin Verifikator'\)/);

    // Finance cannot change the final departure date; only Super Admin can.
    const financeBatchOrder = await createOrder(11, changeDateA);
    await expectRpcError(`
        SELECT public.kdj_admin_change_departure_batch_date(
            $1::uuid, $2::date, 'Finance harus ditolak.', $3::uuid
        )
    `, [financeBatchOrder.batchId, changeDateB, adminIds.finance], 'DEPARTURE_BATCH_SUPER_ADMIN_REQUIRED');

    // Revoke is available to Finance/Super Admin and writes to the existing event ledger.
    const revokeOrder = await createOrder(12, dateH44);
    await approveException(revokeOrder, adminIds.finance, addDays(today, 2), 'Exception untuk uji revoke.');
    const revoked = await one(`
        SELECT public.kdj_admin_revoke_departure_h45_exception(
            $1::uuid, 'Revoke karena perubahan rencana pembayaran.', $2::uuid
        ) AS result
    `, [revokeOrder.orderId, adminIds.finance]);
    assert.equal(revoked.result.exception.status, 'REVOKED');
    const revokeEvent = await one(`
        SELECT count(*)::integer AS count
        FROM public.kdj_departure_payment_events
        WHERE order_id = $1::uuid AND event_type = 'H45_EXCEPTION_REVOKED'
    `, [revokeOrder.orderId]);
    assert.equal(revokeEvent.count, 1);

    console.log('[PASS] H-46/H-45 allow any positive installment; Rp500 is accepted without a Rp10,000 minimum.');
    console.log('[PASS] H-44 requires full settlement unless a valid confirmed-date-bound exception is active.');
    console.log('[PASS] PLANNED/ESTIMATED dates do not activate H-45 payment restrictions.');
    console.log('[PASS] Admin Keuangan and Super Admin can approve; Verifikator, Konsultan, and Viewer are denied.');
    console.log('[PASS] Expired/date-invalidated exceptions stop allowing partial payments and are audit-logged.');
    console.log('[PASS] Timely H-45 proof remains reviewable after crossing into H-44; D-01a Finance review gate is intact.');
    console.log('[PASS] Finance remains unable to change confirmed batch dates; existing payment event ledger is reused.');
    console.log('[PASS] Existing RPC owner, ACL, SECURITY DEFINER and search_path are preserved.');
} finally {
    await db.close();
}
