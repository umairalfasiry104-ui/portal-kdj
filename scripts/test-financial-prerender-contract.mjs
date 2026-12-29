import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const route = fs.readFileSync(path.join(root, 'app/api/admin/financial-documents/prerender/route.js'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261229130000_kdj_admin_financial_doc_prerender_list_v1.sql'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'app/admin/components/AdminFinancialDocumentsPanel.jsx'), 'utf8');
const page = fs.readFileSync(path.join(root, 'app/admin/page.js'), 'utf8');

assert.match(route, /requireAdminSession/);
assert.match(route, /auth\.admin\?\.role !== 'Super Admin'/);
assert.match(route, /auth\.admin\?\.is_active === false/);
assert.match(route, /FINANCIAL_PRERENDER_FORBIDDEN/);
assert.match(route, /jsonError\([^\n]*403, 'FINANCIAL_PRERENDER_FORBIDDEN'/);
assert.match(route, /const rawBody = await request\.text\(\)/);
assert.match(route, /const MAX_BATCH_SIZE = 5/);
assert.match(route, /const limit = hasLimit \? body\.limit : MAX_BATCH_SIZE/);
assert.match(route, /body\.document_ids\.length > MAX_BATCH_SIZE/);
assert.match(route, /ensureFinancialDocumentPdf\(supabase, document\)/);
assert.match(route, /kdj_admin_prepare_financial_document_prerender/);
assert.doesNotMatch(route, /WA_BOT_API_KEY|INTERNAL_API_KEY|x-kdj-bot-api-key|\/api\/internal\/financial-documents\/render/);
assert.doesNotMatch(route, /createFinancialDocumentSignedUrl|signedUrl|download_url|expires_at/);
assert.doesNotMatch(route, /kdj_financial_document_outbox|status\s*:\s*['"]SENT['"]|\.update\(\s*\{[^}]*SENT/s);
assert.doesNotMatch(route, /export\s+const\s+runtime/);
assert.match(route, /document_id:\s*documentId/);
assert.match(route, /document_type:\s*documentType/);
assert.match(route, /error_code:\s*errorCode/);
assert.match(route, /console\.error\([^;]*mapped/);
assert.match(route, /console\.error\([^;]*safeErrorCode/);

const result = route.match(/function resultRow[\s\S]*?return\s*\{([\s\S]*?)\};/);
assert.ok(result);
for (const key of ['document_id','document_type','status','ok','error_code']) {
 assert.ok(result[1].includes(key + ':') || new RegExp('\\b' + key + ',').test(result[1]), 'Sanitized response property ' + key + ' missing');
}
assert.match(migration, /SECURITY DEFINER/);
assert.match(migration, /SET search_path = ''/);
assert.match(migration, /role = 'Super Admin'/);
assert.match(migration, /is_active IS TRUE/);
assert.match(migration, /status IN \('ISSUED', 'PAID'\)/);
assert.match(migration, /status = 'SUPERSEDED'/);
assert.match(migration, /outbox_failed IS TRUE/);
assert.match(migration, /rendered_at IS NOT NULL/);
assert.doesNotMatch(migration, /UPDATE public\.kdj_financial_document_outbox/);

assert.match(ui, /adminRole === 'Super Admin'/);
assert.match(ui, /Pre-Render PDF Belum Terbuat/);
assert.match(ui, /Render Batch \(maks 5\)/);
assert.match(ui, /ready_to_render/);
assert.match(ui, /already_rendered/);
assert.match(ui, /excluded/);
assert.match(page, /adminRole=\{adminUser\?\.role\}/);
assert.equal((page.match(/<AdminFinancialDocumentsPanel\b/g) || []).length, 1, 'Only one financial documents panel should be mounted');
assert.doesNotMatch(page, /export\s+const\s+runtime/);

console.log('[PASS] Super Admin endpoint auth, five-document cap, direct PDF helper and sanitized result contract.');
console.log('[PASS] Superseded/failed/rendered guards; outbox status has no mutation path; no secret or signed URL path.');
console.log('[PASS] Admin UI is gated to Super Admin and shows summary, Render Batch, and sanitized outcomes.');
