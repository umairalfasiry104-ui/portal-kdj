import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const route = fs.readFileSync(path.join(root, 'app/api/admin/financial-documents/prerender/route.js'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261229130000_kdj_admin_financial_doc_prerender_list_v1.sql'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'app/admin/components/AdminFinancialDocumentsPanel.jsx'), 'utf8');
const page = fs.readFileSync(path.join(root, 'app/admin/page.js'), 'utf8');
const nextConfig = fs.readFileSync(path.join(root, 'next.config.mjs'), 'utf8');
const storage = fs.readFileSync(path.join(root, 'lib/financial-document-storage.mjs'), 'utf8');
const pdfRenderer = fs.readFileSync(path.join(root, 'lib/financial-document-pdf.mjs'), 'utf8');
const internalRoute = fs.readFileSync(path.join(root, 'app/api/internal/financial-documents/render/route.js'), 'utf8');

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
assert.match(pdfRenderer, /export function resolveIssuerSignatureBuffer/);
assert.match(pdfRenderer, /KDJ_ISSUER_SIGNATURE_BASE64/);
assert.match(pdfRenderer, /KDJ_ISSUER_SIGNATURE_LEGACY_BASE64/);
assert.match(pdfRenderer, /resolveIssuerSignatureBuffer\(issuer\.signature_sha256\)/);
assert.doesNotMatch(storage, /if\s*\(!process\.env\.KDJ_ISSUER_SIGNATURE_BASE64\)/);
assert.match(storage, /renderFinancialDocumentPdf\(document\)/);
assert.match(internalRoute, /ensureFinancialDocumentPdf\(supabase, document\)/);
assert.doesNotMatch(internalRoute, /process\.env\.KDJ_ISSUER_SIGNATURE_(?:BASE64|LEGACY_BASE64)/);
assert.match(route, /kdj_admin_prepare_financial_document_prerender/);
assert.doesNotMatch(route, /WA_BOT_API_KEY|INTERNAL_API_KEY|x-kdj-bot-api-key|\/api\/internal\/financial-documents\/render/);
assert.doesNotMatch(route, /createFinancialDocumentSignedUrl|signedUrl|download_url|expires_at/);
assert.doesNotMatch(route, /kdj_financial_document_outbox|status\s*:\s*['"]SENT['"]|\.update\(\s*\{[^}]*SENT/s);
assert.doesNotMatch(route, /export\s+const\s+runtime/);
assert.match(nextConfig, /cacheComponents:\s*true/);
assert.match(nextConfig, /outputFileTracingIncludes:\s*\{/);
assert.match(nextConfig, /['\"]\/api\/admin\/financial-documents\/prerender['\"]:\s*\[['\"]\.\/public\/kdj-logo\.png['\"]\]/);
assert.match(nextConfig, /['\"]\/api\/internal\/financial-documents\/render['\"]:\s*\[['\"]\.\/public\/kdj-logo\.png['\"]\]/);
assert.match(route, /document_id:\s*documentId/);
assert.match(route, /document_type:\s*documentType/);
assert.match(route, /error_code:\s*errorCode/);
assert.match(route, /console\.error\([^;]*mapped/);
assert.match(route, /console\.error\([^;]*safeErrorCode/);
for (const code of ['KDJ_ISSUER_SIGNATURE_NOT_CONFIGURED','SIGNATURE_LEGACY_NOT_CONFIGURED','SIGNATURE_FORMAT_INVALID','SIGNATURE_HASH_MISMATCH','PDF_FONT_ASSET_MISSING','PDF_LOGO_ASSET_MISSING','STORAGE_UPLOAD_FAILED','MARK_RENDERED_RPC_FAILED','STORED_PDF_CHECKSUM_FAILED','PDF_LOGO_ASSET_INVALID','RENDER_HELPER_FAILED']) {
  assert.ok(route.includes(code), 'Safe error classification missing: ' + code);
}
assert.match(route, /console\.error\([^;]*code/);
assert.doesNotMatch(route, /console\.error\([^;]*error\.message/);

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
assert.ok(ui.includes('Persiapan PDF Invoice &amp; Kuitansi'));
assert.ok(ui.includes('Siapkan PDF (maks 5)'));
assert.match(ui, /ready_to_render/);
assert.match(ui, /excluded/);
assert.ok(ui.includes('Detail Teknis &amp; Aturan'), 'Technical skip/render rules must be inside a closed details section.');
assert.ok(ui.includes('processingReasonLabel(item.error_code)'));
const separator = String.fromCharCode(0x00b7);
assert.ok(ui.includes(separator), 'Pre-render dot separator missing');
assert.ok(!ui.includes("{item.document_type || 'Dokumen'} " + separator + " {item.status || '?'}"), 'Raw document status must not be shown in the summary card.');
assert.ok(ui.includes('berhasil ' + separator + ' {preRenderResults'), 'Pre-render result summary separator missing');
assert.ok(!ui.includes('berhasil ? {preRenderResults'), 'Literal question mark remains in result summary');
assert.ok(!ui.includes('} ? {item.status'), 'Literal question mark remains between type and status');
assert.ok(!ui.includes(' ? Jatuh tempo '), 'Literal question mark remains in due-date separator');
assert.ok(!ui.includes(' ? Lunas '), 'Literal question mark remains in paid-date separator');
assert.doesNotMatch(ui, /berhasil \? .*gagal\/dilewati/);
assert.doesNotMatch(ui, /item\.document_type \|\| 'Dokumen'\} \? \{item\.status/);
assert.match(page, /adminRole=\{adminUser\?\.role\}/);
assert.equal((page.match(/<AdminFinancialDocumentsPanel\b/g) || []).length, 1, 'Only one financial documents panel should be mounted');
assert.doesNotMatch(page, /export\s+const\s+runtime/);

console.log('[PASS] Super Admin endpoint auth, five-document cap, shared SHA-256 signature resolver and sanitized result contract.');
console.log('[PASS] Superseded/failed/rendered guards; outbox status has no mutation path; no secret or signed URL path.');
console.log('[PASS] Admin UI is gated to Super Admin and shows Indonesian summary, capped PDF preparation, closed technical rules, and sanitized outcomes.');
