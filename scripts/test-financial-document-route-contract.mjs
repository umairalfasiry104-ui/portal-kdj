import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const downloadRoute = fs.readFileSync(new URL('app/api/financial-documents/[id]/download/route.js', root), 'utf8');
const internalRoute = fs.readFileSync(new URL('app/api/internal/financial-documents/render/route.js', root), 'utf8');
const list = fs.readFileSync(new URL('app/components/FinancialDocumentsList.jsx', root), 'utf8');
const adminPanel = fs.readFileSync(new URL('app/admin/components/AdminFinancialDocumentsPanel.jsx', root), 'utf8');
const adminPage = fs.readFileSync(new URL('app/admin/page.js', root), 'utf8');

assert.ok(downloadRoute.includes('getUserSession'));
assert.ok(downloadRoute.includes("query = query.eq('pendaftar_id', ownerId)"));
assert.ok(downloadRoute.includes('actualHash !== rendered.sha256'));
assert.ok(downloadRoute.includes('ISSUER_SIGNATURE_NOT_CONFIGURED'));
assert.ok(downloadRoute.includes('ISSUER_ASSET_VERSION_MISMATCH'));
assert.ok(downloadRoute.includes('status: 409'));
assert.ok(downloadRoute.includes('status: 503'));
assert.ok(internalRoute.includes('timingSafeEqual'));
assert.ok(internalRoute.includes('KDJ_ISSUER_SIGNATURE_NOT_CONFIGURED'));
assert.ok(internalRoute.includes('signatureNotConfigured ? 503 : assetVersionMismatch ? 409 : 500'));
assert.ok(list.includes('/api/financial-documents'));
assert.ok(list.includes('download'));
assert.ok(!list.includes('ΓÇö') && !list.includes('ΓÇó'));
assert.ok(!adminPanel.includes('ΓÇö') && !adminPanel.includes('ΓÇó'));
assert.ok(adminPage.includes("adminUser?.role === 'Super Admin'"));
assert.ok(adminPage.includes('setFinancialDocumentInfo'));
assert.ok(adminPage.includes('/api/financial-documents?pendaftar_id='));
console.log('PASS: Financial document route/UI authorization and missing-signature contract.');
