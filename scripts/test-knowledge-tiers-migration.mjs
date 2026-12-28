import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readMigration = (name) => fs.readFileSync(path.join(root, 'supabase', 'migrations', name), 'utf8');
const legacyMigration = readMigration('20261204141447_kdj_monthly_knowledge_v1.sql');
const migration = readMigration('20261228150000_kdj_knowledge_tiers_v1.sql');
const db = new PGlite({ extensions: { pgcrypto } });

const adminIds = {
    super: '90000000-0000-4000-8000-000000000001',
    verifier: '90000000-0000-4000-8000-000000000002',
    consultant: '90000000-0000-4000-8000-000000000003',
    viewer: '90000000-0000-4000-8000-000000000004',
    finance: '90000000-0000-4000-8000-000000000005'
};

async function createKnowledge({ title, content = 'Konten uji', tier = 'TEMPORARY', startsOn = null, endsOn = null, actor = adminIds.super }) {
    const result = await db.query(
        "SELECT public.kdj_save_monthly_knowledge('CREATE', NULL, jsonb_build_object('title',CAST($1 AS text),'content',CAST($2 AS text),'knowledge_tier',CAST($3 AS text),'starts_on',CAST($4 AS date),'ends_on',CAST($5 AS date),'target_departure_month',NULL,'discount_amount_idr',NULL), $6::uuid) AS result",
        [title, content, tier, startsOn, endsOn, actor]
    );
    return result.rows[0].result.knowledge;
}

async function transition(id, status) {
    const result = await db.query(
        'SELECT public.kdj_transition_knowledge_status($1::uuid,$2,$3::uuid) AS result',
        [id, status, adminIds.super]
    );
    return result.rows[0].result.knowledge;
}

async function assertRpcDenied(query) {
    await assert.rejects(query, (error) => error && error.code === '42501');
}

