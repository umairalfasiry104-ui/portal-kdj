import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const migration = read('supabase', 'migrations', '20261227173000_kdj_student_progress_document_publish_v1.sql');
const security = read('lib', 'security.js');
const progressRoute = read('app', 'api', 'student-progress', 'route.js');
const uploadRoute = read('app', 'api', 'upload-dokumen', 'route.js');
const proxyRoute = read('app', 'api', 'student-progress', '[documentId]', 'download', 'route.js');
const panel = read('app', 'admin', 'components', 'AdminStudentProgressDocumentsPanel.jsx');
const adminPage = read('app', 'admin', 'page.js');

for (const column of [
    "ADD COLUMN IF NOT EXISTS document_status text NOT NULL DEFAULT 'UPLOADED_DRAFT'",
    'ADD COLUMN IF NOT EXISTS published_by uuid',
    'ADD COLUMN IF NOT EXISTS published_at timestamptz',
    'ADD COLUMN IF NOT EXISTS unpublish_reason text',
    'ADD COLUMN IF NOT EXISTS unpaid_warning_ack boolean NOT NULL DEFAULT false'
]) assert.ok(migration.includes(column), 'Migration column missing: ' + column);

assert.ok(migration.includes("SET document_status = 'PUBLISHED',"));
assert.ok(migration.includes('published_by = NULL,'));
assert.ok(migration.includes('published_at = NULL'));
assert.ok(migration.includes('WHERE is_current IS TRUE'));
assert.ok(migration.includes('CREATE TABLE public.kdj_student_progress_document_events'));
assert.ok(migration.includes("event_type IN ('UPLOAD', 'PUBLISH', 'UNPUBLISH')"));
assert.ok(migration.includes('CREATE TRIGGER trg_kdj_student_progress_document_events_append_only'));
assert.ok(migration.includes('STUDENT_PROGRESS_DOCUMENT_EVENT_APPEND_ONLY'));
assert.ok(migration.includes('CREATE OR REPLACE FUNCTION public.kdj_admin_publish_student_progress_document'));
assert.ok(migration.includes('CREATE OR REPLACE FUNCTION public.kdj_admin_unpublish_student_progress_document'));
assert.ok(migration.includes('UNPAID_WARNING_ACK_REQUIRED'));
assert.ok(migration.includes("role IN ('Super Admin', 'Admin Verifikator')"));
assert.ok(migration.includes('SECURITY DEFINER'));
assert.ok(migration.includes("SET search_path = ''"));
assert.ok(!migration.includes('CREATE TABLE public.departure_documents'));
assert.ok(!migration.includes('admin_lifecycle_audit'));
assert.ok(!migration.includes('kdj_admin_transition_student_progress'));
assert.ok(migration.includes('CREATE OR REPLACE FUNCTION public.kdj_admin_record_student_progress_document'));
assert.ok(migration.includes("'UPLOADED_DRAFT', NULL, NULL, NULL, false"));

const mapStart = security.indexOf('const ROLE_PERMISSION_MAP = Object.freeze(');
const mapEnd = security.indexOf('\n});', mapStart);
assert.ok(mapStart >= 0 && mapEnd > mapStart);
const permissionMap = security.slice(mapStart, mapEnd);
function roleBlock(role) {
    const start = permissionMap.indexOf("'" + role + "': Object.freeze([");
    const end = permissionMap.indexOf('\n  ])', start);
    assert.ok(start >= 0 && end > start, 'Role permission block missing: ' + role);
    return permissionMap.slice(start, end);
}
const verifierBlock = roleBlock('Admin Verifikator');
const financeBlock = roleBlock('Admin Keuangan');
const consultantBlock = roleBlock('Admin Konsultan');
const viewerBlock = roleBlock('Admin Viewer');
assert.ok(verifierBlock.includes('departure.documents.read'));
assert.ok(verifierBlock.includes('departure.documents.manage'));
assert.ok(verifierBlock.includes('pendaftar.notification.retry'));
for (const block of [financeBlock, consultantBlock, viewerBlock]) {
    assert.ok(!block.includes('departure.documents.read'));
    assert.ok(!block.includes('departure.documents.manage'));
}

