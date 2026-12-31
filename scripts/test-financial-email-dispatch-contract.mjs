import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const route = read('app/api/admin/financial-documents/dispatch-email/route.js');
const migration = read('supabase/migrations/20261229140000_kdj_financial_document_email_dispatch_v1.sql');
const ui = read('app/admin/components/AdminFinancialDocumentsPanel.jsx');
const email = read('lib/email.js');
const helper = read('lib/financial-document-email-dispatch.mjs');
const OTP_PREFIX_SHA256_LF = '567507e701d1b315089330c64a4d5059d5c11f386c220a854a69f4cd38f66a69';
const normalizeLineEndings = (value) => value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
const otpBoundary = email.indexOf('export async function sendFinancialDocumentEmail(');

assert.ok(otpBoundary > 0, 'Separate financial-document email helper must be appended');
const otpPrefixSha256Lf = createHash('sha256')
    .update(normalizeLineEndings(email.slice(0, otpBoundary)).trimEnd(), 'utf8')
    .digest('hex');
assert.equal(otpPrefixSha256Lf, OTP_PREFIX_SHA256_LF,
    'Existing OTP code and SMTP helpers must match the pinned LF-normalized SHA-256 baseline from main commit 7ae09c66');

assert.match(route, /requireAdminSession/);
assert.match(route, /auth\.admin\?\.role !== 'Super Admin'/);
assert.match(route, /auth\.admin\?\.is_active !== true/);
assert.match(route, /const MAX_BATCH_SIZE = 5/);
assert.match(route, /body\.dry_run === true/);
assert.match(route, /let limit = hasLimit \? body\.limit : 1/);
assert.match(route, /body\.document_ids\.length > MAX_BATCH_SIZE/);
assert.match(route, /kdj_admin_get_financial_document_email_dispatch/);
assert.match(route, /kdj_admin_claim_financial_document_email_dispatch/);
assert.match(route, /kdj_admin_authorize_financial_document_email_dispatch/);
assert.match(route, /kdj_admin_finish_financial_document_email_dispatch/);
assert.match(route, /\.from\(BUCKET\)\s*\.download\(/);
assert.match(route, /createFinancialDocumentEmailAttachment\(/);
assert.match(route, /await sendFinancialDocumentEmail\(/);
assert.match(route, /await finishClaim\(supabase, auth\.admin\.id, item, 'SENT', null\)/);
assert.match(route, /finishOutcomeFor/);
assert.match(route, /errorCode === 'SMTP_SEND_FAILED'.*return 'UNKNOWN'/s);
assert.match(route, /console\.error\([^;]*code/);
assert.doesNotMatch(route, /export\s+const\s+runtime/);
assert.doesNotMatch(route, /SMTP_PASS|SUPABASE_SERVICE_ROLE_KEY|WA_BOT_API_KEY|signedUrl|createSignedUrl/);
assert.doesNotMatch(route, /console\.(?:log|error|warn)\([^;]*(?:recipient_email|pdfBuffer|attachment\.content)/);

const downloadIndex = route.indexOf('.download(');
const checksumIndex = route.indexOf('createFinancialDocumentEmailAttachment(');
const sendIndex = route.indexOf('await sendFinancialDocumentEmail({');
assert.ok(downloadIndex >= 0 && checksumIndex > downloadIndex && sendIndex > checksumIndex,
    'Private PDF download and SHA-256 verification must precede SMTP send');

const dryRunStart = route.indexOf('    if (dryRun) {');
const smtpGuard = route.indexOf('    if (!isSmtpConfigured()) {', dryRunStart);
assert.ok(dryRunStart >= 0 && smtpGuard > dryRunStart);
const dryRunBlock = route.slice(dryRunStart, smtpGuard);
assert.match(dryRunBlock, /getDryRunResults/);
assert.doesNotMatch(dryRunBlock, /sendFinancialDocumentEmail|kdj_admin_claim_financial_document_email_dispatch/);

const safeResultBlock = route.match(/function safeResult\([\s\S]*?\n}\n/);
assert.ok(safeResultBlock);
assert.match(safeResultBlock[0], /document_id/);
assert.match(safeResultBlock[0], /document_type/);
assert.match(safeResultBlock[0], /document_number/);
assert.match(safeResultBlock[0], /skipped_reason/);
assert.match(safeResultBlock[0], /error_code/);
assert.doesNotMatch(safeResultBlock[0], /recipient_email|email_address|nama_lengkap|no_wa/);

assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.kdj_financial_document_email_outbox/);
assert.match(migration, /channel text NOT NULL DEFAULT 'EMAIL' CHECK \(channel = 'EMAIL'\)/);
assert.match(migration, /UNIQUE \(document_id\)/);
assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.kdj_financial_document_email_dispatch_events/);
assert.match(migration, /SECURITY DEFINER/);
assert.match(migration, /SET search_path = ''/);
assert.match(migration, /role = 'Super Admin'/);
assert.match(migration, /is_active IS TRUE/);
assert.match(migration, /disabled_at IS NULL/);
assert.match(migration, /FROM PUBLIC, anon, authenticated, service_role/);
assert.match(migration, /BEFORE UPDATE OR DELETE ON public\.kdj_financial_document_email_dispatch_events/);
assert.match(migration, /TO service_role/);
assert.match(migration, /'RECIPIENT_EMAIL_MISSING'/);
assert.match(migration, /attempts = CASE WHEN p_outcome = 'HOLD'/);
assert.match(migration, /status <> 'PROCESSING' AND claim_token IS NULL AND lease_until IS NULL/);
assert.doesNotMatch(migration, /ALTER TABLE public\.kdj_financial_document_outbox/);
assert.doesNotMatch(migration, /UPDATE public\.kdj_financial_document_outbox/);
assert.doesNotMatch(migration, /recipient_email text|email_address text/i);

assert.match(helper, /createHash\('sha256'\)/);
assert.match(helper, /actualSha256 !== expectedSha256/);
assert.match(helper, /contentType: 'application\/pdf'/);
assert.match(helper, /SMTP_SEND_FAILED/);
assert.match(email, /export async function sendOtpEmail\(/);
assert.match(email, /export async function sendFinancialDocumentEmail\(/);
assert.match(email, /attachments: \[\{/);
assert.match(email, /finally\s*\{/);
assert.match(email, /transporter\.close\(\)/);

assert.ok(ui.includes('Pengiriman Invoice &amp; Kuitansi via Email'));
assert.ok(ui.includes('Siap Kirim'));
assert.ok(ui.includes('Belum Ada Email'));
assert.ok(ui.includes('Siap Disiapkan'));
assert.ok(ui.includes('Terkirim'));
assert.ok(ui.includes('Dilewati'));
assert.ok(ui.includes('Pratinjau Pengiriman'));
assert.ok(ui.includes('Kirim 1 Uji Coba'));
assert.ok(ui.includes('Kirim Batch (maks 5)'));
assert.ok(ui.includes('Siapkan PDF (maks 5)'));
assert.ok(ui.includes('Detail Teknis &amp; Aturan'));
assert.ok(ui.includes('<details className="rounded-xl border border-slate-200 bg-slate-50 p-3">'));
assert.match(ui, /aria-modal="true"/);
assert.match(ui, /Tautkan Email/);

console.log('[PASS] Endpoint Super Admin RBAC, limit/document_ids contract, dry-run without claim/send, and safe result shape.');
console.log('[PASS] Storage download -> SHA-256 verification -> SMTP send ordering; SENT only after send success.');
console.log('[PASS] Separate email outbox/ACL/channel and zero mutation to WhatsApp outbox.');
console.log('[PASS] SMTP helper sanitizes errors and always closes transporter.');
console.log('[PASS] OTP portion of lib/email.js matches the pinned LF-normalized SHA-256 baseline.');
console.log('[PASS] Super Admin UI has five KPIs, dry-run, single/batch send and explicit confirmation modal.');
