import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationDir = path.join(root, 'supabase', 'migrations');
const h45Source = fs.readFileSync(
    path.join(migrationDir, '20261228103000_kdj_h45_payment_exception_v1.sql'),
    'utf8'
);
const deltaC = fs.readFileSync(
    path.join(migrationDir, '20261228170000_kdj_h45_exception_override_guard_v1.sql'),
    'utf8'
);

function extractFunction(source, name) {
    const start = source.indexOf('CREATE OR REPLACE FUNCTION public.' + name + '(');
    assert.ok(start >= 0, 'D-03a2 source function missing: ' + name);
    const end = source.indexOf('$function$;', start);
    assert.ok(end > start, 'D-03a2 function terminator missing: ' + name);
    return source.slice(start, end + '$function$;'.length);
}

const db = new PGlite({ extensions: { pgcrypto } });
const ids = {
    super: '90000000-0000-4000-8000-000000000001',
    finance: '90000000-0000-4000-8000-000000000002',
    financeDenied: '90000000-0000-4000-8000-000000000003',
    verifier: '90000000-0000-4000-8000-000000000004',
    consultant: '90000000-0000-4000-8000-000000000005',
    viewer: '90000000-0000-4000-8000-000000000006'
};
const orderIds = ["92000000-0000-4000-8000-000000000001","92000000-0000-4000-8000-000000000002","92000000-0000-4000-8000-000000000003","92000000-0000-4000-8000-000000000004","92000000-0000-4000-8000-000000000005","92000000-0000-4000-8000-000000000006","92000000-0000-4000-8000-000000000007"];
const applicantIds = ["93000000-0000-4000-8000-000000000001","93000000-0000-4000-8000-000000000002","93000000-0000-4000-8000-000000000003","93000000-0000-4000-8000-000000000004","93000000-0000-4000-8000-000000000005","93000000-0000-4000-8000-000000000006","93000000-0000-4000-8000-000000000007"];
const batchId = '91000000-0000-4000-8000-000000000001';

async function scalar(sql, params = []) {
    return (await db.query(sql, params)).rows[0];
}

async function expectDenied(sql, params, pattern, label) {
    let caught;
    try {
        await db.query(sql, params);
    } catch (error) {
        caught = error;
    }
    assert.ok(caught, label + ': expected database rejection');
    assert.match(String(caught.message || caught), pattern, label + ': incorrect database rejection');
}

async function setException(orderId, actorId, dueDate = '2099-01-01') {
    return scalar(
        'SELECT public.kdj_admin_set_departure_h45_exception($1::uuid,$2::date,$3::text,$4::uuid) AS result',
        [orderId, dueDate, 'PGlite Delta C approval test', actorId]
    );
}

async function revokeException(orderId, actorId) {
    return scalar(
        'SELECT public.kdj_admin_revoke_departure_h45_exception($1::uuid,$2::text,$3::uuid) AS result',
        [orderId, 'PGlite Delta C revoke test', actorId]
    );
}

