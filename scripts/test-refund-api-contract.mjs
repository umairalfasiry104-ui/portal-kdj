import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const adminList = read('app/api/admin/refunds/route.js');
const decision = read('app/api/admin/refunds/[id]/decision/route.js');
const transfer = read('app/api/admin/refunds/[id]/transfer/route.js');
const evidence = read('app/api/admin/refunds/[id]/evidence/route.js');
const applicant = read('app/api/refunds/route.js');
const helper = read('lib/refund-evidence-storage.mjs');
const migration = read('supabase/migrations/20261228130000_kdj_refund_requests_v1.sql');
const paymentRoute = read('app/api/departure-payments/route.js');

assert.match(adminList, /export async function GET\(/);
assert.match(adminList, /export async function POST\(/);
assert.match(adminList, /kdj_admin_create_refund_request/);
assert.match(adminList, /departure\.payment\.review/);
assert.match(adminList, /deduction_evidence_filename/);
assert.match(adminList, /transfer_proof_filename/);
assert.match(adminList, /order_lifecycle_status/);
assert.match(adminList, /pendaftarId/);
assert.doesNotMatch(adminList, /deduction_evidence_path|transfer_proof_path|deduction_evidence_sha256|transfer_proof_sha256/);
assert.match(decision, /export async function POST\(/);
assert.match(decision, /REFUND_DECISION_REASON_REQUIRED/);
assert.match(decision, /kdj_admin_decide_refund_request/);
assert.match(transfer, /export async function POST\(/);
assert.match(transfer, /kdj_admin_complete_refund_transfer/);
assert.match(evidence, /export async function POST\(/);
assert.match(evidence, /export async function GET\(/);
assert.match(evidence, /createRefundEvidenceSignedUrl/);
assert.match(evidence, /expectedPrefix/);
assert.match(evidence, /REFUND_ADMIN_ROLE_REQUIRED/);

assert.match(applicant, /export async function GET\(/);
assert.doesNotMatch(applicant, /export async function POST\(/);
assert.doesNotMatch(applicant, /storage_path|evidence_path|signed_url|sha256|createSignedUrl/i);
assert.match(applicant, /\.eq\('pendaftar_id', session\.sub\)/);
assert.match(helper, /kdj-refund-evidence/);
assert.match(helper, /MAX_APPLICANT_DOCUMENT_SIZE_BYTES/);
assert.match(helper, /hasApplicantDocumentMagicBytes/);
assert.match(helper, /createHash\('sha256'\)/);
assert.match(helper, /createSignedUrl\(objectPath, REFUND_EVIDENCE_SIGNED_URL_TTL_SECONDS\)/);

assert.match(migration, /refund_policy text NOT NULL DEFAULT 'NON_REFUNDABLE'/);
assert.match(migration, /CREATE UNIQUE INDEX kdj_departure_orders_one_active_per_applicant_uidx/);
assert.match(migration, /WHERE order_lifecycle_status = 'ACTIVE'/);
assert.match(migration, /CREATE TABLE public\.refund_requests/);
assert.match(migration, /kdj_admin_create_refund_request/);
assert.match(migration, /REFUND_TRANSFERRED/);
assert.match(migration, /REFUND_DEDUCTION_EVIDENCE_REQUIRED_BEFORE_APPROVAL/);
assert.match(migration, /refund_request_id', v_refund\.id/);
assert.match(paymentRoute, /\.eq\('order_lifecycle_status', 'ACTIVE'\)/);

console.log('[PASS] D-04a API and storage contract: admin endpoints/RPCs, applicant read-only scope, private evidence helper, ACTIVE order lookup.');
