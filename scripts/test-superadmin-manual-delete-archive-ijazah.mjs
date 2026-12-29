import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const migration = read('supabase', 'migrations', '20261229150000_kdj_superadmin_manual_delete_and_archive_v1.sql');
const portal = read('app', 'page.js');
const submitApi = read('app', 'api', 'pendaftar', 'route.js');
const uploadApi = read('app', 'api', 'upload-dokumen', 'route.js');
const adminPage = read('app', 'admin', 'page.js');
const listApi = read('app', 'api', 'admin', 'pendaftar', 'route.js');
const restoreApi = read('app', 'api', 'admin', 'archive', '[id]', 'restore', 'route.js');
const manualDeleteApi = read('app', 'api', 'admin', 'pendaftar', '[pendaftarId]', 'manual-delete', 'route.js');
const archiveApi = read('app', 'api', 'admin', 'pendaftar', '[pendaftarId]', 'archive', 'route.js');
const restoreMigration = read('supabase', 'migrations', '20261228163000_kdj_auto_archive_and_daily_report_v1.sql');
const restoreStart = restoreMigration.indexOf('CREATE OR REPLACE FUNCTION public.kdj_admin_restore_archived_pendaftar(');
const restoreEnd = restoreMigration.indexOf('$function$;', restoreStart);
const restoreFunctionSql = restoreStart >= 0 && restoreEnd >= 0
  ? restoreMigration.slice(restoreStart, restoreEnd + '$function$;'.length)
  : null;
assert.ok(restoreFunctionSql, 'MANUAL_ADMIN restore RPC definition must exist in the existing archive migration');
const { isCalonMahasiswaBiodataComplete, isCompleteCalonMahasiswa } =
  await import(pathToFileURL(path.join(root, 'lib', 'pendaftar-completeness.js')).href);

assert.match(migration, /^BEGIN;/m);
assert.match(migration, /COMMIT;\s*$/);
for (const marker of ['EMAIL_LINKED','EMAIL_OTP_HISTORY','BOOKING_SCHEDULE_HISTORY','BOOKING_NOTIFICATION_HISTORY',
  'FK_KDJ_FINANCIAL_DOCUMENT_EMAIL_OUTBOX','FK_KDJ_FINANCIAL_DOCUMENT_EMAIL_DISPATCH_EVENTS',
  'LEGAL_HOLD','HAS_FINANCIAL_RECORDS','HAPUS PERMANEN','MANUAL_ADMIN']) {
  assert.ok(migration.includes(marker), 'Migration missing ' + marker);
}
assert.doesNotMatch(migration, /DISABLE TRIGGER|session_replication_role/i);
assert.match(listApi, /\.is\('archived_at', null\)/);
assert.match(listApi, /has_financial_record/);
for (const table of ['kdj_registration_payments','kdj_registration_payment_events','kdj_financial_documents','kdj_departure_orders','kdj_departure_installments','kdj_departure_payment_events','refund_requests']) {
  assert.ok(listApi.includes(table), 'List API missing financial history table ' + table);
}
assert.match(restoreApi, /kdj_admin_restore_archived_pendaftar/);
assert.match(restoreMigration, /'RESTORED',\s*'MANUAL_ADMIN'/);
assert.match(restoreMigration, /UPDATE public\.pendaftar[\s\S]*archive_source = NULL[\s\S]*archive_reason = NULL/);
assert.ok(manualDeleteApi.indexOf("await supabase.rpc('kdj_admin_manual_delete_pendaftar'") < manualDeleteApi.indexOf('supabase.storage.from(bucket).remove'));
assert.equal(manualDeleteApi.includes('storage_targets:'), false);
assert.match(archiveApi, /kdj_admin_manual_archive_pendaftar/);
assert.doesNotMatch(manualDeleteApi + archiveApi, /export\s+const\s+runtime/);
assert.match(adminPage, /Leads login & belum lengkap/);
assert.match(adminPage, /openManualDeleteModal/);
assert.match(adminPage, /openManualArchiveModal/);
assert.match(portal, /Scan Ijazah SMA \/ MA \/ Pesantren Sederajat/);
assert.doesNotMatch(portal + submitApi + uploadApi, /ijazah_original_confirmed|ORIGINAL_IJAZAH_REQUIRED|SKL tidak diterima|IJAZAH ASLI/i);

