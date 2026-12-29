import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261229140000_kdj_financial_document_email_dispatch_v1.sql'),
    'utf8'
);
const db = new PGlite();
const q = (sql, params = []) => db.query(sql, params);
const rows = async (sql, params = []) => (await q(sql, params)).rows;
const scalar = async (sql, params = []) => (await rows(sql, params))[0]?.value;
const expectDenied = async (promise) => assert.rejects(promise, (error) => error.code === '42501');

const actor = '10000000-0000-4000-8000-000000000001';
const financeAdmin = '10000000-0000-4000-8000-000000000002';
const inactiveAdmin = '10000000-0000-4000-8000-000000000003';
const applicantWithEmail = '20000000-0000-4000-8000-000000000001';
const applicantNoEmail = '20000000-0000-4000-8000-000000000002';
const ids = {
    ready: '30000000-0000-4000-8000-000000000001',
    paid: '30000000-0000-4000-8000-000000000002',
    unrendered: '30000000-0000-4000-8000-000000000003',
    missingEmail: '30000000-0000-4000-8000-000000000004',
    superseded: '30000000-0000-4000-8000-000000000005',
    voided: '30000000-0000-4000-8000-000000000006',
    whatsappFailed: '30000000-0000-4000-8000-000000000007',
    unknown: '30000000-0000-4000-8000-000000000008'
};
const digest = 'a'.repeat(64);