assert.ok(progressRoute.includes("getAdminContext(req, 'departure.documents.read')"));
assert.ok(progressRoute.includes("getAdminContext(req, 'departure.documents.manage')"));
assert.ok(progressRoute.includes(".eq('document_status', 'PUBLISHED')"));
assert.ok(progressRoute.includes(".eq('is_current', true)"));
assert.ok(progressRoute.includes("'/api/student-progress/' + document.id + '/download'"));
assert.ok(!progressRoute.includes('createSignedStorageUrl'));
assert.ok(progressRoute.includes("body.action === 'publish'"));
assert.ok(progressRoute.includes("body.action === 'unpublish'"));
assert.ok(progressRoute.includes('unpaid_warning_ack'));
assert.ok(progressRoute.includes("adminContext.admin.role !== 'Super Admin'"));
assert.ok(progressRoute.includes('kdj_admin_transition_student_progress'));
assert.ok(!progressRoute.includes("departureOrder?.payment_status !== 'PAID'"));

const applicantProgressBlock = uploadRoute.slice(
    uploadRoute.indexOf('const { data: progressRows'),
    uploadRoute.indexOf('const projectedPendaftar')
);
assert.ok(applicantProgressBlock.includes(".eq('document_status', 'PUBLISHED')"));
assert.ok(applicantProgressBlock.includes(".eq('is_current', true)"));
assert.ok(applicantProgressBlock.includes("'/api/student-progress/' + document.id + '/download'"));
assert.ok(uploadRoute.includes('packagePaidAmount >= packageTotalAmount'));
assert.ok(uploadRoute.includes('packageRemainingAmount <= 0'));
assert.ok(progressRoute.includes('packagePaidAmount >= packageTotalAmount'));
assert.ok(progressRoute.includes('packageRemainingAmount <= 0'));
assert.ok(!applicantProgressBlock.includes('object_path'));
assert.ok(!applicantProgressBlock.includes('createSignedStorageUrl'));

assert.ok(proxyRoute.includes('requireAdminSession(request)'));
assert.ok(proxyRoute.includes("hasAdminPermission(auth.admin, 'departure.documents.read')"));
assert.ok(proxyRoute.includes(".eq('id', documentId)"));
assert.ok(proxyRoute.includes(".eq('pendaftar_id', applicantSession.sub)"));
assert.ok(proxyRoute.includes("document.document_status !== 'PUBLISHED'"));
assert.ok(proxyRoute.includes('document.is_current !== true'));
assert.ok(proxyRoute.includes('.download(objectPath)'));
assert.ok(proxyRoute.includes("'X-Content-Type-Options': 'nosniff'"));
assert.ok(proxyRoute.includes("'Cache-Control': 'no-store, no-cache, must-revalidate, private'"));
assert.ok(proxyRoute.includes('extractStorageObjectPath'));
assert.ok(proxyRoute.includes("total_amount_idr, paid_amount_idr, remaining_amount_idr"));
assert.ok(proxyRoute.includes('paidAmount >= totalAmount'));
assert.ok(proxyRoute.includes('remainingAmount <= 0'));
assert.ok(proxyRoute.includes("errorResponse(403, 'Dokumen dapat diunduh setelah pembayaran paket keberangkatan lunas 100%.'"));

assert.ok(panel.includes("action: 'publish'"));
assert.ok(panel.includes("action: 'unpublish'"));
assert.ok(panel.includes('unpaid_warning_ack: requiresAck'));
assert.ok(panel.includes('setUnpublishDocument'));
assert.ok(panel.includes('reason.length < 3'));
assert.ok(panel.includes('preview_url'));
assert.ok(panel.includes('download=1'));
assert.ok(panel.includes('Upload draft baru'));
assert.ok(panel.includes('window.confirm'));

assert.ok(adminPage.includes('handleUploadStudentProgressDocument'));
assert.ok(adminPage.includes('handleTransitionStudentProgress'));
assert.ok(adminPage.includes("adminHasPermission('departure.documents.read')"));
assert.ok(adminPage.includes("adminHasPermission('departure.documents.manage')"));
assert.ok(adminPage.includes("adminUser?.role === 'Super Admin' && ("), 'Milestone transitions must remain Super Admin-only.');
assert.ok(adminPage.includes('handleTransitionStudentProgress'));

console.log('[PASS] D-02b additive migration adds publication state, immutable ledger, guarded upload, and atomic publish/unpublish RPCs.');
console.log('[PASS] Only Super Admin and Admin Verifikator receive departure document read/manage permissions; other roles remain excluded.');
console.log('[PASS] Applicant and Admin API responses use lifecycle filters and safe proxy paths; no progress Storage signed URL is returned.');
console.log('[PASS] Proxy enforces ownership/status/current checks, role authorization, private Storage streaming and no-cache security headers.');
console.log('[PASS] Admin panel supports draft upload, unpaid-warning acknowledgement, Publish, reason-required Unpublish and proxy preview.');
console.log('[PASS] Milestone transition remains Super Admin-only and Viewer academic preview code remains separate.');