const valid = {
 nama_lengkap:'Calon',email:'calon@example.com',tempat_lahir:'Salatiga',tanggal_lahir:'2003-01-01',
 jenis_kelamin:'Laki-laki',nama_orang_tua_wali:'Wali',no_wa_orang_tua_wali:'+6281234567890',
 alamat_lengkap:'Jalan Contoh 1',asal_sekolah:'MA Contoh',tahun_lulus:'2021',
 pilihan_kampus:'University of Jordan',pilihan_jurusan:'Fiqh',passport_status:'BELUM_ADA',
 is_minor:false,parent_consent_granted:false
};
assert.equal(isCalonMahasiswaBiodataComplete(valid), true);
assert.equal(isCalonMahasiswaBiodataComplete({...valid,passport_status:'SUDAH_ADA',no_paspor:''}), false);
assert.equal(isCalonMahasiswaBiodataComplete({...valid,pilihan_jurusan:''}), false);
assert.equal(isCalonMahasiswaBiodataComplete({...valid,pilihan_kampus:'Markaz Lughah (WISE University)',pilihan_jurusan:''}), true);
assert.equal(isCalonMahasiswaBiodataComplete({...valid,tanggal_lahir:'2015-01-01',parent_consent_granted:false}), false);
assert.equal(isCompleteCalonMahasiswa({biodata_complete:false,has_financial_record:true}), true);
assert.equal(isCompleteCalonMahasiswa({biodata_complete:false,has_financial_record:false}), false);
const partitionFixtures = [
 {id:'complete',biodata_complete:true,has_financial_record:false},
 {id:'incomplete',biodata_complete:false,has_financial_record:false},
 {id:'finance-exception',biodata_complete:false,has_financial_record:true}
];
const dataPartition = partitionFixtures.filter((item)=>isCompleteCalonMahasiswa(item,item.has_financial_record));
const leadPartition = partitionFixtures.filter((item)=>!isCompleteCalonMahasiswa(item,item.has_financial_record));
assert.equal(dataPartition.length + leadPartition.length, partitionFixtures.length);
assert.equal(new Set([...dataPartition,...leadPartition].map((item)=>item.id)).size, partitionFixtures.length);
assert.deepEqual(dataPartition.map((item)=>item.id).sort(), ['complete','finance-exception']);
assert.deepEqual(leadPartition.map((item)=>item.id), ['incomplete']);

const db = new PGlite();
const q = (sql, params=[]) => db.query(sql, params);
const row = async (sql, params=[]) => (await q(sql,params)).rows[0];
const id = (n) => '50000000-0000-4000-8000-' + String(n).padStart(12,'0');
const actor = id(900);
const adminOther = id(901);

await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA private;');
await db.exec('CREATE TABLE public.admins(id uuid PRIMARY KEY,role text,is_active boolean DEFAULT true,disabled_at timestamptz);');
await db.exec("CREATE TABLE public.pendaftar(id uuid PRIMARY KEY,no_wa text,email text,status_pendaftaran text DEFAULT 'Leads Baru',nama_lengkap text,nama_leads text,nama_orang_tua_wali text,no_wa_orang_tua_wali text,status_pembayaran text DEFAULT 'Belum Bayar',bukti_bayar_url text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),last_activity_at timestamptz,archived_at timestamptz,archive_source text,archive_reason text);");
await db.exec('CREATE TABLE public.kdj_email_otp_auth(id uuid PRIMARY KEY,email text,email_hash text);');
await db.exec('CREATE TABLE public.jadwal_konsultasi(id uuid PRIMARY KEY,no_wa text);');
await db.exec('CREATE TABLE public.booking_notification_outbox(id uuid PRIMARY KEY,booking_id uuid,recipient_phone text);');
await db.exec('CREATE TABLE public.kdj_lead_retention_legal_holds(id uuid PRIMARY KEY,subject_type text,subject_key text,is_active boolean DEFAULT true,reason text);');
await db.exec('CREATE TABLE public.dokumen_pendaftar(id uuid PRIMARY KEY,pendaftar_id uuid REFERENCES public.pendaftar(id) ON DELETE CASCADE,file_path text);');

