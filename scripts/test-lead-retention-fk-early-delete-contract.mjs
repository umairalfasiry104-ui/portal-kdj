import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n');
const migration = read('supabase/migrations/20261229110000_kdj_lead_retention_fk_and_early_delete_v1.sql');
const route = read('app/api/admin/pendaftar/[pendaftarId]/delete-empty/route.js');
const page = read('app/admin/page.js');

assert.match(migration, /^BEGIN;/m);
assert.match(migration, /COMMIT;/);
assert.match(migration, /CREATE OR REPLACE FUNCTION public\.kdj_lead_retention_pendaftar_fk_blockers/);
const requiredRelations = [
  'dokumen_pendaftar',
  'kdj_business_event_notification_outbox',
  'kdj_conversation_messages',
  'kdj_departure_installments',
  'kdj_departure_orders',
  'kdj_departure_payment_events',
  'kdj_financial_documents',
  'kdj_handover_sessions',
  'kdj_pendaftar_archive_events',
  'kdj_registration_events',
  'kdj_registration_payment_events',
  'kdj_registration_payments',
  'kdj_registration_status_notification_outbox',
  'kdj_student_progress',
  'kdj_student_progress_document_events',
  'kdj_student_progress_documents',
  'kdj_student_progress_events',
  'refund_requests'
];
for (const table of requiredRelations) {
  assert.match(migration, new RegExp('FROM public\\.' + table + ' x WHERE x\\.pendaftar_id = p_pendaftar_id'), table + ' needs an explicit FK blocker.');
}
assert.match(migration, /JOIN public\.kdj_financial_documents d ON d\.id = o\.document_id/);
assert.match(migration, /FK_KDJ_FINANCIAL_DOCUMENT_OUTBOX/);
assert.match(migration, /FK_KDJ_PENDAFTAR_EMAIL_CHANGE_EVENTS/);
assert.match(migration, /ALTER FUNCTION public\.kdj_system_prepare_lead_retention_batch\(\)\s+RENAME TO/);
assert.match(migration, /ALTER FUNCTION public\.kdj_admin_execute_lead_retention_batch\(uuid, uuid, text\)\s+RENAME TO/);
assert.match(migration, /CREATE OR REPLACE FUNCTION public\.kdj_system_prepare_lead_retention_batch\(\)/);
assert.match(migration, /CREATE OR REPLACE FUNCTION public\.kdj_admin_execute_lead_retention_batch/);
assert.match(migration, /RELATED_FK_BLOCKED:/);
assert.match(migration, /FOR UPDATE/);
assert.match(migration, /CREATE OR REPLACE FUNCTION public\.kdj_admin_preview_empty_lead_early/);
assert.match(migration, /CREATE OR REPLACE FUNCTION public\.kdj_admin_delete_empty_lead_early/);
assert.match(migration, /p_confirmation IS DISTINCT FROM 'HAPUS DATA'/);
assert.match(migration, /created_at <= pg_catalog\.now\(\) - interval '12 months'/);
assert.match(migration, /retention_tier text NOT NULL DEFAULT 'EARLY_MANUAL_EMPTY'/);
assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /REVOKE ALL ON TABLE public\.kdj_lead_retention_early_manual_delete_log\s+FROM PUBLIC, anon, authenticated, service_role/);
assert.match(migration, /BEFORE UPDATE OR DELETE ON public\.kdj_lead_retention_early_manual_delete_log/);
assert.match(migration, /pg_advisory_xact_lock/);
assert.match(migration, /kdj_lead_retention_legal_hold_subject_lock/);

assert.match(route, /export async function GET\(/);
assert.match(route, /export async function POST\(/);
assert.match(route, /requireAdminSession/);
assert.match(route, /auth\.admin\?\.role !== 'Super Admin'/);
assert.match(route, /kdj_admin_preview_empty_lead_early/);
assert.match(route, /kdj_admin_delete_empty_lead_early/);
assert.match(route, /reason\.length < 10 \|\| reason\.length > 500/);
assert.match(route, /body\.confirmation !== CONFIRMATION_PHRASE/);
assert.match(route, /LEAD_DELETE_BLOCKED/);
assert.match(route, /archive_path/);
assert.doesNotMatch(route, /export const runtime/);
assert.doesNotMatch(route, /console\.(?:log|warn|error)\([^\n]*(?:body|payload|email|no_wa)/i);

assert.match(page, /Hapus Lead Kosong/);
assert.match(page, /Buka Arsip \(#17\)/);
assert.match(page, /HAPUS DATA/);
assert.match(page, /Alasan Penghapusan/);
assert.match(page, /openEarlyDeleteModal/);
assert.match(page, /handleEarlyDeleteLead/);
assert.match(page, /delete-empty/);
assert.match(page, /selectedUser\.status_pendaftaran === 'Leads Baru'/);
assert.match(page, /earlyDeletePreview\?\.eligible/);

console.log('[PASS] Forward migration explicitly blocks all direct inbound FKs, financial outbox relation, and email audit.');
console.log('[PASS] PR #18 >=12-month workflow is wrapped without changing the historical migration; FK blockers become explicit BLOCKED codes.');
console.log('[PASS] EARLY_MANUAL_EMPTY is Super Admin-only, under-12-month, empty-only, legal-hold-aware, and append-only.');
console.log('[PASS] API precheck/delete and Super Admin UI modal expose blocker reasons and Archive (#17) shortcut.');