try {
    await db.exec(`
        DO $roles$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
        END;
        $roles$;

        CREATE TABLE public.admins (
            id uuid PRIMARY KEY,
            role text NOT NULL,
            is_active boolean NOT NULL DEFAULT true,
            disabled_at timestamptz
        );
        CREATE TABLE public.admin_permission_overrides (
            admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
            permission text NOT NULL,
            is_allowed boolean NOT NULL,
            PRIMARY KEY (admin_id, permission)
        );
        CREATE TABLE public.pendaftar (id uuid PRIMARY KEY);
        CREATE TABLE public.kdj_departure_batches (
            id uuid PRIMARY KEY,
            status text NOT NULL,
            confirmed_departure_date date
        );
        CREATE TABLE public.kdj_departure_orders (
            id uuid PRIMARY KEY,
            pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
            departure_batch_id uuid REFERENCES public.kdj_departure_batches(id) ON DELETE RESTRICT
        );
        CREATE TABLE public.kdj_departure_h45_exceptions (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id) ON DELETE RESTRICT,
            bound_confirmed_departure_date date NOT NULL,
            exception_due_date date NOT NULL,
            reason text NOT NULL,
            approved_by_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
            approved_by_role text NOT NULL,
            approved_at timestamptz NOT NULL DEFAULT now(),
            status text NOT NULL DEFAULT 'ACTIVE',
            revoked_at timestamptz,
            invalidated_at timestamptz,
            created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.kdj_departure_payment_events (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id) ON DELETE RESTRICT,
            installment_id uuid,
            pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT,
            event_type text NOT NULL,
            actor_type text NOT NULL,
            actor_admin_id uuid NOT NULL REFERENCES public.admins(id) ON DELETE RESTRICT,
            h45_exception_id uuid,
            note text,
            created_at timestamptz NOT NULL DEFAULT now()
        );

        INSERT INTO public.admins(id,role,is_active) VALUES
            ('90000000-0000-4000-8000-000000000001','Super Admin',true),
            ('90000000-0000-4000-8000-000000000002','Admin Keuangan',true),
            ('90000000-0000-4000-8000-000000000003','Admin Keuangan',true),
            ('90000000-0000-4000-8000-000000000004','Admin Verifikator',true),
            ('90000000-0000-4000-8000-000000000005','Admin Konsultan',true),
            ('90000000-0000-4000-8000-000000000006','Admin Viewer',true);
        INSERT INTO public.pendaftar(id) VALUES
            ('93000000-0000-4000-8000-000000000001'),
            ('93000000-0000-4000-8000-000000000002'),
            ('93000000-0000-4000-8000-000000000003'),
            ('93000000-0000-4000-8000-000000000004'),
            ('93000000-0000-4000-8000-000000000005'),
            ('93000000-0000-4000-8000-000000000006'),
            ('93000000-0000-4000-8000-000000000007');
        INSERT INTO public.kdj_departure_batches(id,status,confirmed_departure_date)
        VALUES ('91000000-0000-4000-8000-000000000001','CONFIRMED','2100-01-01');
        INSERT INTO public.kdj_departure_orders(id,pendaftar_id,departure_batch_id) VALUES
            ('92000000-0000-4000-8000-000000000001','93000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000001'),
            ('92000000-0000-4000-8000-000000000002','93000000-0000-4000-8000-000000000002','91000000-0000-4000-8000-000000000001'),
            ('92000000-0000-4000-8000-000000000003','93000000-0000-4000-8000-000000000003','91000000-0000-4000-8000-000000000001'),
            ('92000000-0000-4000-8000-000000000004','93000000-0000-4000-8000-000000000004','91000000-0000-4000-8000-000000000001'),
            ('92000000-0000-4000-8000-000000000005','93000000-0000-4000-8000-000000000005','91000000-0000-4000-8000-000000000001'),
            ('92000000-0000-4000-8000-000000000006','93000000-0000-4000-8000-000000000006','91000000-0000-4000-8000-000000000001'),
            ('92000000-0000-4000-8000-000000000007','93000000-0000-4000-8000-000000000007','91000000-0000-4000-8000-000000000001');
    `);

    await db.exec(extractFunction(h45Source, 'kdj_admin_set_departure_h45_exception'));
    await db.exec(extractFunction(h45Source, 'kdj_admin_revoke_departure_h45_exception'));
    await db.exec(`
        REVOKE ALL ON FUNCTION public.kdj_admin_set_departure_h45_exception(uuid,date,text,uuid) FROM PUBLIC, anon, authenticated;
        REVOKE ALL ON FUNCTION public.kdj_admin_revoke_departure_h45_exception(uuid,text,uuid) FROM PUBLIC, anon, authenticated;
        GRANT EXECUTE ON FUNCTION public.kdj_admin_set_departure_h45_exception(uuid,date,text,uuid) TO service_role;
        GRANT EXECUTE ON FUNCTION public.kdj_admin_revoke_departure_h45_exception(uuid,text,uuid) TO service_role;
    `);

    await db.exec(deltaC);

    // Super Admin bypasses per-account overrides, including an explicit deny.
    await db.query(
        "INSERT INTO public.admin_permission_overrides(admin_id,permission,is_allowed) VALUES($1,'pendaftar.finance.h45_exception.approve',false)",
        [ids.super]
    );
    assert.equal((await setException(orderIds[0], ids.super)).result.success, true);
    assert.equal((await revokeException(orderIds[0], ids.super)).result.success, true);

    // Admin Keuangan receives this permission by default; no override row is required.
    assert.equal((await scalar(
        'SELECT pg_catalog.count(*)::integer AS n FROM public.admin_permission_overrides WHERE admin_id=$1',
        [ids.finance]
    )).n, 0);
    assert.equal((await setException(orderIds[1], ids.finance)).result.success, true);
    assert.equal((await revokeException(orderIds[1], ids.finance)).result.success, true);

    // Seed an exception first, then set the explicit deny for the same Finance account.
    await setException(orderIds[3], ids.financeDenied);
    await db.query(
        "INSERT INTO public.admin_permission_overrides(admin_id,permission,is_allowed) VALUES($1,'pendaftar.finance.h45_exception.approve',false)",
        [ids.financeDenied]
    );
    // The deny override blocks both operations at the database RPC boundary.
    await expectDenied(
        'SELECT public.kdj_admin_set_departure_h45_exception($1::uuid,$2::date,$3::text,$4::uuid)',
        [orderIds[2],'2099-01-01','Denied set test',ids.financeDenied],
        /H45_EXCEPTION_PERMISSION_DENIED/,
        'Admin Keuangan deny override on SET'
    );
    await expectDenied(
        'SELECT public.kdj_admin_revoke_departure_h45_exception($1::uuid,$2::text,$3::uuid)',
        [orderIds[3],'Denied revoke test',ids.financeDenied],
        /H45_EXCEPTION_PERMISSION_DENIED/,
        'Admin Keuangan deny override on REVOKE'
    );
    assert.equal((await scalar(
        'SELECT status FROM public.kdj_departure_h45_exceptions WHERE order_id=$1',
        [orderIds[3]]
    )).status, 'ACTIVE', 'Denied revoke must leave the exception untouched.');

    // All other canonical roles remain denied for both operations.
    const otherActors = [
        ['verifier', ids.verifier, orderIds[4]],
        ['consultant', ids.consultant, orderIds[5]],
        ['viewer', ids.viewer, orderIds[6]]
    ];
    for (const [key, actorId, orderId] of otherActors) {
        await setException(orderId, ids.super);
        await expectDenied(
            'SELECT public.kdj_admin_set_departure_h45_exception($1::uuid,$2::date,$3::text,$4::uuid)',
            [orderId,'2099-01-01','Other-role set test',actorId],
            /H45_EXCEPTION_ADMIN_ROLE_REQUIRED/,
            key + ' SET'
        );
        await expectDenied(
            'SELECT public.kdj_admin_revoke_departure_h45_exception($1::uuid,$2::text,$3::uuid)',
            [orderId,'Other-role revoke test',actorId],
            /H45_EXCEPTION_ADMIN_ROLE_REQUIRED/,
            key + ' REVOKE'
        );
        assert.equal((await scalar(
            'SELECT status FROM public.kdj_departure_h45_exceptions WHERE order_id=$1',
            [orderId]
        )).status, 'ACTIVE', key + ' must not mutate the active exception.');
    }

    for (const signature of [
        'public.kdj_admin_set_departure_h45_exception(uuid,date,text,uuid)',
        'public.kdj_admin_revoke_departure_h45_exception(uuid,text,uuid)'
    ]) {
        const acl = await scalar(
            "SELECT pg_catalog.has_function_privilege('anon',$1,'EXECUTE') AS anon_execute, pg_catalog.has_function_privilege('authenticated',$1,'EXECUTE') AS authenticated_execute, pg_catalog.has_function_privilege('service_role',$1,'EXECUTE') AS service_execute",
            [signature]
        );
        assert.deepEqual(acl, { anon_execute:false, authenticated_execute:false, service_execute:true });
    }

    console.log('PASS: Delta C post-check retains SECURITY DEFINER/search_path/ACL and installs per-account H-45 deny guards in both RPCs.');
    console.log('PASS: Super Admin active bypass; Finance default permission without override; explicit Finance deny blocks SET and REVOKE at database level.');
    console.log('PASS: Admin Verifikator, Admin Konsultan, and Admin Viewer remain denied for SET and REVOKE.');
} finally {
    await db.close();
}