const childTables = [
 'kdj_business_event_notification_outbox','kdj_conversation_messages','kdj_departure_installments',
 'kdj_departure_orders','kdj_departure_payment_events','kdj_financial_documents',
 'kdj_handover_sessions','kdj_pendaftar_archive_events','kdj_pendaftar_email_change_events',
 'kdj_registration_events','kdj_registration_payment_events','kdj_registration_payments',
 'kdj_registration_status_notification_outbox','kdj_student_progress','kdj_student_progress_document_events',
 'kdj_student_progress_documents','kdj_student_progress_events','refund_requests'
];
for (const table of childTables) {
 let extra = '';
 const idDefault = table === 'kdj_pendaftar_archive_events' ? ' DEFAULT gen_random_uuid()' : '';
 if (table === 'kdj_financial_documents') extra = ', file_path text';
 if (table === 'kdj_pendaftar_archive_events') extra = ', action text, source text, actor_admin_id uuid, actor_role text, reason text, snapshot_meta jsonb';
 if (table === 'kdj_student_progress_documents') extra = ', object_path text, supersedes_id uuid';
 await db.exec('CREATE TABLE public.' + table + '(id uuid PRIMARY KEY' + idDefault + ', pendaftar_id uuid NOT NULL REFERENCES public.pendaftar(id) ON DELETE RESTRICT' + extra + ')');
}
await db.exec('CREATE TABLE public.kdj_financial_document_outbox(id uuid PRIMARY KEY,document_id uuid REFERENCES public.kdj_financial_documents(id));');
await db.exec('CREATE TABLE public.kdj_financial_document_email_outbox(id uuid PRIMARY KEY,document_id uuid REFERENCES public.kdj_financial_documents(id));');
await db.exec('CREATE TABLE public.kdj_financial_document_email_dispatch_events(id uuid PRIMARY KEY,document_id uuid,email_outbox_id uuid);');

await db.exec("CREATE FUNCTION private.kdj_supported_phone_aliases(p text) RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$ SELECT CASE WHEN p IS NULL THEN ARRAY[]::text[] WHEN p LIKE '08%' THEN ARRAY[p,'62'||substr(p,2),'+62'||substr(p,2)] WHEN p LIKE '62%' THEN ARRAY[p,'+'||p,'0'||substr(p,3)] WHEN p LIKE '+62%' THEN ARRAY[p,'0'||substr(p,4),substr(p,2)] ELSE ARRAY[p] END $fn$;");

const triggerFns = [
 ['kdj_prevent_business_event_notification_hard_delete', 'BEFORE DELETE', 'kdj_business_event_notification_outbox'],
 ['kdj_prevent_conversation_message_mutation', 'BEFORE UPDATE OR DELETE', 'kdj_conversation_messages'],
 ['kdj_prevent_pendaftar_archive_event_mutation', 'BEFORE UPDATE OR DELETE', 'kdj_pendaftar_archive_events'],
 ['kdj_reject_pendaftar_email_change_event_mutation', 'BEFORE UPDATE OR DELETE', 'kdj_pendaftar_email_change_events'],
 ['kdj_prevent_student_progress_document_event_mutation', 'BEFORE UPDATE OR DELETE', 'kdj_student_progress_document_events']
];
for (const [fn, events, table] of triggerFns) {
 await db.exec("CREATE FUNCTION public." + fn + "() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE EXCEPTION 'IMMUTABLE'; END $fn$;");
 await db.exec('CREATE TRIGGER ' + fn + '_test ' + events + ' ON public.' + table + ' FOR EACH ROW EXECUTE FUNCTION public.' + fn + '();');
}
await db.exec(migration);
await db.exec(restoreFunctionSql);
await q("INSERT INTO public.admins(id,role,is_active) VALUES ($1,'Super Admin',true),($2,'Admin Verifikator',true)",[actor,adminOther]);

const applicant = async (n,status='draft_berkas',age='2 years') => {
 const p=id(n);
 await q("INSERT INTO public.pendaftar(id,no_wa,status_pendaftaran,created_at) VALUES ($1,'081234567890',$2,now()-$3::interval)",[p,status,age]);
 return p;
};

const emailLead = await applicant(1);
await q("UPDATE public.pendaftar SET email='lead@example.com' WHERE id=$1",[emailLead]);
await q("INSERT INTO public.kdj_email_otp_auth(id,email,email_hash) VALUES ($1,'lead@example.com',repeat('a',64))",[id(1001)]);
const emailBlockers = (await row('SELECT public.kdj_lead_retention_pendaftar_fk_blockers($1) AS v',[emailLead])).v;
assert.ok(emailBlockers.includes('EMAIL_LINKED') && emailBlockers.includes('EMAIL_OTP_HISTORY'));

const waLead = await applicant(2);
await q("INSERT INTO public.jadwal_konsultasi(id,no_wa) VALUES ($1,'6281234567890')",[id(1002)]);
await q("INSERT INTO public.booking_notification_outbox(id,booking_id,recipient_phone) VALUES ($1,$2,'6281234567890')",[id(1003),id(1002)]);
const waBlockers = (await row('SELECT public.kdj_lead_retention_pendaftar_fk_blockers($1) AS v',[waLead])).v;
assert.ok(waBlockers.includes('BOOKING_SCHEDULE_HISTORY') && waBlockers.includes('BOOKING_NOTIFICATION_HISTORY'));