try {
    await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        CREATE ROLE service_role;
        CREATE TABLE public.admins (
            id uuid PRIMARY KEY,
            role text NOT NULL,
            is_active boolean NOT NULL DEFAULT true,
            disabled_at timestamptz
        );
        CREATE TABLE public.pendaftar (
            id uuid PRIMARY KEY,
            email text
        );
        CREATE TABLE public.kdj_financial_documents (
            id uuid PRIMARY KEY,
            pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
            document_type text NOT NULL,
            document_number text NOT NULL,
            status text NOT NULL,
            issued_at timestamptz NOT NULL,
            storage_bucket text NOT NULL,
            storage_path text,
            sha256 text,
            rendered_at timestamptz
        );
        CREATE TABLE public.kdj_financial_document_outbox (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            document_id uuid NOT NULL,
            status text NOT NULL
        );
    `);

    await q(
        `INSERT INTO public.admins (id, role, is_active, disabled_at)
         VALUES ($1, 'Super Admin', true, NULL),
                ($2, 'Admin Keuangan', true, NULL),
                ($3, 'Super Admin', false, NULL)`,
        [actor, financeAdmin, inactiveAdmin]
    );
    await q(
        'INSERT INTO public.pendaftar (id,email) VALUES ($1,$2),($3,NULL)',
        [applicantWithEmail, 'recipient@example.test', applicantNoEmail]
    );

    const fixtures = [
        [ids.ready, applicantWithEmail, 'INVOICE', 'INV-TEST-READY', 'ISSUED', 'ready.pdf', digest, '2026-12-01T00:00:00Z'],
        [ids.paid, applicantWithEmail, 'RECEIPT', 'KWT-TEST-PAID', 'PAID', 'paid.pdf', digest, '2026-12-02T00:00:00Z'],
        [ids.unrendered, applicantWithEmail, 'INVOICE', 'INV-TEST-UNRENDERED', 'ISSUED', null, null, null],
        [ids.missingEmail, applicantNoEmail, 'RECEIPT', 'KWT-TEST-NOEMAIL', 'ISSUED', 'no-email.pdf', digest, '2026-12-03T00:00:00Z'],
        [ids.superseded, applicantWithEmail, 'INVOICE', 'INV-TEST-SUPERSEDED', 'SUPERSEDED', null, null, null],
        [ids.voided, applicantWithEmail, 'INVOICE', 'INV-TEST-VOID', 'VOID', null, null, null],
        [ids.whatsappFailed, applicantWithEmail, 'RECEIPT', 'KWT-TEST-WA-FAILED', 'ISSUED', 'wa-failed.pdf', digest, '2026-12-04T00:00:00Z'],
        [ids.unknown, applicantWithEmail, 'INVOICE', 'INV-TEST-UNKNOWN', 'ISSUED', 'unknown.pdf', digest, '2026-12-05T00:00:00Z']
    ];

    for (const [id, pendaftarId, type, number, status, file, sha, renderedAt] of fixtures) {
        await q(
            `INSERT INTO public.kdj_financial_documents
             (id,pendaftar_id,document_type,document_number,status,issued_at,
              storage_bucket,storage_path,sha256,rendered_at)
             VALUES ($1,$2,$3,$4,$5,'2026-11-01T00:00:00Z',
                     'kdj-financial-documents',$6,$7,$8)`,
            [id, pendaftarId, type, number, status, file ? 'test/' + file : null, sha, renderedAt]
        );
    }
    await q(
        `INSERT INTO public.kdj_financial_document_outbox(document_id,status)
         VALUES ($1,'FAILED')`,
        [ids.whatsappFailed]
    );

    await db.exec(migration);

    const overview = (await rows(
        'SELECT public.kdj_admin_get_financial_document_email_dispatch($1) AS value',
        [actor]
    ))[0].value;
    assert.deepEqual(overview.summary, {
        ready_to_send: 3,
        email_missing: 1,
        not_rendered: 1,
        sent: 0,
        excluded: 3
    });
    assert.equal(overview.items.length, 8);
    assert.equal(JSON.stringify(overview).includes('@'), false, 'Overview must never return recipient email');
    assert.ok(overview.items.some((item) =>
        item.document_id === ids.missingEmail
        && item.has_email === false
        && item.last_error_code === 'RECIPIENT_EMAIL_MISSING'
    ));

    await expectDenied(q(
        'SELECT public.kdj_admin_get_financial_document_email_dispatch($1)',
        [financeAdmin]
    ));
    await expectDenied(q(
        'SELECT public.kdj_admin_get_financial_document_email_dispatch($1)',
        [inactiveAdmin]
    ));

    const claim = async (id) => {
        const result = await rows(
            'SELECT public.kdj_admin_claim_financial_document_email_dispatch($1, ARRAY[$2]::uuid[], 1) AS value',
            [actor, id]
        );
        return result[0].value.results[0];
    };

    const missing = await claim(ids.missingEmail);
    assert.equal(missing.claimed, false);
    assert.equal(missing.error_code, 'RECIPIENT_EMAIL_MISSING');
    const missingQueue = (await rows(
        'SELECT status, attempts, last_error_code, claim_token, lease_until FROM public.kdj_financial_document_email_outbox WHERE document_id=$1',
        [ids.missingEmail]
    ))[0];
    assert.deepEqual(missingQueue, {
        status: 'PENDING',
        attempts: 0,
        last_error_code: 'RECIPIENT_EMAIL_MISSING',
        claim_token: null,
        lease_until: null
    });

    await q('UPDATE public.pendaftar SET email=$1 WHERE id=$2', ['student@example.test', applicantNoEmail]);
    const refreshedAfterEmailLink = (await rows(
        'SELECT public.kdj_admin_get_financial_document_email_dispatch($1) AS value',
        [actor]
    ))[0].value;
    assert.equal(refreshedAfterEmailLink.summary.ready_to_send, 4);
    assert.equal(refreshedAfterEmailLink.summary.email_missing, 0);
    assert.ok(refreshedAfterEmailLink.items.some((item) =>
        item.document_id === ids.missingEmail
        && item.has_email === true
        && item.last_error_code === null
    ));

    const unrendered = await claim(ids.unrendered);
    assert.equal(unrendered.claimed, false);
    assert.equal(unrendered.error_code, 'ARTIFACT_NOT_RENDERED');
    const unrenderedQueue = (await rows(
        'SELECT status, attempts, last_error_code FROM public.kdj_financial_document_email_outbox WHERE document_id=$1',
        [ids.unrendered]
    ))[0];
    assert.deepEqual(unrenderedQueue, {
        status: 'PENDING',
        attempts: 0,
        last_error_code: 'ARTIFACT_NOT_RENDERED'
    });

    assert.equal((await claim(ids.superseded)).error_code, 'SUPERSEDED_DOCUMENT');
    assert.equal((await claim(ids.voided)).error_code, 'DOCUMENT_NOT_DELIVERABLE');
    assert.equal((await claim(ids.whatsappFailed)).error_code, 'OUTBOX_FAILED');

    const first = await claim(ids.ready);
    assert.equal(first.claimed, true);
    assert.equal(first.recipient_email, 'recipient@example.test');
    assert.equal(first.storage_bucket, 'kdj-financial-documents');
    const claimRow = (await rows(
        'SELECT status, channel, attempts, claim_token, lease_until FROM public.kdj_financial_document_email_outbox WHERE document_id=$1',
        [ids.ready]
    ))[0];
    assert.equal(claimRow.status, 'PROCESSING');
    assert.equal(claimRow.channel, 'EMAIL');
    assert.equal(claimRow.attempts, 1);
    assert.ok(claimRow.claim_token);

    const doubleClaim = await claim(ids.ready);
    assert.equal(doubleClaim.claimed, false);
    assert.equal(doubleClaim.error_code, 'DISPATCH_ALREADY_CLAIMED');
    assert.equal(await scalar(
        'SELECT attempts AS value FROM public.kdj_financial_document_email_outbox WHERE document_id=$1',
        [ids.ready]
    ), 1);

    const authorized = (await rows(
        'SELECT public.kdj_admin_authorize_financial_document_email_dispatch($1,$2,$3) AS value',
        [actor, ids.ready, first.claim_token]
    ))[0].value;
    assert.equal(authorized.authorized, true);
    assert.equal(authorized.recipient_email, 'recipient@example.test');

    const sent = (await rows(
        "SELECT public.kdj_admin_finish_financial_document_email_dispatch($1,$2,$3,'SENT',NULL) AS value",
        [actor, ids.ready, first.claim_token]
    ))[0].value;
    assert.equal(sent.status, 'SENT');
    assert.equal(sent.channel, 'EMAIL');
    const sentRow = (await rows(
        'SELECT status, channel, attempts, sent_at, claim_token, lease_until FROM public.kdj_financial_document_email_outbox WHERE document_id=$1',
        [ids.ready]
    ))[0];
    assert.equal(sentRow.status, 'SENT');
    assert.equal(sentRow.channel, 'EMAIL');
    assert.equal(sentRow.attempts, 1);
    assert.ok(sentRow.sent_at);
    assert.equal(sentRow.claim_token, null);
    assert.equal((await claim(ids.ready)).error_code, 'ALREADY_SENT');

    const secondClaim = await claim(ids.paid);
    assert.equal(secondClaim.claimed, true);
    const released = (await rows(
        "SELECT public.kdj_admin_finish_financial_document_email_dispatch($1,$2,$3,'RETRY','SMTP_SEND_FAILED') AS value",
        [actor, ids.paid, secondClaim.claim_token]
    ))[0].value;
    assert.equal(released.status, 'PENDING');
    const releasedRow = (await rows(
        'SELECT status, attempts, last_error_code, claim_token, lease_until FROM public.kdj_financial_document_email_outbox WHERE document_id=$1',
        [ids.paid]
    ))[0];
    assert.deepEqual(releasedRow, {
        status: 'PENDING',
        attempts: 1,
        last_error_code: 'SMTP_SEND_FAILED',
        claim_token: null,
        lease_until: null
    });

    const unknownClaim = await claim(ids.unknown);
    assert.equal(unknownClaim.claimed, true);
    const uncertain = (await rows(
        "SELECT public.kdj_admin_finish_financial_document_email_dispatch($1,$2,$3,'UNKNOWN','SMTP_SEND_FAILED') AS value",
        [actor, ids.unknown, unknownClaim.claim_token]
    ))[0].value;
    assert.equal(uncertain.status, 'UNKNOWN');
    const unknownRow = (await rows(
        'SELECT status, attempts, last_error_code, claim_token, lease_until FROM public.kdj_financial_document_email_outbox WHERE document_id=$1',
        [ids.unknown]
    ))[0];
    assert.deepEqual(unknownRow, {
        status: 'UNKNOWN',
        attempts: 1,
        last_error_code: 'SMTP_SEND_FAILED',
        claim_token: null,
        lease_until: null
    });
    assert.equal((await claim(ids.unknown)).error_code, 'DELIVERY_OUTCOME_UNKNOWN');

    const checksumClaim = await claim(ids.paid);
    assert.equal(checksumClaim.claimed, true);
    const checksumFailed = (await rows(
        "SELECT public.kdj_admin_finish_financial_document_email_dispatch($1,$2,$3,'FAILED','ARTIFACT_CHECKSUM_MISMATCH') AS value",
        [actor, ids.paid, checksumClaim.claim_token]
    ))[0].value;
    assert.equal(checksumFailed.status, 'FAILED');
    const failedRow = (await rows(
        'SELECT status, attempts, last_error_code, claim_token, lease_until FROM public.kdj_financial_document_email_outbox WHERE document_id=$1',
        [ids.paid]
    ))[0];
    assert.deepEqual(failedRow, {
        status: 'FAILED',
        attempts: 2,
        last_error_code: 'ARTIFACT_CHECKSUM_MISMATCH',
        claim_token: null,
        lease_until: null
    });
    assert.equal((await claim(ids.paid)).claimed, false);

    await expectDenied(q(
        "SELECT public.kdj_admin_finish_financial_document_email_dispatch($1,$2,$3,'SENT',NULL)",
        [financeAdmin, ids.ready, first.claim_token]
    ));

    const audit = await rows(
        'SELECT event_type, error_code, metadata::text AS metadata FROM public.kdj_financial_document_email_dispatch_events'
    );
    assert.ok(audit.some((event) => event.event_type === 'SENT'));
    assert.ok(audit.some((event) => event.error_code === 'RECIPIENT_EMAIL_MISSING'));
    assert.equal(audit.some((event) => event.metadata.includes('@')), false, 'Audit must not store recipient email');

    const privileges = await rows(
        `SELECT p.proname, p.prosecdef, p.proconfig,
                has_function_privilege('service_role',p.oid,'EXECUTE') AS service_exec,
                has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec,
                has_function_privilege('authenticated',p.oid,'EXECUTE') AS auth_exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
         WHERE n.nspname='public'
           AND p.proname=ANY($1::text[])`,
        [[
            'kdj_admin_get_financial_document_email_dispatch',
            'kdj_admin_claim_financial_document_email_dispatch',
            'kdj_admin_authorize_financial_document_email_dispatch',
            'kdj_admin_finish_financial_document_email_dispatch'
        ]]
    );
    assert.equal(privileges.length, 4);
    for (const fn of privileges) {
        assert.equal(fn.prosecdef, true);
        assert.ok((fn.proconfig || []).includes('search_path=""'));
        assert.equal(fn.service_exec, true);
        assert.equal(fn.anon_exec, false);
        assert.equal(fn.auth_exec, false);
    }

    await assert.rejects(
        q("UPDATE public.kdj_financial_document_email_dispatch_events SET metadata = '{}'::jsonb"),
        (error) => error.code === '55000'
    );
    await assert.rejects(
        q('DELETE FROM public.kdj_financial_document_email_dispatch_events'),
        (error) => error.code === '55000'
    );

    const directTablePrivileges = await rows(
        `SELECT
            has_table_privilege('service_role','public.kdj_financial_document_email_outbox','SELECT') AS outbox_select,
            has_table_privilege('service_role','public.kdj_financial_document_email_outbox','INSERT') AS outbox_insert,
            has_table_privilege('service_role','public.kdj_financial_document_email_outbox','UPDATE') AS outbox_update,
            has_table_privilege('service_role','public.kdj_financial_document_email_outbox','DELETE') AS outbox_delete,
            has_table_privilege('service_role','public.kdj_financial_document_email_dispatch_events','SELECT') AS audit_select,
            has_table_privilege('service_role','public.kdj_financial_document_email_dispatch_events','INSERT') AS audit_insert,
            has_table_privilege('service_role','public.kdj_financial_document_email_dispatch_events','UPDATE') AS audit_update,
            has_table_privilege('service_role','public.kdj_financial_document_email_dispatch_events','DELETE') AS audit_delete`
    );
    assert.deepEqual(directTablePrivileges[0], {
        outbox_select: false,
        outbox_insert: false,
        outbox_update: false,
        outbox_delete: false,
        audit_select: false,
        audit_insert: false,
        audit_update: false,
        audit_delete: false
    });

    const columns = await rows(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema='public' AND table_name='kdj_financial_document_email_outbox'`
    );
    assert.equal(columns.some((row) => row.column_name === 'recipient_email'), false);

    console.log('[PASS] Email outbox is isolated from WhatsApp and stores no recipient address.');
    console.log('[PASS] Active Super Admin RBAC, private SECURITY DEFINER RPCs, and channel=EMAIL.');
    console.log('[PASS] SUPERSEDED/VOID/FAILED, unrendered, missing-email and double-claim guards.');
    console.log('[PASS] Missing email does not increment attempts; SMTP failure releases the lease safely.');
    console.log('[PASS] Successful completion marks SENT; checksum mismatch is terminal and audited safely.');
} finally {
    await db.close();
}