try {
    await db.exec([
        'CREATE SCHEMA extensions;',
        'CREATE EXTENSION pgcrypto WITH SCHEMA extensions;',
        'DO $roles$ BEGIN',
        "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;",
        "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;",
        "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;",
        "IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN CREATE ROLE postgres SUPERUSER; END IF;",
        'END; $roles$;',
        'CREATE TABLE public.admins (id uuid PRIMARY KEY, role text NOT NULL, is_active boolean NOT NULL DEFAULT true, disabled_at timestamptz);',
        'INSERT INTO public.admins(id,role,is_active) VALUES',
        "('" + adminIds.super + "','Super Admin',true),",
        "('" + adminIds.verifier + "','Admin Verifikator',true),",
        "('" + adminIds.consultant + "','Admin Konsultan',true),",
        "('" + adminIds.viewer + "','Admin Viewer',true),",
        "('" + adminIds.finance + "','Admin Keuangan',true);"
    ].join('\n'));

    await db.exec(legacyMigration);

    const dateResult = await db.query(
        "SELECT (timezone('Asia/Jakarta',now()))::date AS today, (timezone('Asia/Jakarta',now()))::date - 2 AS past, (timezone('Asia/Jakarta',now()))::date + 10 AS future"
    );
    const { past, future } = dateResult.rows[0];

    const legacyInsert = await db.query(
        "INSERT INTO public.kdj_monthly_knowledge(title,starts_on,ends_on,content,status,created_by_admin_id,updated_by_admin_id) VALUES " +
        "('Legacy aktif sementara',$1::date,$2::date,'Materi legacy yang masih berlaku','PUBLISHED','" + adminIds.super + "','" + adminIds.super + "')," +
        "('Legacy kedaluwarsa',$1::date,$1::date,'Materi legacy yang harus expired otomatis','PUBLISHED','" + adminIds.super + "','" + adminIds.super + "')," +
        "('Legacy draft',$1::date,$2::date,'Draft tidak boleh keluar ke Bot','DRAFT','" + adminIds.super + "','" + adminIds.super + "') RETURNING id,title",
        [past, future]
    );
    const legacyActiveId = legacyInsert.rows.find((row) => row.title === 'Legacy aktif sementara').id;
    const legacyExpiredId = legacyInsert.rows.find((row) => row.title === 'Legacy kedaluwarsa').id;
    const legacyDraftId = legacyInsert.rows.find((row) => row.title === 'Legacy draft').id;

    await db.exec([
        'CREATE TABLE public.kdj_departure_packages (id text PRIMARY KEY,name text NOT NULL,base_price_idr integer NOT NULL CHECK(base_price_idr>0),description text NOT NULL,includes_ticket_visa boolean NOT NULL DEFAULT false,is_active boolean NOT NULL DEFAULT true,is_platinum boolean NOT NULL DEFAULT false,sort_order integer NOT NULL DEFAULT 100,created_at timestamptz NOT NULL DEFAULT now());',
        'CREATE TABLE public.kdj_departure_package_eligibility (package_id text NOT NULL REFERENCES public.kdj_departure_packages(id) ON DELETE RESTRICT,campus text NOT NULL,major text,all_majors boolean NOT NULL DEFAULT false);',
        'CREATE TABLE public.referral_codes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),code text NOT NULL,code_type text NOT NULL DEFAULT \'GENERAL_PROMO\',label text,period_month text,registration_discount_amount_idr integer NOT NULL DEFAULT 500000,platinum_extra_discount_amount_idr integer NOT NULL DEFAULT 2000000,valid_from date NOT NULL,valid_until date NOT NULL,quota_limit integer,quota_used integer NOT NULL DEFAULT 0,is_active boolean NOT NULL DEFAULT true,admin_note text);',
        'INSERT INTO public.kdj_departure_packages(id,name,base_price_idr,description,includes_ticket_visa,is_active,is_platinum,sort_order) VALUES',
        "('SIAP_KULIAH','Paket Siap Kuliah',18900000,'Paket dasar',false,true,false,10),",
        "('SIAP_KULIAH_PLUS','Paket Siap Kuliah+',29900000,'Paket plus',true,true,false,20),",
        "('PLATINUM_SYARIAH','Paket Platinum Syariah',50500000,'Paket Platinum Syariah',true,true,true,30),",
        "('PLATINUM_EKONOMI','Paket Platinum Ekonomi Syariah',54500000,'Paket Platinum Ekonomi Syariah',true,true,true,40),",
        "('PLATINUM_DIROSAT_ISLAMIYAH','Platinum Dirosat Islamiyah',54500000,'Paket Dirosat Islamiyah',true,true,true,50),",
        "('INACTIVE_PACKAGE','Paket Nonaktif',1,'Tidak boleh dikirim',false,false,false,90);",
        'INSERT INTO public.kdj_departure_package_eligibility(package_id,campus,major,all_majors) VALUES',
        "('SIAP_KULIAH','University of Jordan',NULL,true),",
        "('SIAP_KULIAH_PLUS','Yarmouk University',NULL,true),",
        "('PLATINUM_SYARIAH','WISE University','Fiqh wa Ushul',false),",
        "('PLATINUM_EKONOMI','University of Jordan','Ekonomi Syariah',false),",
        "('PLATINUM_DIROSAT_ISLAMIYAH','Yarmouk University','Dirosat Islamiyah',false);",
        'INSERT INTO public.referral_codes(code,label,period_month,registration_discount_amount_idr,platinum_extra_discount_amount_idr,valid_from,valid_until,quota_limit,quota_used,is_active,admin_note) VALUES',
        "('PROMO-AKTIF','Tidak boleh ikut payload','2027-01',500000,2000000,(timezone('Asia/Jakarta',now()))::date-1,(timezone('Asia/Jakarta',now()))::date+10,10,2,true,'CATATAN RAHASIA'),",
        "('PROMO-KUOTA-HABIS','Kuota habis','2027-01',500000,2000000,(timezone('Asia/Jakarta',now()))::date-1,(timezone('Asia/Jakarta',now()))::date+10,1,1,true,'CATATAN'),",
        "('PROMO-KEDALUWARSA','Expired','2026-11',500000,2000000,(timezone('Asia/Jakarta',now()))::date-30,(timezone('Asia/Jakarta',now()))::date-1,10,0,true,'CATATAN'),",
        "('PROMO-NONAKTIF','Inactive','2027-01',500000,2000000,(timezone('Asia/Jakarta',now()))::date-1,(timezone('Asia/Jakarta',now()))::date+10,10,0,false,'CATATAN');"
    ].join('\n'));

    const previousFunctionSecurity = await db.query(
        "SELECT pg_get_userbyid(proowner) AS owner, proacl::text AS acl FROM pg_proc WHERE oid='public.kdj_save_monthly_knowledge(text,uuid,jsonb,uuid)'::regprocedure"
    );
    assert.equal(previousFunctionSecurity.rows.length, 1);

    await db.exec(migration);

    const legacyRows = await db.query(
        'SELECT id,knowledge_tier,version_number,snapshot_hash FROM public.kdj_monthly_knowledge WHERE id=ANY($1::uuid[])',
        [[legacyActiveId, legacyExpiredId, legacyDraftId]]
    );
    assert.equal(legacyRows.rows.length, 3);
    for (const row of legacyRows.rows) {
        assert.equal(row.knowledge_tier, 'TEMPORARY');
        assert.equal(row.version_number, 1);
        assert.match(row.snapshot_hash, /^[0-9a-f]{64}$/);
    }
    const legacyHistory = await db.query(
        'SELECT count(*)::int AS count FROM public.kdj_knowledge_versions WHERE knowledge_id=$1',
        [legacyActiveId]
    );
    assert.equal(legacyHistory.rows[0].count, 1);

    const permanent = await createKnowledge({
        title: 'Permanent knowledge', content: 'Materi permanen', tier: 'PERMANENT',
        startsOn: future, endsOn: null
    });
    assert.equal(permanent.starts_on, future.toISOString().slice(0, 10), 'PERMANENT may keep a start date without an end date.');
    assert.equal(permanent.ends_on, null);
    const permanentId = permanent.id;
    await transition(permanentId, 'REVIEW');
    await transition(permanentId, 'PUBLISHED');

    const activeTemporary = await createKnowledge({
        title: 'Temporary active knowledge', content: 'Materi temporer aktif',
        tier: 'TEMPORARY', startsOn: past, endsOn: future
    });
    const activeTemporaryId = activeTemporary.id;
    await transition(activeTemporaryId, 'REVIEW');
    await transition(activeTemporaryId, 'PUBLISHED');

    const reviewOnly = await createKnowledge({ title: 'Review must stay private', tier: 'PERMANENT' });
    await transition(reviewOnly.id, 'REVIEW');

    const archived = await createKnowledge({ title: 'Archived knowledge', tier: 'PERMANENT' });
    await transition(archived.id, 'REVIEW');
    await transition(archived.id, 'PUBLISHED');
    await transition(archived.id, 'ARCHIVED');

    const draft = await createKnowledge({ title: 'Draft must stay private', tier: 'PERMANENT' });

    await assertRpcDenied(db.query(
        "SELECT public.kdj_save_monthly_knowledge('CREATE',NULL,jsonb_build_object('title','Forbidden','content','Forbidden','knowledge_tier','PERMANENT'),$1::uuid)",
        [adminIds.finance]
    ));
    await assertRpcDenied(db.query(
        'SELECT public.kdj_transition_knowledge_status($1::uuid,$2,$3::uuid)',
        [draft.id, 'REVIEW', adminIds.verifier]
    ));

    const botKnowledge = await db.query('SELECT public.kdj_get_bot_knowledge_context() AS result');
    const context = botKnowledge.rows[0].result;
    assert.ok(context.permanent.some((item) => item.title === 'Permanent knowledge'));
    assert.ok(context.temporary.some((item) => item.title === 'Legacy aktif sementara'));
    assert.ok(context.temporary.some((item) => item.title === 'Temporary active knowledge'));
    assert.ok(context.permanent.every((item) => item.status === 'PUBLISHED'));
    assert.ok(context.temporary.every((item) => item.status === 'PUBLISHED'));
    const exposedTitles = [...context.permanent, ...context.temporary].map((item) => item.title);
    for (const hiddenTitle of [
        'Legacy kedaluwarsa', 'Legacy draft', 'Review must stay private',
        'Archived knowledge', 'Draft must stay private'
    ]) {
        assert.ok(!exposedTitles.includes(hiddenTitle), hiddenTitle + ' must never be returned to Bot.');
    }

    const expired = await db.query('SELECT status,version_number FROM public.kdj_monthly_knowledge WHERE id=$1', [legacyExpiredId]);
    assert.equal(expired.rows[0].status, 'EXPIRED');
    assert.ok(expired.rows[0].version_number >= 2);
    const expiredHistory = await db.query(
        'SELECT change_type,actor_type FROM public.kdj_knowledge_versions WHERE knowledge_id=$1 ORDER BY version_number DESC LIMIT 1',
        [legacyExpiredId]
    );
    assert.deepEqual(expiredHistory.rows[0], { change_type: 'EXPIRE', actor_type: 'SYSTEM' });

    const firstVersions = await db.query(
        'SELECT version_number,snapshot_hash,snapshot FROM public.kdj_knowledge_versions WHERE knowledge_id=$1 ORDER BY version_number',
        [permanentId]
    );
    assert.deepEqual(firstVersions.rows.map((row) => row.version_number), [1, 2, 3]);
    assert.equal(new Set(firstVersions.rows.map((row) => row.snapshot_hash)).size, 3);

    const updateResult = await db.query(
        "SELECT public.kdj_save_monthly_knowledge('UPDATE',$1::uuid,jsonb_build_object('title','Permanent knowledge updated','content','Materi permanen diperbarui','knowledge_tier','PERMANENT','starts_on',NULL,'ends_on',NULL,'target_departure_month',NULL,'discount_amount_idr',NULL),$2::uuid) AS result",
        [permanentId, adminIds.super]
    );
    assert.equal(updateResult.rows[0].result.knowledge.version_number, 4);
    assert.equal(updateResult.rows[0].result.knowledge.status, 'REVIEW');
    assert.notEqual(updateResult.rows[0].result.knowledge.snapshot_hash, firstVersions.rows[2].snapshot_hash);

    const rollback = await db.query(
        'SELECT public.kdj_rollback_knowledge_version($1::uuid,1,$2::uuid) AS result',
        [permanentId, adminIds.super]
    );
    const rolledBack = rollback.rows[0].result;
    assert.equal(rolledBack.created_version, 5);
    assert.equal(rolledBack.knowledge.version_number, 5);
    assert.equal(rolledBack.knowledge.title, 'Permanent knowledge');
    assert.equal(rolledBack.knowledge.content, 'Materi permanen');
    assert.equal(rolledBack.knowledge.status, 'DRAFT');

    const rollbackVersions = await db.query(
        'SELECT version_number,snapshot_hash,change_type FROM public.kdj_knowledge_versions WHERE knowledge_id=$1 ORDER BY version_number',
        [permanentId]
    );
    assert.deepEqual(rollbackVersions.rows.map((row) => row.version_number), [1, 2, 3, 4, 5]);
    assert.equal(rollbackVersions.rows[4].change_type, 'ROLLBACK');
    assert.equal(new Set(rollbackVersions.rows.map((row) => row.snapshot_hash)).size, 5);

    await assert.rejects(
        db.query("UPDATE public.kdj_knowledge_versions SET change_type='UPDATE' WHERE knowledge_id=$1", [permanentId]),
        /KNOWLEDGE_HISTORY_IMMUTABLE/
    );
    await assert.rejects(
        db.query('DELETE FROM public.kdj_monthly_knowledge_events WHERE knowledge_id=$1', [permanentId]),
        /KNOWLEDGE_HISTORY_IMMUTABLE/
    );

    const masterBefore = await db.query(
        'SELECT (SELECT count(*)::int FROM public.kdj_departure_packages) AS package_count,(SELECT count(*)::int FROM public.referral_codes) AS referral_count'
    );
    const masterResult = await db.query('SELECT public.kdj_get_bot_master_data_context() AS result');
    const master = masterResult.rows[0].result;
    assert.deepEqual(master.registration_fee, { amount_idr: 2000000, refund_policy: 'NON_REFUNDABLE' });
    assert.ok(master.packages.some((pkg) => pkg.name === 'Platinum Dirosat Islamiyah'));
    assert.ok(!master.packages.some((pkg) => pkg.name === 'Paket Nonaktif'));
    const wiseOnline = master.campus_eligibility.find((entry) => entry.campus === 'WISE Online');
    const markaz = master.campus_eligibility.find((entry) => entry.campus === 'Markaz Lughah (WISE University)');
    assert.deepEqual(wiseOnline.active_packages, []);
    assert.deepEqual(markaz.active_packages, []);
    assert.ok(master.general_promos.some((promo) => promo.code === 'PROMO-AKTIF'));
    assert.ok(!master.general_promos.some((promo) => [
        'PROMO-KUOTA-HABIS', 'PROMO-KEDALUWARSA', 'PROMO-NONAKTIF'
    ].includes(promo.code)));
    assert.equal(master.promo_final_verification_required, true);
    const promoJson = JSON.stringify(master.general_promos);
    for (const privateKey of ['quota_limit', 'quota_used', 'admin_note', 'label', '"id"']) {
        assert.ok(!promoJson.includes(privateKey), 'Promo response must not contain ' + privateKey + '.');
    }
    const masterAfter = await db.query(
        'SELECT (SELECT count(*)::int FROM public.kdj_departure_packages) AS package_count,(SELECT count(*)::int FROM public.referral_codes) AS referral_count'
    );
    assert.deepEqual(masterAfter.rows[0], masterBefore.rows[0], 'Master Data RPC must be read-only.');

    const access = await db.query([
        'SELECT',
        "(SELECT relrowsecurity FROM pg_class WHERE oid='public.kdj_monthly_knowledge'::regclass) AS knowledge_rls,",
        "(SELECT relrowsecurity FROM pg_class WHERE oid='public.kdj_monthly_knowledge_events'::regclass) AS events_rls,",
        "(SELECT relrowsecurity FROM pg_class WHERE oid='public.kdj_knowledge_versions'::regclass) AS versions_rls,",
        "has_table_privilege('anon','public.kdj_monthly_knowledge','SELECT') AS anon_knowledge_select,",
        "has_table_privilege('authenticated','public.kdj_monthly_knowledge','SELECT') AS auth_knowledge_select,",
        "has_table_privilege('service_role','public.kdj_monthly_knowledge','INSERT') AS service_knowledge_insert,",
        "has_table_privilege('service_role','public.kdj_monthly_knowledge_events','DELETE') AS service_events_delete,",
        "has_table_privilege('service_role','public.kdj_knowledge_versions','UPDATE') AS service_versions_update,",
        "has_function_privilege('anon','public.kdj_get_bot_knowledge_context()','EXECUTE') AS anon_knowledge_rpc,",
        "has_function_privilege('authenticated','public.kdj_get_bot_master_data_context()','EXECUTE') AS auth_master_rpc,",
        "has_function_privilege('service_role','public.kdj_get_bot_master_data_context()','EXECUTE') AS service_master_rpc,",
        "has_function_privilege('service_role','public.kdj_rollback_knowledge_version(uuid,integer,uuid)','EXECUTE') AS service_rollback_rpc"
    ].join('\n'));
    assert.deepEqual(access.rows[0], {
        knowledge_rls: true, events_rls: true, versions_rls: true,
        anon_knowledge_select: false, auth_knowledge_select: false,
        service_knowledge_insert: false, service_events_delete: false,
        service_versions_update: false, anon_knowledge_rpc: false,
        auth_master_rpc: false, service_master_rpc: true, service_rollback_rpc: true
    });

    const rpcSecurity = await db.query([
        'SELECT p.proname,pg_get_userbyid(p.proowner) AS owner,p.prosecdef AS security_definer,p.proconfig[1] AS config',
        'FROM pg_proc AS p WHERE p.oid IN (',
        "'public.kdj_save_monthly_knowledge(text,uuid,jsonb,uuid)'::regprocedure,",
        "'public.kdj_transition_knowledge_status(uuid,text,uuid)'::regprocedure,",
        "'public.kdj_rollback_knowledge_version(uuid,integer,uuid)'::regprocedure,",
        "'public.kdj_get_bot_knowledge_context()'::regprocedure,",
        "'public.kdj_get_bot_master_data_context()'::regprocedure",
        ') ORDER BY p.proname'
    ].join('\n'));
    assert.equal(rpcSecurity.rows.length, 5);
    for (const row of rpcSecurity.rows) {
        assert.equal(row.owner, 'postgres');
        assert.equal(row.security_definer, true);
        assert.equal(row.config, 'search_path=""');
    }

    const saveFunctionAfter = await db.query(
        "SELECT pg_get_userbyid(proowner) AS owner,proacl::text AS acl FROM pg_proc WHERE oid='public.kdj_save_monthly_knowledge(text,uuid,jsonb,uuid)'::regprocedure"
    );
    assert.equal(saveFunctionAfter.rows[0].owner, previousFunctionSecurity.rows[0].owner);
    assert.ok((saveFunctionAfter.rows[0].acl || '').includes('service_role=X'));
    assert.ok((previousFunctionSecurity.rows[0].acl || '').includes('service_role=X'));

    const migrationCounts = await db.query(
        "SELECT count(*)::int AS all_rows,count(*) FILTER(WHERE knowledge_tier='TEMPORARY')::int AS temporary_rows,count(*) FILTER(WHERE knowledge_tier='PERMANENT')::int AS permanent_rows FROM public.kdj_monthly_knowledge"
    );
    assert.ok(migrationCounts.rows[0].temporary_rows >= 3);
    assert.ok(migrationCounts.rows[0].permanent_rows >= 4);

    console.log('[PASS] D-05c PGlite migration: legacy TEMPORARY, PERMANENT nullable periods, status gates, Jakarta expiry sweep, immutable SHA-256 version and rollback max+1.');
    console.log('[PASS] Knowledge RPC: PERMANENT always visible, TEMPORARY only during WIB period; hidden DRAFT/REVIEW/EXPIRED/ARCHIVED.');
    console.log('[PASS] Master Data RPC: active packages incl. Platinum Dirosat, empty WISE Online/Markaz eligibility, safe GENERAL_PROMO payload, no quota leaks, read-only.');
    console.log('[PASS] RBAC/RLS/ACL: Super Admin-only mutations, Bot service_role read RPCs, SECURITY DEFINER owner/search_path preserved.');
} finally {
    await db.close();
}