const financeLead = await applicant(3,'Approved');
await q('INSERT INTO public.kdj_financial_documents(id,pendaftar_id) VALUES ($1,$2)',[id(1004),financeLead]);
await q('INSERT INTO public.kdj_financial_document_outbox(id,document_id) VALUES ($1,$2)',[id(1031),id(1004)]);
await q('INSERT INTO public.kdj_financial_document_email_outbox(id,document_id) VALUES ($1,$2)',[id(1005),id(1004)]);
await q('INSERT INTO public.kdj_financial_document_email_dispatch_events(id,document_id,email_outbox_id) VALUES ($1,$2,$3)',[id(1006),id(1004),id(1005)]);
const financeBlockers = (await row('SELECT public.kdj_lead_retention_pendaftar_fk_blockers($1) AS v',[financeLead])).v;
assert.ok(financeBlockers.includes('FK_KDJ_FINANCIAL_DOCUMENT_OUTBOX'));
assert.ok(financeBlockers.includes('FK_KDJ_FINANCIAL_DOCUMENT_EMAIL_OUTBOX'));
assert.ok(financeBlockers.includes('FK_KDJ_FINANCIAL_DOCUMENT_EMAIL_DISPATCH_EVENTS'));


const manualLead = await applicant(4,'draft_berkas','3 years');
await q("UPDATE public.pendaftar SET email='delete@example.com',nama_lengkap='Nama Contoh',nama_leads='Lead Contoh',nama_orang_tua_wali='Wali Contoh',no_wa_orang_tua_wali='+6281234567891' WHERE id=$1",[manualLead]);
await q("INSERT INTO public.kdj_email_otp_auth(id,email,email_hash) VALUES ($1,'delete@example.com',repeat('b',64))",[id(1007)]);
await q('INSERT INTO public.dokumen_pendaftar(id,pendaftar_id,file_path) VALUES ($1,$2,$3)',[id(1008),manualLead,'private/document.pdf']);
await q('INSERT INTO public.dokumen_pendaftar(id,pendaftar_id,file_path) VALUES ($1,$2,$3)',[id(1028),manualLead,'private/Nama-Contoh/progress.pdf']);
await q('INSERT INTO public.kdj_student_progress_documents(id,pendaftar_id,object_path) VALUES ($1,$2,$3)',[id(1009),manualLead,'https://storage.invalid/signed?token=dummy']);
await q('INSERT INTO public.dokumen_pendaftar(id,pendaftar_id,file_path) VALUES ($1,$2,$3)',[id(1029),manualLead,'private/guardian-081234567891/file.pdf']);
await q('INSERT INTO public.kdj_student_progress_document_events(id,pendaftar_id) VALUES ($1,$2)',[id(1010),manualLead]);
await q('INSERT INTO public.kdj_conversation_messages(id,pendaftar_id) VALUES ($1,$2)',[id(1011),manualLead]);
await q('INSERT INTO public.kdj_business_event_notification_outbox(id,pendaftar_id) VALUES ($1,$2)',[id(1012),manualLead]);
await q("INSERT INTO public.kdj_pendaftar_archive_events(id,pendaftar_id,action,source,actor_admin_id,actor_role,reason) VALUES ($1,$2,'ARCHIVED','MANUAL_ADMIN',$3,'Super Admin','Arsip historis sebelumnya')",[id(1013),manualLead,actor]);
await q('INSERT INTO public.kdj_pendaftar_email_change_events(id,pendaftar_id) VALUES ($1,$2)',[id(1014),manualLead]);
await q('INSERT INTO public.kdj_student_progress(id,pendaftar_id) VALUES ($1,$2)',[id(1015),manualLead]);
await q('INSERT INTO public.kdj_student_progress_events(id,pendaftar_id) VALUES ($1,$2)',[id(1016),manualLead]);
await q('INSERT INTO public.kdj_registration_events(id,pendaftar_id) VALUES ($1,$2)',[id(1017),manualLead]);
await q('INSERT INTO public.kdj_registration_status_notification_outbox(id,pendaftar_id) VALUES ($1,$2)',[id(1018),manualLead]);
await q('INSERT INTO public.kdj_handover_sessions(id,pendaftar_id) VALUES ($1,$2)',[id(1019),manualLead]);
await q("INSERT INTO public.jadwal_konsultasi(id,no_wa) VALUES ($1,'6281234567890')",[id(1020)]);
await q("INSERT INTO public.booking_notification_outbox(id,booking_id,recipient_phone) VALUES ($1,$2,'6281234567890')",[id(1021),id(1020)]);

