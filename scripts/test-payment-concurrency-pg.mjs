import assert from 'node:assert/strict';

const enabled = process.env.KDJ_RUN_PAYMENT_CONCURRENCY === '1';
if (!enabled) {
    console.log('SKIP: set KDJ_RUN_PAYMENT_CONCURRENCY=1 and the dedicated D-07 staging fixture variables to opt in.');
    process.exit(0);
}

const databaseUrl = process.env.KDJ_STAGING_DATABASE_URL;
const mutationAck = process.env.KDJ_TEST_CONFIRM_MUTATION;
const required = [
    'KDJ_TEST_ADMIN_ID',
    'KDJ_TEST_VERIFY_ORDER_ID',
    'KDJ_TEST_VERIFY_INSTALLMENT_ID',
    'KDJ_TEST_LOCK_ORDER_ID',
    'KDJ_TEST_LOCK_INSTALLMENT_ID',
    'KDJ_TEST_TARGET_PACKAGE_ID',
    'KDJ_TEST_EXPECTED_PACKAGE_ID',
    'KDJ_TEST_EXPECTED_TOTAL_AMOUNT_IDR',
    'KDJ_TEST_REFUND_REVIEW_ORDER_ID',
    'KDJ_TEST_REFUND_REVIEW_INSTALLMENT_ID',
    'KDJ_TEST_REFUND_SUBMIT_ORDER_ID',
    'KDJ_TEST_REFUND_CHANGE_ORDER_ID',
    'KDJ_TEST_REFUND_CHANGE_TARGET_PACKAGE_ID'
];
const missing = required.filter((name) => !process.env[name]);
if (!databaseUrl || missing.length > 0) {
    throw new Error(
        'Missing dedicated Staging fixture configuration. Required: KDJ_STAGING_DATABASE_URL, ' +
        required.join(', ')
    );
}
if (mutationAck !== 'I_ACCEPT_DEDICATED_STAGING_TEST_WRITES') {
    throw new Error(
        'This test performs real payment-review RPC writes on dedicated Staging fixtures. ' +
        'Set KDJ_TEST_CONFIRM_MUTATION=I_ACCEPT_DEDICATED_STAGING_TEST_WRITES only after preparing disposable test orders/installments.'
    );
}

let Client;
try {
    ({ Client } = await import('pg'));
} catch {
    throw new Error(
        'Optional PostgreSQL driver "pg" is not installed. Install it locally with npm install --save-dev pg before the D-07 Staging run.'
    );
}

const adminId = process.env.KDJ_TEST_ADMIN_ID;
const verifyOrderId = process.env.KDJ_TEST_VERIFY_ORDER_ID;
const verifyInstallmentId = process.env.KDJ_TEST_VERIFY_INSTALLMENT_ID;
const lockOrderId = process.env.KDJ_TEST_LOCK_ORDER_ID;
const lockInstallmentId = process.env.KDJ_TEST_LOCK_INSTALLMENT_ID;
const targetPackageId = process.env.KDJ_TEST_TARGET_PACKAGE_ID;
const expectedPackageId = process.env.KDJ_TEST_EXPECTED_PACKAGE_ID;
const expectedTotal = Number(process.env.KDJ_TEST_EXPECTED_TOTAL_AMOUNT_IDR);
const refundReviewOrderId = process.env.KDJ_TEST_REFUND_REVIEW_ORDER_ID;
const refundReviewInstallmentId = process.env.KDJ_TEST_REFUND_REVIEW_INSTALLMENT_ID;
const refundSubmitOrderId = process.env.KDJ_TEST_REFUND_SUBMIT_ORDER_ID;
const refundChangeOrderId = process.env.KDJ_TEST_REFUND_CHANGE_ORDER_ID;
const refundChangeTargetPackageId = process.env.KDJ_TEST_REFUND_CHANGE_TARGET_PACKAGE_ID;

assert.ok(Number.isSafeInteger(expectedTotal) && expectedTotal > 0,
    'KDJ_TEST_EXPECTED_TOTAL_AMOUNT_IDR must be a positive integer.');

