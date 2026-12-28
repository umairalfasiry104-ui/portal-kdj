import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261227170000_kdj_applicant_registration_form_v2.sql'),
  'utf8'
);
const db = new PGlite();

const bootstrap = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;

CREATE TABLE public.admins (id uuid PRIMARY KEY);
CREATE TABLE public.pendaftar (
  id uuid PRIMARY KEY,
  no_wa text NOT NULL UNIQUE,
  nama_lengkap text,
  tempat_lahir text,
  tanggal_lahir date,
  jenis_kelamin text,
  alamat_lengkap text,
  asal_sekolah text,
  tahun_lulus integer,
  pilihan_kampus text,
  pilihan_jurusan text,
  status_pendaftaran text NOT NULL DEFAULT 'Draft',
  status_pembayaran text NOT NULL DEFAULT 'Belum Bayar',
  bukti_bayar_url text,
  nominal_tagihan numeric(14,2) NOT NULL DEFAULT 1500000,
  no_paspor text,
  nama_orang_tua_wali varchar(150),
  no_wa_orang_tua_wali varchar(20),
  CONSTRAINT pendaftar_parent_guardian_wa_local_check
    CHECK (no_wa_orang_tua_wali IS NULL OR no_wa_orang_tua_wali ~ '^08[0-9]{8,13}$')
);
CREATE TABLE public.dokumen_pendaftar (
  id uuid PRIMARY KEY,
  pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id),
  jenis_dokumen text NOT NULL,
  file_path text NOT NULL,
  status_dokumen text NOT NULL DEFAULT 'Pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pendaftar_id, jenis_dokumen, file_path)
);