const preview = (await row('SELECT public.kdj_admin_preview_manual_delete_pendaftar($1,$2) AS v',[actor,manualLead])).v;
assert.equal(preview.eligible,true);
assert.equal(preview.age_days >= 365,true);
assert.equal(preview.is_strict_empty,false);
const deleted = (await row('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5) AS v',[
 actor,manualLead,'Duplikasi Nama Contoh tanpa aktivitas transaksi','HAPUS PERMANEN',false
])).v;
assert.equal(deleted.status,'DELETED');
assert.equal(deleted.age_days >= 365,true);
assert.equal(deleted.storage_file_count,4);
assert.equal(deleted.storage_targets.length,1);
assert.ok(deleted.storage_targets.every((target)=>target.bucket==='berkas_kdj' && !target.path.includes('@') && !target.path.includes('?') && !target.path.toLowerCase().includes('contoh') && !target.path.toLowerCase().includes('nama') && !target.path.includes('081234567891')));
assert.equal((await row('SELECT count(*)::integer AS v FROM public.kdj_admin_manual_delete_log WHERE deleted_pendaftar_id=$1',[manualLead])).v,1);
assert.equal((await row("SELECT count(*)::integer AS v FROM information_schema.columns WHERE table_schema='public' AND table_name='kdj_admin_manual_delete_log' AND column_name ~* '(email|no_wa|nama)'")).v,0);
const safeReason=(await row('SELECT reason AS v FROM public.kdj_admin_manual_delete_log WHERE deleted_pendaftar_id=$1',[manualLead])).v;
assert.ok(!safeReason.includes('nama contoh') && !safeReason.includes('contoh') && !safeReason.includes('delete@example.com') && !safeReason.includes('081234567890'));
assert.ok(safeReason.includes('[nama]') && safeReason.startsWith('ADMIN_REASON_REDACTED:'));
assert.equal((await row('SELECT count(*)::integer AS v FROM public.kdj_email_otp_auth WHERE email=$1',['delete@example.com'])).v,0);
assert.equal((await row('SELECT count(*)::integer AS v FROM public.dokumen_pendaftar WHERE pendaftar_id=$1',[manualLead])).v,0);
assert.equal((await row('SELECT count(*)::integer AS v FROM public.kdj_conversation_messages WHERE pendaftar_id=$1',[manualLead])).v,0);
assert.equal((await row('SELECT count(*)::integer AS v FROM public.jadwal_konsultasi WHERE id=$1',[id(1020)])).v,1);
assert.equal((await row('SELECT count(*)::integer AS v FROM public.booking_notification_outbox WHERE id=$1',[id(1021)])).v,1);

const waDeleteLead = await applicant(5,'Rejected','14 months');
await q("INSERT INTO public.jadwal_konsultasi(id,no_wa) VALUES ($1,'6281234567890')",[id(1022)]);
await q("INSERT INTO public.booking_notification_outbox(id,booking_id,recipient_phone) VALUES ($1,$2,'6281234567890')",[id(1023),id(1022)]);
const deletedWithWa = (await row('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5) AS v',[
 actor,waDeleteLead,'Akun uji coba salah input dan tanpa transaksi','HAPUS PERMANEN',true
])).v;
assert.equal(deletedWithWa.status,'DELETED');
assert.equal((await row('SELECT count(*)::integer AS v FROM public.jadwal_konsultasi WHERE id=$1',[id(1022)])).v,0);
assert.equal((await row('SELECT count(*)::integer AS v FROM public.booking_notification_outbox WHERE id=$1',[id(1023)])).v,0);

const approvedDelete = await applicant(9,'Approved','18 months');
await q("UPDATE public.pendaftar SET email='approved-delete@example.com' WHERE id=$1",[approvedDelete]);
await q("INSERT INTO public.kdj_email_otp_auth(id,email,email_hash) VALUES ($1,'approved-delete@example.com',repeat('c',64))",[id(1030)]);
const approvedDeleted = (await row('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5) AS v',[actor,approvedDelete,'Akun Approved tanpa histori finansial untuk pembersihan','HAPUS PERMANEN',false])).v;
assert.equal(approvedDeleted.status,'DELETED');
const paid = await applicant(6,'Approved');
await q('INSERT INTO public.kdj_registration_payments(id,pendaftar_id) VALUES ($1,$2)',[id(1024),paid]);
const blockedFinance = (await row('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5) AS v',[
 actor,paid,'Akun memiliki histori pembayaran yang wajib dipertahankan','HAPUS PERMANEN',false
])).v;
assert.equal(blockedFinance.status,'BLOCKED');
assert.ok(blockedFinance.blockers.includes('HAS_FINANCIAL_RECORDS'));