const clients = [
    new Client({ connectionString: databaseUrl }),
    new Client({ connectionString: databaseUrl })
];
const [clientA, clientB] = clients;

async function waitForLockWait(client, backendPid, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const result = await client.query(
            'SELECT wait_event_type FROM pg_catalog.pg_stat_activity WHERE pid = $1',
            [backendPid]
        );
        if (result.rows[0]?.wait_event_type === 'Lock') return true;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
}

async function getStatus(client, installmentId) {
    const result = await client.query(
        'SELECT status FROM public.kdj_departure_installments WHERE id = $1::uuid',
        [installmentId]
    );
    return result.rows[0]?.status || null;
}

async function runReviewRace() {
    const aPid = (await clientA.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const bPid = (await clientB.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    assert.notEqual(aPid, bPid, 'The race must use two distinct PostgreSQL backends.');

    const initialStatus = await getStatus(clientA, verifyInstallmentId);
    assert.equal(initialStatus, 'PENDING_VERIFICATION',
        'The disposable double-review fixture must begin as PENDING_VERIFICATION.');

    const results = await Promise.allSettled([
        clientA.query(
            "SELECT public.kdj_admin_review_departure_installment($1::uuid, 'APPROVE', $2::uuid, NULL) AS result",
            [verifyInstallmentId, adminId]
        ),
        clientB.query(
            "SELECT public.kdj_admin_review_departure_installment($1::uuid, 'APPROVE', $2::uuid, NULL) AS result",
            [verifyInstallmentId, adminId]
        )
    ]);

    const successes = results.filter((result) => result.status === 'fulfilled');
    const failures = results.filter((result) => result.status === 'rejected');
    assert.equal(successes.length, 1,
        'Exactly one of two concurrent approval RPC calls must succeed.');
    assert.equal(failures.length, 1,
        'The second concurrent approval must re-read the installment state and fail.');

    const failureMessage = String(failures[0].reason?.message || '');
    assert.match(failureMessage, /INSTALLMENT_ALREADY_REVIEWED|PENDING_VERIFICATION|22023/i);

    const finalStatus = await getStatus(clientA, verifyInstallmentId);
    assert.equal(finalStatus, 'VERIFIED');

    const verifiedEvents = await clientA.query(
        "SELECT count(*)::integer AS count FROM public.kdj_departure_payment_events WHERE installment_id = $1::uuid AND event_type = 'INSTALLMENT_VERIFIED'",
        [verifyInstallmentId]
    );
    assert.equal(verifiedEvents.rows[0].count, 1,
        'Concurrent approval may append exactly one verified-payment event.');

    const receipts = await clientA.query(
        "SELECT count(*)::integer AS count FROM public.kdj_financial_documents WHERE departure_order_id = $1::uuid AND document_type = 'RECEIPT' AND source_key = 'DEPARTURE:' || $1::text || ':INSTALLMENT_RECEIPT:' || $2::text",
        [verifyOrderId, verifyInstallmentId]
    );
    assert.equal(receipts.rows[0].count, 1,
        'The installment race must not generate duplicate receipt documents.');
    console.log('[PASS] true two-backend double-review race: one approval, one stale rejection, one verified event and one receipt.');
}

async function runOrderInstallmentLockInversionRace() {
    const bPid = (await clientB.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    assert.equal(await getStatus(clientA, lockInstallmentId), 'PENDING_VERIFICATION',
        'The lock-order fixture must begin with one pending installment.');

    await clientA.query('BEGIN');
    await clientA.query(
        'SELECT id FROM public.kdj_departure_orders WHERE id = $1::uuid FOR UPDATE',
        [lockOrderId]
    );

    const reviewPromise = clientB.query(
        "SELECT public.kdj_admin_review_departure_installment($1::uuid, 'APPROVE', $2::uuid, NULL) AS result",
        [lockInstallmentId, adminId]
    );

    const reviewIsBlockedOnOrder = await waitForLockWait(clientA, bPid);
    assert.equal(reviewIsBlockedOnOrder, true,
        'The review RPC should hold the installment lock and wait for the test-owned order lock.');

    let manualError = null;
    try {
        await clientA.query(
            'SELECT public.kdj_admin_change_departure_package($1::uuid, $2::text, $3::text, $4::integer, $5::text, $6::uuid)',
            [
                lockOrderId,
                targetPackageId,
                expectedPackageId,
                expectedTotal,
                'D-07 concurrency lock-order test',
                adminId
            ]
        );
    } catch (error) {
        manualError = error;
    }

    assert.ok(manualError, 'Manual package change must reject while an installment is pending review.');
    assert.match(String(manualError.message || ''), /PACKAGE_CHANGE_PENDING_INSTALLMENT_REVIEW/);

    // The RPC's plain MVCC read did not try to lock the pending installment.
    // Roll back the test-owned order lock and allow the review call to complete.
    await clientA.query('ROLLBACK');
    const reviewResult = await reviewPromise;
    assert.ok(reviewResult.rows[0]?.result,
        'Review should proceed after the order lock is released; no deadlock should occur.');
    assert.equal(await getStatus(clientA, lockInstallmentId), 'VERIFIED');
    console.log('[PASS] order/installment lock-order race: manual change rejected without waiting on the installment row; review completed after order unlock.');
}

async function createRefundRequest(client, orderId, idempotencyKey) {
    return client.query(
        "SELECT public.kdj_admin_create_refund_request($1::uuid, 'FULL_PACKAGE', 'KDJ_ERROR', NULL, 0, NULL, $2::text, $3::text, $4::uuid) AS result",
        [orderId, 'D-04a dedicated staging concurrency probe', idempotencyKey, adminId]
    );
}

async function runRefundVersusReviewRace() {
    const installment = await clientA.query(
        'SELECT order_id FROM public.kdj_departure_installments WHERE id = $1::uuid',
        [refundReviewInstallmentId]
    );
    assert.equal(installment.rows[0]?.order_id, refundReviewOrderId,
        'Refund/review fixture installment must belong to the configured order.');
    const bPid = (await clientB.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;

    await clientA.query('BEGIN');
    await clientA.query(
        'SELECT id FROM public.kdj_departure_orders WHERE id = $1::uuid FOR UPDATE',
        [refundReviewOrderId]
    );
    const reviewPromise = clientB.query(
        "SELECT public.kdj_admin_review_departure_installment($1::uuid, 'APPROVE', $2::uuid, NULL) AS result",
        [refundReviewInstallmentId, adminId]
    );
    assert.equal(await waitForLockWait(clientA, bPid), true,
        'Review must hold the installment then wait for the order lock.');
    let refundError = null;
    try {
        await createRefundRequest(clientA, refundReviewOrderId, 'race-refund-review-' + Date.now());
    } catch (error) {
        refundError = error;
    }
    assert.ok(refundError, 'Refund create must reject while the pending installment remains unverified.');
    assert.match(String(refundError.message || ''), /REFUND_PENDING_INSTALLMENT_REVIEW/);
    await clientA.query('ROLLBACK');
    await reviewPromise;
    assert.equal(await getStatus(clientA, refundReviewInstallmentId), 'VERIFIED');
    console.log('[PASS] refund vs review race: refund uses plain MVCC pending check and rejects while review waits on order; no installment/order deadlock.');
}

async function runSubmitVersusRefundRace() {
    const orderResult = await clientA.query(
        'SELECT pendaftar_id, remaining_amount_idr FROM public.kdj_departure_orders WHERE id = $1::uuid',
        [refundSubmitOrderId]
    );
    const order = orderResult.rows[0];
    assert.ok(order?.pendaftar_id, 'Refund/submit fixture order must exist.');
    const paid = await clientA.query(
        "SELECT COALESCE(sum(amount_idr),0)::integer AS verified_paid FROM public.kdj_departure_installments WHERE order_id = $1::uuid AND status = 'VERIFIED'",
        [refundSubmitOrderId]
    );
    assert.ok(Number(paid.rows[0]?.verified_paid) > 0, 'Refund/submit fixture must have verified payment history.');
    assert.ok(Number(order.remaining_amount_idr) > 0, 'Refund/submit fixture must have a positive remaining balance.');

    const bPid = (await clientB.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await clientA.query('BEGIN');
    await createRefundRequest(clientA, refundSubmitOrderId, 'race-refund-submit-' + Date.now());
    const submitPromise = clientB.query(
        'SELECT public.kdj_submit_departure_installment($1::uuid,$2::integer,$3::text,$4::text,$5::text,$6::bigint,$7::text) AS result',
        [
            order.pendaftar_id,
            Number(order.remaining_amount_idr),
            'refund-concurrency/' + refundSubmitOrderId + '/submit-race.pdf',
            'submit-race.pdf',
            'application/pdf',
            128,
            'b'.repeat(64)
        ]
    );
    assert.equal(await waitForLockWait(clientA, bPid), true,
        'Applicant installment submission must wait on refund transaction order lock.');
    await clientA.query('COMMIT');
    const outcome = await Promise.allSettled([submitPromise]);
    assert.equal(outcome[0].status, 'rejected',
        'Installment submission must fail after the active refund request commits.');
    assert.match(String(outcome[0].reason?.message || ''), /ACTIVE_REFUND_REQUEST_BLOCKS_INSTALLMENT/);
    console.log('[PASS] refund vs installment-submit race: submission serializes behind refund and is blocked by active refund state.');
}

async function runChangeVersusRefundRace() {
    const orderResult = await clientA.query(
        'SELECT package_id, total_amount_idr FROM public.kdj_departure_orders WHERE id = $1::uuid',
        [refundChangeOrderId]
    );
    const order = orderResult.rows[0];
    assert.ok(order?.package_id, 'Refund/package-change fixture order must exist.');
    assert.ok(Number(order.total_amount_idr) > 0, 'Refund/package-change fixture total must be positive.');
    const paid = await clientA.query(
        "SELECT COALESCE(sum(amount_idr),0)::integer AS verified_paid FROM public.kdj_departure_installments WHERE order_id = $1::uuid AND status = 'VERIFIED'",
        [refundChangeOrderId]
    );
    assert.ok(Number(paid.rows[0]?.verified_paid) > 0,
        'Refund/package-change fixture must have verified package payments.');

    const bPid = (await clientB.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await clientA.query('BEGIN');
    await createRefundRequest(clientA, refundChangeOrderId, 'race-refund-change-' + Date.now());
    const changePromise = clientB.query(
        'SELECT public.kdj_admin_change_departure_package($1::uuid,$2::text,$3::text,$4::integer,$5::text,$6::uuid) AS result',
        [
            refundChangeOrderId,
            refundChangeTargetPackageId,
            order.package_id,
            Number(order.total_amount_idr),
            'D-04a refund/package-change concurrency probe',
            adminId
        ]
    );
    assert.equal(await waitForLockWait(clientA, bPid), true,
        'Manual package change must wait behind the order lock held by refund creation.');
    await clientA.query('COMMIT');
    const outcome = await Promise.allSettled([changePromise]);
    assert.equal(outcome[0].status, 'rejected',
        'Manual package change must fail after the active refund request commits.');
    assert.match(String(outcome[0].reason?.message || ''), /ACTIVE_REFUND_REQUEST_BLOCKS_PACKAGE_CHANGE/);
    console.log('[PASS] refund vs manual package-change race: change serializes behind refund and is blocked by active refund state.');
}

try {
    await Promise.all(clients.map((client) => client.connect()));
    await runReviewRace();
    await runOrderInstallmentLockInversionRace();
    await runRefundVersusReviewRace();
    await runSubmitVersusRefundRace();
    await runChangeVersusRefundRace();
    console.log('PASS: D-07 and D-04a Staging payment/refund concurrency probes completed using two independent PostgreSQL connections.');
} finally {
    await Promise.all(clients.map(async (client) => {
        try {
            await client.query('ROLLBACK');
        } catch {
            // Ignore "no transaction in progress" on a clean client.
        }
        await client.end().catch(() => {});
    }));
}