CREATE OR REPLACE FUNCTION public.kdj_select_departure_package(p_pendaftar_id uuid, p_package_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_pendaftar public.pendaftar%ROWTYPE;
BEGIN
  SELECT * INTO v_pendaftar FROM public.pendaftar WHERE id = p_pendaftar_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND'; END IF;
  IF v_pendaftar.status_pendaftaran <> 'Approved' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'APPLICATION_NOT_APPROVED';
  END IF;
  RETURN pg_catalog.jsonb_build_object('success', true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.kdj_start_registration_payment(p_pendaftar_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_pendaftar public.pendaftar%ROWTYPE;
BEGIN
  SELECT * INTO v_pendaftar FROM public.pendaftar WHERE id = p_pendaftar_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'PENDAFTAR_NOT_FOUND'; END IF;
  IF NULLIF(pg_catalog.btrim(v_pendaftar.nama_lengkap), '') IS NULL
     OR v_pendaftar.tanggal_lahir IS NULL
     OR NULLIF(pg_catalog.btrim(v_pendaftar.jenis_kelamin), '') IS NULL
     OR NULLIF(pg_catalog.btrim(v_pendaftar.alamat_lengkap), '') IS NULL
     OR NULLIF(pg_catalog.btrim(v_pendaftar.asal_sekolah), '') IS NULL
     OR v_pendaftar.tahun_lulus IS NULL
     OR NULLIF(pg_catalog.btrim(v_pendaftar.pilihan_kampus), '') IS NULL
     OR NULLIF(pg_catalog.btrim(v_pendaftar.pilihan_jurusan), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'INITIAL_REGISTRATION_DATA_INCOMPLETE';
  END IF;
  RETURN pg_catalog.jsonb_build_object('success', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.kdj_select_departure_package(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_select_departure_package(uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.kdj_start_registration_payment(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kdj_start_registration_payment(uuid) TO service_role;

INSERT INTO public.pendaftar (
  id, no_wa, nama_lengkap, tempat_lahir, tanggal_lahir, jenis_kelamin,
  alamat_lengkap, asal_sekolah, tahun_lulus, pilihan_kampus,
  pilihan_jurusan, status_pendaftaran, no_wa_orang_tua_wali
) VALUES
  ('10000000-0000-4000-8000-000000000001', '081111111111', 'Calon Markaz',
   'Amman', '2012-01-01', 'Perempuan', 'Alamat', 'MA KDJ', 2025,
   'Markaz Lughah (WISE University)', NULL, 'draft_berkas', '081234567890'),
  ('10000000-0000-4000-8000-000000000002', '081111111112', 'Calon Umum',
   'Amman', '2000-01-01', 'Laki-laki', 'Alamat', 'MA KDJ', 2020,
   'University of Jordan', 'Umum', 'Approved', '081234567891'),
  ('10000000-0000-4000-8000-000000000003', '081111111113', 'Calon Passport Legacy',
   'Amman', '2001-01-01', 'Laki-laki', 'Alamat', 'MA KDJ', 2020,
   'University of Jordan', 'Fiqh wa Ushul', 'Draft', '081234567892');

INSERT INTO public.dokumen_pendaftar (id, pendaftar_id, jenis_dokumen, file_path)
VALUES (
  '20000000-0000-4000-8000-000000000001',
  '10000000-0000-4000-8000-000000000003',
  'PASSPORT',
  'legacy/passport/scan.pdf'
);
`;

async function one(sql, params = []) {
  const result = await db.query(sql, params);
  return result.rows[0] || null;
}

let packageStateBefore;
let invoiceStateBefore;

try {
  await db.exec(bootstrap);

  packageStateBefore = await one(`
    SELECT p.proowner::text AS owner, p.proacl::text AS acl,
           p.proconfig::text AS config, p.prosecdef AS security_definer
    FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.kdj_select_departure_package(uuid,text)'::regprocedure
  `);
  invoiceStateBefore = await one(`
    SELECT p.proowner::text AS owner, p.proacl::text AS acl,
           p.proconfig::text AS config, p.prosecdef AS security_definer
    FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.kdj_start_registration_payment(uuid)'::regprocedure
  `);

  await db.exec(migration);

  const schema = await one(`
    SELECT
      (SELECT data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='pendaftar' AND column_name='email') AS email_type,
      (SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='pendaftar' AND column_name='email') AS email_nullable,
      (SELECT column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='pendaftar' AND column_name='passport_status') AS passport_default,
      (SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='pendaftar' AND column_name='pilihan_jurusan') AS major_nullable,
      (SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='dokumen_pendaftar' AND column_name='jenis_dokumen') AS document_type_nullable
  `);
  assert.equal(schema.email_type, 'text');
  assert.equal(schema.email_nullable, 'YES');
  assert.equal(schema.major_nullable, 'YES');
  assert.equal(schema.document_type_nullable, 'NO');
  assert.match(schema.passport_default, /BELUM_ADA/);

  const legacy = await one(`
    SELECT no_wa_orang_tua_wali, passport_status, is_minor, parent_consent_granted
    FROM public.pendaftar WHERE id='10000000-0000-4000-8000-000000000001'
  `);
  assert.equal(legacy.no_wa_orang_tua_wali, '+6281234567890');
  assert.equal(legacy.passport_status, 'BELUM_ADA');
  assert.equal(legacy.is_minor, true);
  assert.equal(legacy.parent_consent_granted, false);

  const legacyPassport = await one(`
    SELECT passport_status
    FROM public.pendaftar WHERE id='10000000-0000-4000-8000-000000000003'
  `);
  assert.equal(legacyPassport.passport_status, 'SUDAH_ADA', 'Historical PASSPORT/PASPOR document metadata must survive passport-status backfill.');

  const index = await one(`
    SELECT indexdef FROM pg_indexes
    WHERE schemaname='public' AND tablename='pendaftar'
      AND indexname='pendaftar_email_lower_unique_idx'
  `);
  assert.ok(index?.indexdef);
  assert.match(index.indexdef, /email IS NOT NULL/i);
  assert.match(index.indexdef, /btrim\(email\)/i);

  await assert.rejects(
    db.query(`UPDATE public.pendaftar SET email='  Upper@Example.com  ' WHERE id='10000000-0000-4000-8000-000000000001'`),
    (error) => String(error?.message || '').includes('check constraint')
  );
  await db.query(`UPDATE public.pendaftar SET email='umair.test@example.com' WHERE id='10000000-0000-4000-8000-000000000001'`);
  await assert.rejects(
    db.query(`UPDATE public.pendaftar SET email='umair.test@example.com' WHERE id='10000000-0000-4000-8000-000000000002'`),
    (error) => String(error?.message || '').includes('duplicate key')
  );

  await assert.rejects(
    db.query(`UPDATE public.pendaftar SET no_wa_orang_tua_wali='081234567890' WHERE id='10000000-0000-4000-8000-000000000001'`),
    (error) => String(error?.message || '').includes('check constraint')
  );
  await db.query(`UPDATE public.pendaftar SET no_wa_orang_tua_wali='+962791234567' WHERE id='10000000-0000-4000-8000-000000000001'`);

  await assert.rejects(
    db.query(`UPDATE public.pendaftar SET passport_status='UNKNOWN' WHERE id='10000000-0000-4000-8000-000000000001'`),
    (error) => String(error?.message || '').includes('check constraint')
  );

  const packageStateAfter = await one(`
    SELECT p.proowner::text AS owner, p.proacl::text AS acl,
           p.proconfig::text AS config, p.prosecdef AS security_definer
    FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.kdj_select_departure_package(uuid,text)'::regprocedure
  `);
  const invoiceStateAfter = await one(`
    SELECT p.proowner::text AS owner, p.proacl::text AS acl,
           p.proconfig::text AS config, p.prosecdef AS security_definer
    FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.kdj_start_registration_payment(uuid)'::regprocedure
  `);
  assert.deepEqual(packageStateAfter, packageStateBefore);
  assert.deepEqual(invoiceStateAfter, invoiceStateBefore);

  await assert.rejects(
    db.query(`SELECT public.kdj_select_departure_package('10000000-0000-4000-8000-000000000002','ANY')`),
    (error) => String(error?.message || '').includes('BLOCKED_UMUM_CONSULTATION')
  );

  const markazInvoice = await one(`
    SELECT public.kdj_start_registration_payment('10000000-0000-4000-8000-000000000001') AS result
  `);
  assert.equal(markazInvoice.result.success, true);

  console.log('[PASS] PGlite: nullable email, case-insensitive partial uniqueness, E.164 guardian number, passport CHECK and minor backfill.');
  console.log('[PASS] PGlite: Markaz Lughah without a major passes initial invoice validation.');
  console.log('[PASS] PGlite: package selection rejects Umum with BLOCKED_UMUM_CONSULTATION.');
  console.log('[PASS] PGlite: RPC owner, ACL, SECURITY DEFINER and search_path remain unchanged.');
} finally {
  await db.close();
}
