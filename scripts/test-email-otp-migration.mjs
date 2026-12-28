import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261228180000_kdj_email_otp_v1.sql'),
    'utf8'
);
const db = new PGlite();

const bootstrap = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;

CREATE TABLE public.kdj_auth_throttle_state (
    key_hash text PRIMARY KEY CHECK (key_hash ~ '^[0-9a-f]{64}$'),
    request_window_started_at timestamptz,
    request_count integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
    last_otp_requested_at timestamptz,
    failure_window_started_at timestamptz,
    failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
    locked_until timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);
`;

const digest = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const emailHash = (email) => digest('email:' + email);
const throttleHash = (email) => digest('throttle:' + email);
const otpHash = (email, otp) => digest('otp:' + email + ':' + otp);

async function one(sql, params = []) {
    const result = await db.query(sql, params);
    return result.rows[0] || null;
}

async function requestOtpCorrectSignature(email, code, { resetCooldown = false } = {}) {
    const eHash = emailHash(email);
    const tHash = throttleHash(email);
    if (resetCooldown) {
        await db.query(
            `UPDATE public.kdj_auth_throttle_state
             SET last_otp_requested_at = now() - interval '61 seconds'
             WHERE key_hash = $1`,
            [tHash]
        );
    }
    const row = await one(
        `SELECT public.kdj_email_otp_request_atomic($1, $2, $3, now() + interval '5 minutes', $4) AS result`,
        [email, eHash, otpHash(email, code), tHash]
    );
    return { result: row.result, eHash, tHash };
}

async function verifyOtp(eHash, tHash, suppliedHash) {
    const row = await one(
        `SELECT public.kdj_email_otp_verify_atomic($1, $2, $3, 5, 10) AS result`,
        [eHash, suppliedHash, tHash]
    );
    return row.result;
}

try {
    await db.exec(bootstrap);
    await db.exec(migration);

    const rls = await one(`
        SELECT relrowsecurity
        FROM pg_catalog.pg_class
        WHERE oid = 'public.kdj_email_otp_auth'::regclass
    `);
    assert.equal(rls.relrowsecurity, true, 'Email OTP table must have RLS enabled.');

    const tableAccess = await one(`
        SELECT
          has_table_privilege('anon', 'public.kdj_email_otp_auth', 'SELECT') AS anon_select,
          has_table_privilege('anon', 'public.kdj_email_otp_auth', 'INSERT') AS anon_insert,
          has_table_privilege('authenticated', 'public.kdj_email_otp_auth', 'SELECT') AS auth_select,
          has_table_privilege('authenticated', 'public.kdj_email_otp_auth', 'INSERT') AS auth_insert,
          EXISTS (
            SELECT 1
            FROM pg_catalog.pg_class c
            CROSS JOIN LATERAL pg_catalog.aclexplode(
              COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))
            ) a
            WHERE c.oid = 'public.kdj_email_otp_auth'::regclass
              AND a.grantee = 0
              AND a.privilege_type IN ('SELECT', 'INSERT')
          ) AS public_select_insert
    `);
    for (const key of ['anon_select', 'anon_insert', 'auth_select', 'auth_insert', 'public_select_insert']) {
        assert.equal(tableAccess[key], false, `Unexpected table privilege: ${key}`);
    }

    const functionSignatures = [
        'public.kdj_constant_time_eq_text(text,text)',
        'public.kdj_email_otp_request_atomic(text,text,text,timestamptz,text)',
        'public.kdj_email_otp_invalidate(uuid)',
        'public.kdj_email_otp_verify_atomic(text,text,text,integer,integer)'
    ];
    for (const signature of functionSignatures) {
        const access = await one(`
            SELECT
              has_function_privilege('anon', $1, 'EXECUTE') AS anon_execute,
              has_function_privilege('authenticated', $1, 'EXECUTE') AS auth_execute,
              EXISTS (
                SELECT 1
                FROM pg_catalog.pg_proc p
                CROSS JOIN LATERAL pg_catalog.aclexplode(
                  COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))
                ) a
                WHERE p.oid = $1::regprocedure
                  AND a.grantee = 0
                  AND a.privilege_type = 'EXECUTE'
              ) AS public_execute
        `, [signature]);
        assert.equal(access.anon_execute, false, `anon can execute ${signature}`);
        assert.equal(access.auth_execute, false, `authenticated can execute ${signature}`);
        assert.equal(access.public_execute, false, `PUBLIC can execute ${signature}`);
    }

    const helperChecks = [
        ['same', 'same', true],
        ['a' + 'b'.repeat(63), 'x' + 'b'.repeat(63), false],
        ['a'.repeat(63) + 'b', 'a'.repeat(63) + 'x', false],
        ['abc', 'abcd', false]
    ];
    for (const [left, right, expected] of helperChecks) {
        const row = await one(
            'SELECT public.kdj_constant_time_eq_text($1, $2) AS equal',
            [left, right]
        );
        assert.equal(row.equal, expected, 'Constant-time hex comparison mismatch.');
    }

    const cooldown = await requestOtpCorrectSignature('cooldown@example.com', '123456');
    assert.equal(cooldown.result.allowed, true);
    const cooldownRetry = await requestOtpCorrectSignature('cooldown@example.com', '654321');
    assert.equal(cooldownRetry.result.allowed, false);
    assert.equal(cooldownRetry.result.reason, 'COOLDOWN');
    assert.ok(Number(cooldownRetry.result.retry_after_seconds) > 0);

    const firstRow = await one(
        `SELECT email, otp_hash, is_used
         FROM public.kdj_email_otp_auth
         WHERE email_hash = $1 ORDER BY created_at DESC LIMIT 1`,
        [cooldown.eHash]
    );
    assert.equal(firstRow.otp_hash, otpHash('cooldown@example.com', '123456'));
    assert.match(firstRow.otp_hash, /^[0-9a-f]{64}$/);
    assert.notEqual(firstRow.otp_hash, '123456');
    assert.equal(firstRow.is_used, false);

    const resendEmail = 'resend@example.com';
    const resendFirst = await requestOtpCorrectSignature(resendEmail, '111111');
    assert.equal(resendFirst.result.allowed, true);
    const resendSecond = await requestOtpCorrectSignature(resendEmail, '222222', { resetCooldown: true });
    assert.equal(resendSecond.result.allowed, true);
    const resendRows = await db.query(
        `SELECT otp_hash, is_used, invalidated_at
         FROM public.kdj_email_otp_auth
         WHERE email_hash = $1 ORDER BY created_at ASC, id ASC`,
        [resendFirst.eHash]
    );
    assert.equal(resendRows.rows.length, 2);
    assert.equal(resendRows.rows[0].is_used, true, 'Resend must invalidate the prior active OTP.');
    assert.ok(resendRows.rows[0].invalidated_at);
    assert.equal(resendRows.rows[1].is_used, false);

    const smtpFailureEmail = 'smtp-failure@example.com';
    const smtpFailureIssue = await requestOtpCorrectSignature(smtpFailureEmail, '333333');
    const invalidated = await one(
        'SELECT public.kdj_email_otp_invalidate($1) AS result',
        [smtpFailureIssue.result.otp_id]
    );
    assert.equal(invalidated.result.invalidated, true, 'Manual SMTP-failure invalidation must succeed.');
    const invalidatedRow = await one(
        'SELECT is_used, invalidated_at FROM public.kdj_email_otp_auth WHERE id = $1',
        [smtpFailureIssue.result.otp_id]
    );
    assert.equal(invalidatedRow.is_used, true);
    assert.ok(invalidatedRow.invalidated_at);

    const singleUseEmail = 'single-use@example.com';
    const singleUse = await requestOtpCorrectSignature(singleUseEmail, '444444');
    const validVerify = await verifyOtp(
        singleUse.eHash,
        singleUse.tHash,
        otpHash(singleUseEmail, '444444')
    );
    assert.equal(validVerify.success, true);
    assert.equal(validVerify.ok, true);
    const replayVerify = await verifyOtp(
        singleUse.eHash,
        singleUse.tHash,
        otpHash(singleUseEmail, '444444')
    );
    assert.equal(replayVerify.success, false, 'A consumed OTP must not be replayable.');

    const quotaEmail = 'quota@example.com';
    const quotaFirst = await requestOtpCorrectSignature(quotaEmail, '100001');
    assert.equal(quotaFirst.result.allowed, true);
    for (let index = 2; index <= 4; index += 1) {
        const next = await requestOtpCorrectSignature(quotaEmail, String(100000 + index), { resetCooldown: true });
        assert.equal(next.result.allowed, true, `Request ${index} should be within the 4/10m quota.`);
    }
    const quotaDenied = await requestOtpCorrectSignature(quotaEmail, '100005', { resetCooldown: true });
    assert.equal(quotaDenied.result.allowed, false);
    assert.equal(quotaDenied.result.reason, 'RATE_LIMITED');
    assert.ok(Number(quotaDenied.result.retry_after_seconds) > 0);

    const lockEmail = 'lockout@example.com';
    const lockIssue = await requestOtpCorrectSignature(lockEmail, '555555');
    for (let attempt = 1; attempt <= 5; attempt += 1) {
        const failed = await verifyOtp(
            lockIssue.eHash,
            lockIssue.tHash,
            otpHash(lockEmail, '00000' + attempt)
        );
        if (attempt < 5) {
            assert.equal(failed.success, false);
            assert.equal(failed.status, 400);
        } else {
            assert.equal(failed.success, false);
            assert.equal(failed.status, 429);
            assert.equal(failed.reason, 'LOCKED');
            assert.ok(Number(failed.retry_after_seconds) >= 1);
        }
    }
    const lockedState = await one(
        'SELECT failure_count, locked_until FROM public.kdj_auth_throttle_state WHERE key_hash = $1',
        [lockIssue.tHash]
    );
    assert.equal(lockedState.failure_count, 5);
    assert.ok(lockedState.locked_until);
    const lockedOtp = await one(
        'SELECT attempts, is_used FROM public.kdj_email_otp_auth WHERE email_hash = $1',
        [lockIssue.eHash]
    );
    assert.equal(lockedOtp.attempts, 5);
    assert.equal(lockedOtp.is_used, true);

    console.log('[PASS] Email OTP RLS and table/RPC ACLs are fail-closed for PUBLIC, anon and authenticated.');
    console.log('[PASS] OTP data contains only a 64-character lowercase SHA-256/HMAC-shaped hash.');
    console.log('[PASS] Constant-time comparison handles equal, first/last-byte mismatch and unequal length.');
    console.log('[PASS] Database enforces 60-second cooldown, four requests per ten minutes, and resend invalidation.');
    console.log('[PASS] Manual invalidation, single-use verification, and five-attempt/ten-minute lockout work.');
    console.log('\n=== EMAIL OTP MIGRATION TESTS PASSED ===');
} finally {
    await db.close();
}