const financeHardStopTables = [
  'kdj_registration_payment_events',
  'kdj_departure_orders',
  'kdj_departure_installments',
  'kdj_departure_payment_events',
  'refund_requests'
];
for (let i = 0; i < financeHardStopTables.length; i += 1) {
  const table = financeHardStopTables[i];
  const pendaftarId = await applicant(30 + i, 'Draft');
  await q('INSERT INTO public.' + table + '(id,pendaftar_id) VALUES ($1,$2)', [id(1100 + i), pendaftarId]);
  const blocked = (await row('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5) AS v', [
    actor, pendaftarId, 'Histori finansial wajib dipertahankan untuk audit', 'HAPUS PERMANEN', false
  ])).v;
  assert.equal(blocked.status, 'BLOCKED', table + ' must be a hard stop');
  assert.ok(blocked.blockers.includes('HAS_FINANCIAL_RECORDS'));
}
const legacyStatusLead = await applicant(36);
await q("UPDATE public.pendaftar SET status_pembayaran='Menunggu Verifikasi' WHERE id=$1", [legacyStatusLead]);
const blockedLegacyStatus = (await row('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5) AS v', [
  actor, legacyStatusLead, 'Status pembayaran legacy harus dipertahankan', 'HAPUS PERMANEN', false
])).v;
assert.equal(blockedLegacyStatus.status, 'BLOCKED');
const legacyReceiptLead = await applicant(37);
await q("UPDATE public.pendaftar SET bukti_bayar_url='legacy/receipt.pdf' WHERE id=$1", [legacyReceiptLead]);
const blockedLegacyReceipt = (await row('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5) AS v', [
  actor, legacyReceiptLead, 'Bukti pembayaran legacy harus dipertahankan', 'HAPUS PERMANEN', false
])).v;
assert.equal(blockedLegacyReceipt.status, 'BLOCKED');

const legal = await applicant(7);
await q("INSERT INTO public.kdj_lead_retention_legal_holds(id,subject_type,subject_key,is_active,reason) VALUES ($1,'PENDAFTAR',md5($2::text),true,'Legal hold')",[id(1025),legal]);
const blockedLegal = (await row('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5) AS v',[
 actor,legal,'Akun sedang ditahan dalam pemeriksaan legal aktif','HAPUS PERMANEN',false
])).v;
assert.equal(blockedLegal.status,'BLOCKED');
assert.ok(blockedLegal.blockers.includes('LEGAL_HOLD'));

