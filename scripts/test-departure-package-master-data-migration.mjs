import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261228123000_kdj_departure_package_master_data_v1.sql'), 'utf8');
const db = new PGlite();
const ids = {
    super: '90000000-0000-4000-8000-000000000001',
    finance: '90000000-0000-4000-8000-000000000002',
    verifier: '90000000-0000-4000-8000-000000000003',
    consultant: '90000000-0000-4000-8000-000000000004',
    viewer: '90000000-0000-4000-8000-000000000005',
    dirosat: '91000000-0000-4000-8000-000000000001',
    wise: '91000000-0000-4000-8000-000000000002',
    markaz: '91000000-0000-4000-8000-000000000003',
    umum: '91000000-0000-4000-8000-000000000004'
};

const bootstrap = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE TABLE public.admins (
    id uuid PRIMARY KEY, role text NOT NULL,
    is_active boolean NOT NULL DEFAULT true, disabled_at timestamptz
);
CREATE TABLE public.pendaftar (
    id uuid PRIMARY KEY, nama_lengkap text NOT NULL, no_wa text NOT NULL,
    status_pendaftaran text NOT NULL DEFAULT 'Approved',
    pilihan_kampus text, pilihan_jurusan text,
    registration_payment_status text NOT NULL DEFAULT 'PAID',
    required_docs_approved boolean NOT NULL DEFAULT true,
    passport_status text NOT NULL DEFAULT 'BELUM_ADA'
);
CREATE TABLE public.kdj_departure_packages (
    id text PRIMARY KEY, name text NOT NULL, base_price_idr integer NOT NULL CHECK(base_price_idr > 0),
    description text NOT NULL, includes_ticket_visa boolean NOT NULL DEFAULT false,
    is_active boolean NOT NULL DEFAULT true, is_platinum boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.kdj_departure_packages(id,name,base_price_idr,description,includes_ticket_visa,is_platinum)
VALUES
 ('SIAP_KULIAH','Paket Siap Kuliah',18900000,'Paket dasar',false,false),
 ('SIAP_KULIAH_PLUS','Paket Siap Kuliah+',29900000,'Paket plus',true,false),
 ('PLATINUM_SYARIAH','Platinum Syariah / Sastra Arab',50500000,'Platinum Syariah',true,true),
 ('PLATINUM_EKONOMI','Platinum Ekonomi Syariah',54500000,'Platinum Ekonomi',true,true);
CREATE TABLE public.kdj_registration_payments (
    id bigserial PRIMARY KEY, pendaftar_id uuid NOT NULL UNIQUE REFERENCES public.pendaftar(id),
    status text NOT NULL DEFAULT 'PAID', referral_code_snapshot text,
    referral_platinum_extra_discount_snapshot_idr integer NOT NULL DEFAULT 0
);
CREATE TABLE public.kdj_departure_orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pendaftar_id uuid NOT NULL UNIQUE REFERENCES public.pendaftar(id),
    package_id text NOT NULL REFERENCES public.kdj_departure_packages(id),
    package_name text NOT NULL, base_amount_idr integer NOT NULL,
    discount_amount_idr integer NOT NULL DEFAULT 0, total_amount_idr integer NOT NULL,
    paid_amount_idr integer NOT NULL DEFAULT 0, remaining_amount_idr integer NOT NULL,
    payment_status text NOT NULL DEFAULT 'UNPAID', is_locked boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.kdj_departure_installments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id),
    status text NOT NULL DEFAULT 'PENDING_VERIFICATION'
);
CREATE TABLE public.kdj_financial_documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES public.kdj_departure_orders(id),
    document_type text NOT NULL, status text NOT NULL, document_snapshot jsonb NOT NULL
);
INSERT INTO public.admins(id,role) VALUES
 ('90000000-0000-4000-8000-000000000001','Super Admin'),
 ('90000000-0000-4000-8000-000000000002','Admin Keuangan'),
 ('90000000-0000-4000-8000-000000000003','Admin Verifikator'),
 ('90000000-0000-4000-8000-000000000004','Admin Konsultan'),
 ('90000000-0000-4000-8000-000000000005','Admin Viewer');