const archiveLead = await applicant(8,'Approved');
await q('INSERT INTO public.kdj_registration_payments(id,pendaftar_id) VALUES ($1,$2)',[id(1026),archiveLead]);
await q('INSERT INTO public.kdj_financial_documents(id,pendaftar_id) VALUES ($1,$2)',[id(1027),archiveLead]);
await q('INSERT INTO public.dokumen_pendaftar(id,pendaftar_id,file_path) VALUES ($1,$2,$3)',[id(1028),archiveLead,'private/archive.pdf']);
const archived = (await row('SELECT public.kdj_admin_manual_archive_pendaftar($1,$2,$3) AS v',[
 actor,archiveLead,'Arsipkan akun untuk menjaga histori administrasi dan finansial'
])).v;
assert.equal(archived.status,'ARCHIVED');
assert.equal((await row('SELECT archive_source AS v FROM public.pendaftar WHERE id=$1',[archiveLead])).v,'MANUAL_ADMIN');
assert.equal((await row('SELECT archived_at IS NOT NULL AS v FROM public.pendaftar WHERE id=$1',[archiveLead])).v,true);
assert.equal((await row('SELECT count(*)::integer AS v FROM public.kdj_registration_payments WHERE pendaftar_id=$1',[archiveLead])).v,1);
assert.equal((await row('SELECT count(*)::integer AS v FROM public.kdj_financial_documents WHERE pendaftar_id=$1',[archiveLead])).v,1);
assert.equal((await row('SELECT count(*)::integer AS v FROM public.dokumen_pendaftar WHERE pendaftar_id=$1',[archiveLead])).v,1);
assert.equal((await row("SELECT count(*)::integer AS v FROM public.kdj_pendaftar_archive_events WHERE pendaftar_id=$1 AND action='ARCHIVED' AND source='MANUAL_ADMIN'",[archiveLead])).v,1);
const restored = (await row('SELECT public.kdj_admin_restore_archived_pendaftar($1,$2,$3,$4) AS v', [
  archiveLead, actor, 'Super Admin', 'Pulihkan akun arsip untuk memverifikasi histori restore'
])).v;
assert.equal(restored.success, true);
assert.equal((await row('SELECT archived_at IS NULL AS v FROM public.pendaftar WHERE id=$1', [archiveLead])).v, true);
assert.equal((await row('SELECT archive_source IS NULL AND archive_reason IS NULL AS v FROM public.pendaftar WHERE id=$1', [archiveLead])).v, true);
assert.equal((await row("SELECT count(*)::integer AS v FROM public.kdj_pendaftar_archive_events WHERE pendaftar_id=$1 AND action='RESTORED' AND source='MANUAL_ADMIN'", [archiveLead])).v, 1);
const rejectedArchiveLead = await applicant(38, 'Rejected');
const rejectedArchived = (await row('SELECT public.kdj_admin_manual_archive_pendaftar($1,$2,$3) AS v', [
  actor, rejectedArchiveLead, 'Akun Rejected perlu disimpan tanpa menghapus histori terkait'
])).v;
assert.equal(rejectedArchived.status, 'ARCHIVED');
assert.equal((await row('SELECT archive_source AS v FROM public.pendaftar WHERE id=$1', [rejectedArchiveLead])).v, 'MANUAL_ADMIN');
const draftArchiveLead = await applicant(39, 'Draft');
const draftArchived = (await row('SELECT public.kdj_admin_manual_archive_pendaftar($1,$2,$3) AS v', [
  actor, draftArchiveLead, 'Draft harus dapat dipindahkan ke arsip manual oleh Super Admin'
])).v;
assert.equal(draftArchived.status, 'ARCHIVED');

for (const [index, status] of ['Draft', 'Submitted', 'Revisi Diajukan', 'Leads Baru'].entries()) {
  const statusLead = await applicant(40 + index, status, '20 months');
  const statusDeleted = (await row('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5) AS v', [
    actor, statusLead, 'Status bebas dan umur lebih dari dua belas bulan', 'HAPUS PERMANEN', false
  ])).v;
  assert.equal(statusDeleted.status, 'DELETED', 'Manual delete must accept status ' + status);
  assert.equal(statusDeleted.age_days >= 365, true);
}
const recentLead = await applicant(55, 'Draft', '1 day');
const recentPreview = (await row('SELECT public.kdj_admin_preview_manual_delete_pendaftar($1,$2) AS v', [actor, recentLead])).v;
assert.equal(recentPreview.eligible, true);
assert.equal(recentPreview.age_days < 365, true);
const recentDeleted = (await row('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5) AS v', [
  actor, recentLead, 'Pembersihan akun baru tanpa aktivitas terkait', 'HAPUS PERMANEN', false
])).v;
assert.equal(recentDeleted.status, 'DELETED');

const guardedLead = await applicant(50);
await q('INSERT INTO public.kdj_conversation_messages(id,pendaftar_id) VALUES ($1,$2)', [id(1150), guardedLead]);
await q('INSERT INTO public.kdj_business_event_notification_outbox(id,pendaftar_id) VALUES ($1,$2)', [id(1151), guardedLead]);
await q('INSERT INTO public.kdj_pendaftar_archive_events(id,pendaftar_id) VALUES ($1,$2)', [id(1152), guardedLead]);
await assert.rejects(q('UPDATE public.kdj_conversation_messages SET pendaftar_id=pendaftar_id WHERE id=$1', [id(1150)]),
  (error) => error.message.includes('CONVERSATION_MESSAGE_APPEND_ONLY'));
await assert.rejects(q('DELETE FROM public.kdj_conversation_messages WHERE id=$1', [id(1150)]),
  (error) => error.message.includes('CONVERSATION_MESSAGE_APPEND_ONLY'));
await assert.rejects(q('DELETE FROM public.kdj_business_event_notification_outbox WHERE id=$1', [id(1151)]),
  (error) => error.message.includes('BUSINESS_EVENT_NOTIFICATION_OUTBOX_APPEND_ONLY'));