CREATE OR REPLACE FUNCTION public.kdj_resolve_departure_package_net_price(p_pendaftar_id uuid,p_package_id text,p_base_price_idr integer)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_is_platinum boolean; v_code text; v_discount integer;
BEGIN
    SELECT is_platinum INTO v_is_platinum FROM public.kdj_departure_packages WHERE id=p_package_id;
    SELECT referral_code_snapshot,referral_platinum_extra_discount_snapshot_idr INTO v_code,v_discount
    FROM public.kdj_registration_payments WHERE pendaftar_id=p_pendaftar_id;
    IF v_is_platinum IS TRUE AND v_code IS NOT NULL THEN RETURN p_base_price_idr-COALESCE(v_discount,0); END IF;
    RETURN p_base_price_idr;
END;
$function$;
REVOKE ALL ON FUNCTION public.kdj_resolve_departure_package_net_price(uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_resolve_departure_package_net_price(uuid,text,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_select_departure_package(p_pendaftar_id uuid,p_package_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v_pendaftar public.pendaftar%ROWTYPE;
    v_pkg public.kdj_departure_packages%ROWTYPE;
    v_order public.kdj_departure_orders%ROWTYPE;
    v_net_amount_idr integer;
    v_discount_amount_idr integer;
BEGIN
    SELECT * INTO v_pendaftar FROM public.pendaftar WHERE id=p_pendaftar_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'APPLICANT_NOT_FOUND'; END IF;
    IF pg_catalog.lower(pg_catalog.btrim(COALESCE(v_pendaftar.pilihan_jurusan,'')))='umum' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='BLOCKED_UMUM_CONSULTATION';
    END IF;
    IF v_pendaftar.status_pendaftaran <> 'Approved' THEN RAISE EXCEPTION 'APPLICANT_NOT_APPROVED'; END IF;
    IF v_pendaftar.registration_payment_status <> 'PAID' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='REGISTRATION_PAYMENT_NOT_PAID';
    END IF;
    IF v_pendaftar.required_docs_approved IS NOT TRUE THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='REQUIRED_DOCUMENTS_NOT_APPROVED';
    END IF;
    IF v_pendaftar.passport_status NOT IN ('SUDAH_ADA','BELUM_ADA') THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PASSPORT_STATUS_UNRESOLVED';
    END IF;
    SELECT * INTO v_pkg FROM public.kdj_departure_packages WHERE id=p_package_id AND is_active IS TRUE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_NOT_FOUND_OR_INACTIVE'; END IF;

    v_net_amount_idr := public.kdj_resolve_departure_package_net_price(
        p_pendaftar_id, v_pkg.id, v_pkg.base_price_idr
    );
    IF v_net_amount_idr IS NULL OR v_net_amount_idr <= 0 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID';
    END IF;
    v_discount_amount_idr := v_pkg.base_price_idr-v_net_amount_idr;

    SELECT * INTO v_order FROM public.kdj_departure_orders WHERE pendaftar_id=p_pendaftar_id FOR UPDATE;
    IF FOUND THEN
        IF v_order.is_locked IS TRUE THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_LOCKED_INVOICE_ISSUED'; END IF;
        UPDATE public.kdj_departure_orders SET
            package_id=v_pkg.id, package_name=v_pkg.name,
            base_amount_idr=v_pkg.base_price_idr, discount_amount_idr=v_discount_amount_idr,
            total_amount_idr=v_net_amount_idr, remaining_amount_idr=v_net_amount_idr,
            updated_at=pg_catalog.now()
        WHERE id=v_order.id RETURNING * INTO v_order;
    ELSE
        INSERT INTO public.kdj_departure_orders(
            pendaftar_id,package_id,package_name,base_amount_idr,discount_amount_idr,total_amount_idr,remaining_amount_idr
        ) VALUES (
            p_pendaftar_id,v_pkg.id,v_pkg.name,v_pkg.base_price_idr,v_discount_amount_idr,v_net_amount_idr,v_net_amount_idr
        ) RETURNING * INTO v_order;
    END IF;
    RETURN pg_catalog.to_jsonb(v_order);
END;
$function$;
REVOKE ALL ON FUNCTION public.kdj_select_departure_package(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_select_departure_package(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.kdj_admin_change_departure_package(
    p_order_id uuid,p_package_id text,p_expected_package_id text,
    p_expected_total_amount_idr integer,p_reason text,p_actor_admin_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
    v_order public.kdj_departure_orders%ROWTYPE;
    v_student public.pendaftar%ROWTYPE;
    v_package public.kdj_departure_packages%ROWTYPE;
    v_registration_payment public.kdj_registration_payments%ROWTYPE;
    v_new_total_idr integer;
    v_recipient text;
BEGIN
    SELECT * INTO v_order FROM public.kdj_departure_orders WHERE id=p_order_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PACKAGE_CHANGE_ORDER_NOT_FOUND'; END IF;
    IF v_order.package_id <> p_expected_package_id THEN RAISE EXCEPTION 'PACKAGE_CHANGE_STALE_PACKAGE'; END IF;
    SELECT * INTO v_student FROM public.pendaftar WHERE id=v_order.pendaftar_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'PACKAGE_CHANGE_APPLICANT_NOT_FOUND'; END IF;
    SELECT * INTO v_package FROM public.kdj_departure_packages WHERE id=p_package_id AND is_active IS TRUE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PACKAGE_CHANGE_TARGET_NOT_ACTIVE'; END IF;
    IF EXISTS (
        SELECT 1 FROM public.kdj_departure_installments
        WHERE order_id=v_order.id AND status='PENDING_VERIFICATION'
    ) THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_CHANGE_PENDING_INSTALLMENT_REVIEW';
    END IF;
    SELECT * INTO v_registration_payment
    FROM public.kdj_registration_payments
    WHERE pendaftar_id=v_order.pendaftar_id
    ORDER BY id DESC
    LIMIT 1;
    v_recipient := v_student.no_wa;
    v_new_total_idr := public.kdj_resolve_departure_package_net_price(
        v_order.pendaftar_id,v_package.id,v_package.base_price_idr
    );
    IF v_new_total_idr IS NULL OR v_new_total_idr<=0 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='PACKAGE_REFERRAL_DISCOUNT_CONFIGURATION_INVALID';
    END IF;
    UPDATE public.kdj_departure_orders SET package_id=v_package.id,package_name=v_package.name,
        base_amount_idr=v_package.base_price_idr,discount_amount_idr=v_package.base_price_idr-v_new_total_idr,
        total_amount_idr=v_new_total_idr,remaining_amount_idr=v_new_total_idr-paid_amount_idr
    WHERE id=v_order.id RETURNING * INTO v_order;
    RETURN pg_catalog.to_jsonb(v_order);
END;
$function$;
REVOKE ALL ON FUNCTION public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid) TO service_role;
`;

function errorContains(error, marker) {
    assert.ok(error, 'Expected SQL error: ' + marker);
    assert.ok(String(error.message || error).includes(marker), String(error.message || error));
}
async function expectError(promise, marker) {
    let error;
    try { await promise; } catch (caught) { error = caught; }
    errorContains(error, marker);
}
async function upsertPackage(values, actor = ids.super) {
    const result = await db.query(`SELECT public.kdj_admin_upsert_departure_package(
        $1::text,$2::text,$3::integer,$4::text,$5::boolean,$6::boolean,
        $7::boolean,$8::integer,$9::jsonb,$10::uuid
    ) AS result`, [
        values.id, values.name, values.price, values.description || 'Paket khusus kampus',
        values.ticketVisa ?? false, values.platinum ?? false, values.active ?? true,
        values.sortOrder ?? 60, JSON.stringify(values.eligibility), actor
    ]);
    return result.rows[0].result;
}
async function main() {
    await db.exec(bootstrap);
    const before = await db.query(`SELECT p.proname,p.proowner::text AS owner,p.proacl::text AS acl,
        p.proconfig::text AS config,p.prosecdef AS security_definer
        FROM pg_catalog.pg_proc p
        WHERE p.oid IN (
            'public.kdj_select_departure_package(uuid,text)'::regprocedure,
            'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)'::regprocedure,
            'public.kdj_resolve_departure_package_net_price(uuid,text,integer)'::regprocedure
        ) ORDER BY p.proname`);

    await db.exec(migration);
    const seeded = await db.query(`SELECT id,name,base_price_idr,includes_ticket_visa,is_platinum,is_active,sort_order
        FROM public.kdj_departure_packages ORDER BY sort_order`);
    assert.equal(seeded.rows.length, 5);
    const dirosat = seeded.rows.find((row) => row.id === 'PLATINUM_DIROSAT_ISLAMIYAH');
    assert.ok(dirosat);
    assert.equal(Number(dirosat.base_price_idr), 54500000);
    assert.equal(dirosat.is_platinum, true);
    assert.equal(dirosat.includes_ticket_visa, true);
    assert.equal(dirosat.is_active, true);

    const specialSeed = await db.query(`SELECT count(*)::int AS total
        FROM public.kdj_departure_package_eligibility
        WHERE campus IN ('WISE Online','Markaz Lughah (WISE University)')`);
    assert.equal(specialSeed.rows[0].total, 0);

    const matrix = await db.query(`SELECT
        public.kdj_is_departure_package_eligible('PLATINUM_DIROSAT_ISLAMIYAH','University of Jordan','Dirosat Islamiyah') AS dirosat,
        public.kdj_is_departure_package_eligible('PLATINUM_DIROSAT_ISLAMIYAH','University of Jordan','Fiqh wa Ushul') AS not_dirosat,
        public.kdj_is_departure_package_eligible('PLATINUM_EKONOMI','Yarmouk University','Ekonomi Syariah') AS ekonomi,
        public.kdj_is_departure_package_eligible('PLATINUM_EKONOMI','Yarmouk University','Dirosat Islamiyah') AS not_ekonomi,
        public.kdj_is_departure_package_eligible('PLATINUM_SYARIAH','WISE University','Sastra Arab') AS syariah,
        public.kdj_is_departure_package_eligible('PLATINUM_SYARIAH','WISE University','Ekonomi Syariah') AS not_syariah,
        public.kdj_is_departure_package_eligible('SIAP_KULIAH','University of Jordan','Umum') AS umum_blocked,
        public.kdj_is_departure_package_eligible('SIAP_KULIAH','University of Jordan',NULL) AS offline_null_blocked`);
    assert.deepEqual(matrix.rows[0], {
        dirosat: true, not_dirosat: false, ekonomi: true, not_ekonomi: false,
        syariah: true, not_syariah: false, umum_blocked: false, offline_null_blocked: false
    });

    await db.query(
        'INSERT INTO public.pendaftar(id,nama_lengkap,no_wa,pilihan_kampus,pilihan_jurusan) VALUES ($1,$2,$3,$4,$5),($6,$7,$8,$9,$10),($11,$12,$13,$14,$15),($16,$17,$18,$19,$20)',
        [
            ids.dirosat,'Dirosat Applicant','+962790000001','University of Jordan','Dirosat Islamiyah',
            ids.wise,'WISE Online Applicant','+962790000002','WISE Online','Fiqh Hanafi',
            ids.markaz,'Markaz Applicant','+962790000003','Markaz Lughah (WISE University)',null,
            ids.umum,'Umum Applicant','+962790000004','University of Jordan','Umum'
        ]
    );
    await db.query(
        'INSERT INTO public.kdj_registration_payments(pendaftar_id,status,referral_code_snapshot,referral_platinum_extra_discount_snapshot_idr) VALUES ($1,$2,$3,$4)',
        [ids.dirosat,'PAID','EARLYBIRD-2027',2000000]
    );
    await db.query(
        'INSERT INTO public.kdj_registration_payments(pendaftar_id,status) VALUES ($1,$2),($3,$4),($5,$6)',
        [ids.wise,'PAID',ids.markaz,'PAID',ids.umum,'PAID']
    );

    const selected = await db.query(
        'SELECT public.kdj_select_departure_package($1::uuid,$2::text) AS result',
        [ids.dirosat,'PLATINUM_DIROSAT_ISLAMIYAH']
    );
    assert.equal(Number(selected.rows[0].result.base_amount_idr), 54500000);
    assert.equal(Number(selected.rows[0].result.discount_amount_idr), 2000000);
    assert.equal(Number(selected.rows[0].result.total_amount_idr), 52500000);

    await expectError(db.query('SELECT public.kdj_select_departure_package($1::uuid,$2::text)', [ids.wise,'SIAP_KULIAH']), 'PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR');
    await expectError(db.query('SELECT public.kdj_select_departure_package($1::uuid,$2::text)', [ids.markaz,'SIAP_KULIAH']), 'PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR');
    await expectError(db.query('SELECT public.kdj_select_departure_package($1::uuid,$2::text)', [ids.umum,'SIAP_KULIAH']), 'BLOCKED_UMUM_CONSULTATION');

    const wiseCreated = await upsertPackage({
        id: 'WISE_ONLINE_FIQH_HANAFI', name: 'Paket WISE Online Fiqh Hanafi', price: 31000000,
        eligibility: [{ campus: 'WISE Online', major: 'Fiqh Hanafi', all_majors: false }]
    });
    assert.equal(wiseCreated.success, true);
    assert.equal(wiseCreated.eligibility[0].campus, 'WISE Online');
    const wiseHelper = await db.query(`SELECT
        public.kdj_is_departure_package_eligible('WISE_ONLINE_FIQH_HANAFI','WISE Online','Fiqh Hanafi') AS ok,
        public.kdj_is_departure_package_eligible('SIAP_KULIAH','WISE Online','Fiqh Hanafi') AS offline_hidden`);
    assert.deepEqual(wiseHelper.rows[0], { ok: true, offline_hidden: false });
    const wiseSelected = await db.query('SELECT public.kdj_select_departure_package($1::uuid,$2::text) AS result', [ids.wise,'WISE_ONLINE_FIQH_HANAFI']);
    assert.equal(wiseSelected.rows[0].result.package_id, 'WISE_ONLINE_FIQH_HANAFI');

    const markazCreated = await upsertPackage({
        id: 'MARKAZ_LUGHAH_SPECIAL', name: 'Paket Markaz Lughah', price: 25000000,
        eligibility: [{ campus: 'Markaz Lughah (WISE University)', major: null, all_majors: false }]
    });
    assert.equal(markazCreated.success, true);
    assert.equal(markazCreated.eligibility[0].major, null);
    assert.equal(markazCreated.eligibility[0].all_majors, false);
    const markazSelected = await db.query('SELECT public.kdj_select_departure_package($1::uuid,$2::text) AS result', [ids.markaz,'MARKAZ_LUGHAH_SPECIAL']);
    assert.equal(markazSelected.rows[0].result.package_id, 'MARKAZ_LUGHAH_SPECIAL');

    const orderBefore = await db.query('SELECT * FROM public.kdj_departure_orders WHERE pendaftar_id=$1', [ids.dirosat]);
    const orderId = orderBefore.rows[0].id;
    const invoiceSnapshot = { package_id: 'PLATINUM_DIROSAT_ISLAMIYAH', base_amount_idr: 54500000, discount_amount_idr: 2000000, total_amount_idr: 52500000 };
    await db.query(
        'INSERT INTO public.kdj_financial_documents(order_id,document_type,status,document_snapshot) VALUES ($1,$2,$3,$4::jsonb)',
        [orderId,'INVOICE','ISSUED',JSON.stringify(invoiceSnapshot)]
    );
    await expectError(
        db.query('SELECT public.kdj_admin_change_departure_package($1::uuid,$2::text,$3::text,$4::integer,$5::text,$6::uuid)',
            [orderId,'PLATINUM_EKONOMI','PLATINUM_DIROSAT_ISLAMIYAH',52500000,'Wrong major',ids.finance]),
        'PACKAGE_NOT_ELIGIBLE_FOR_CAMPUS_MAJOR'
    );

    const onlyDirosat = [{ campus: 'University of Jordan', major: 'Dirosat Islamiyah', all_majors: false }];
    for (const deniedActor of [ids.finance,ids.verifier,ids.consultant,ids.viewer]) {
        await expectError(upsertPackage({
            id: 'DENIED_' + deniedActor.slice(-1), name: 'Denied Package ' + deniedActor.slice(-1),
            price: 1000000, eligibility: onlyDirosat
        }, deniedActor), 'PACKAGE_MASTER_SUPER_ADMIN_REQUIRED');
    }

    await upsertPackage({
        id: 'PLATINUM_DIROSAT_ISLAMIYAH', name: 'Platinum Dirosat Islamiyah',
        price: 65000000, description: 'Master updated after order creation',
        ticketVisa: false, platinum: false, active: false,
        eligibility: onlyDirosat
    });
    const orderAfter = await db.query(
        'SELECT package_id,base_amount_idr,discount_amount_idr,total_amount_idr,remaining_amount_idr FROM public.kdj_departure_orders WHERE id=$1',
        [orderId]
    );
    assert.equal(orderAfter.rows[0].package_id, orderBefore.rows[0].package_id);
    assert.equal(Number(orderAfter.rows[0].base_amount_idr), 54500000);
    assert.equal(Number(orderAfter.rows[0].discount_amount_idr), 2000000);
    assert.equal(Number(orderAfter.rows[0].total_amount_idr), 52500000);
    const invoiceAfter = await db.query('SELECT status,document_snapshot FROM public.kdj_financial_documents WHERE order_id=$1', [orderId]);
    assert.equal(invoiceAfter.rows[0].status, 'ISSUED');
    assert.deepEqual(invoiceAfter.rows[0].document_snapshot, invoiceSnapshot);

    await expectError(db.query('DELETE FROM public.kdj_departure_packages WHERE id=$1', ['SIAP_KULIAH']), 'PACKAGE_HARD_DELETE_FORBIDDEN');

    const acl = await db.query(`SELECT
        has_table_privilege('anon','public.kdj_departure_package_eligibility','INSERT') AS anon_insert,
        has_table_privilege('authenticated','public.kdj_departure_package_eligibility','UPDATE') AS auth_update,
        has_table_privilege('service_role','public.kdj_departure_package_eligibility','INSERT') AS service_insert,
        has_table_privilege('anon','public.kdj_departure_packages','UPDATE') AS anon_package_update`);
    assert.deepEqual(acl.rows[0], { anon_insert: false, auth_update: false, service_insert: true, anon_package_update: false });

    const after = await db.query(`SELECT p.proname,p.proowner::text AS owner,p.proacl::text AS acl,
        p.proconfig::text AS config,p.prosecdef AS security_definer
        FROM pg_catalog.pg_proc p
        WHERE p.oid IN (
            'public.kdj_select_departure_package(uuid,text)'::regprocedure,
            'public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)'::regprocedure,
            'public.kdj_resolve_departure_package_net_price(uuid,text,integer)'::regprocedure
        ) ORDER BY p.proname`);
    assert.deepEqual(after.rows, before.rows, 'Owner/ACL/SECURITY DEFINER/search_path must remain unchanged.');
    const selectDefinition = await db.query('SELECT pg_catalog.pg_get_functiondef($1::regprocedure) AS definition', ['public.kdj_select_departure_package(uuid,text)']);
    assert.match(selectDefinition.rows[0].definition, /kdj_is_departure_package_eligible/);
    const manualDefinition = await db.query('SELECT pg_catalog.pg_get_functiondef($1::regprocedure) AS definition', ['public.kdj_admin_change_departure_package(uuid,text,text,integer,text,uuid)']);
    assert.match(manualDefinition.rows[0].definition, /kdj_is_departure_package_eligible/);
    assert.match(manualDefinition.rows[0].definition, /PACKAGE_CHANGE_PENDING_INSTALLMENT_REVIEW/);

    console.log('[PASS] D-03b2 PGlite migration: five offline packages, Platinum price/snapshot, special-campus fail-closed, Super Admin CRUD, role gates, no hard-delete, immutable order/invoice history.');
    await db.close();
}

main().catch(async (error) => {
    console.error(error);
    await db.close();
    process.exitCode = 1;
});