await assert.rejects(q('DELETE FROM public.kdj_pendaftar_archive_events WHERE id=$1', [id(1152)]),
  (error) => error.message.includes('PENDAFTAR_ARCHIVE_EVENT_APPEND_ONLY'));

await assert.rejects(q('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5)',[
 adminOther,id(999),'Admin non-Super tidak boleh menghapus akun','HAPUS PERMANEN',false
]),(error)=>error.code==='42501');
await assert.rejects(q('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5)',[
 actor,archiveLead,'pendek','HAPUS PERMANEN',false
]),(error)=>error.code==='22023');
await assert.rejects(q('SELECT public.kdj_admin_manual_delete_pendaftar($1,$2,$3,$4,$5)',[
 actor,archiveLead,'Alasan sudah cukup panjang tetapi frasa salah','HAPUS DATA',false
]),(error)=>error.code==='22023');
await assert.rejects(q('UPDATE public.kdj_admin_manual_delete_log SET reason=reason WHERE deleted_pendaftar_id=$1',[manualLead]),
 (error)=>error.message.includes('ADMIN_MANUAL_DELETE_LOG_APPEND_ONLY'));
await assert.rejects(q('DELETE FROM public.kdj_admin_manual_delete_log WHERE deleted_pendaftar_id=$1',[manualLead]),
 (error)=>error.message.includes('ADMIN_MANUAL_DELETE_LOG_APPEND_ONLY'));

const acl = await row("SELECT c.relrowsecurity AS rls,(SELECT count(*)::integer FROM pg_catalog.pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,has_table_privilege('anon',c.oid,'SELECT') AS anon_read,has_table_privilege('authenticated',c.oid,'INSERT') AS auth_insert,has_table_privilege('service_role',c.oid,'SELECT') AS service_read,has_table_privilege('service_role',c.oid,'INSERT') AS service_insert,has_table_privilege('service_role',c.oid,'UPDATE') AS service_update,has_table_privilege('service_role',c.oid,'DELETE') AS service_delete FROM pg_catalog.pg_class c WHERE c.oid='public.kdj_admin_manual_delete_log'::regclass");
assert.equal(acl.rls,true);
assert.equal(acl.policies,0);
for (const key of ['anon_read','auth_insert','service_read','service_insert','service_update','service_delete']) assert.equal(acl[key],false);
const contextAcl = await row("SELECT c.relrowsecurity AS rls,(SELECT count(*)::integer FROM pg_catalog.pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS service_crud FROM pg_catalog.pg_class c WHERE c.oid='public.kdj_admin_manual_delete_context'::regclass");
assert.equal(contextAcl.rls,true);
assert.equal(contextAcl.policies,0);
assert.equal(contextAcl.service_crud,false);

for (const signature of [
 'public.kdj_admin_preview_manual_delete_pendaftar(uuid,uuid)',
 'public.kdj_admin_manual_delete_pendaftar(uuid,uuid,text,text,boolean)',
 'public.kdj_admin_manual_archive_pendaftar(uuid,uuid,text)',
 'public.kdj_lead_retention_pendaftar_fk_blockers(uuid)'
]) {
 const rpc = await row("SELECT p.prosecdef AS security_definer,has_function_privilege('anon',$1,'EXECUTE') AS anon_exec,has_function_privilege('authenticated',$1,'EXECUTE') AS auth_exec,has_function_privilege('service_role',$1,'EXECUTE') AS service_exec,p.proconfig AS config FROM pg_catalog.pg_proc p WHERE p.oid=$1::regprocedure",[signature]);
 assert.equal(rpc.security_definer,true);
 assert.equal(rpc.anon_exec,false);
 assert.equal(rpc.auth_exec,false);
 assert.equal(rpc.service_exec,true);
 assert.ok((rpc.config||[]).some((v)=>v.replace(/\s/g,'')==='search_path=""'));
}
console.log('[PASS] PGlite empty-lead blockers: EMAIL_LINKED, EMAIL_OTP_HISTORY, normalized WA booking and finance email outbox/dispatch.');
console.log('[PASS] PGlite manual delete: all statuses/ages, scoped append-only exceptions, redacted audit/storage paths, OTP/docs and optional WA cleanup.');
console.log('[PASS] PGlite LEGAL_HOLD/finance blockers, Super Admin guard, reason/phrase validation and immutable audit.');
console.log('[PASS] PGlite archive preserves finance/docs; existing MANUAL_ADMIN restore appends RESTORED history; RPC/table ACL enforced.');
console.log('[PASS] Helper split partition and Ijazah UI/API contracts.');
await db.close();
