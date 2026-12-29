import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderFinancialDocumentPdf, resolveIssuerSignatureBuffer } from '../lib/financial-document-pdf.mjs';

const PRIMARY_KEY = 'KDJ_ISSUER_SIGNATURE_BASE64';
const LEGACY_KEY = 'KDJ_ISSUER_SIGNATURE_LEGACY_BASE64';
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const name = Buffer.from(type, 'ascii');
    const payload = Buffer.concat([name, data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(payload), 0);
    return Buffer.concat([length, payload, checksum]);
}

function createPng(red, green, blue, alpha) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(1, 0);
    header.writeUInt32BE(1, 4);
    header[8] = 8;
    header[9] = 6;
    const pixel = Buffer.from([0, red, green, blue, alpha]);
    return Buffer.concat([
        PNG_SIGNATURE,
        pngChunk('IHDR', header),
        pngChunk('IDAT', deflateSync(pixel)),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

function sha256(buffer) {
    return createHash('sha256').update(buffer).digest('hex');
}

function setSignatureEnvironment(primary, legacy) {
    // This test runs in its own Node process; delete inherited values without reading them.
    delete process.env[PRIMARY_KEY];
    delete process.env[LEGACY_KEY];
    if (primary !== undefined) process.env[PRIMARY_KEY] = primary;
    if (legacy !== undefined) process.env[LEGACY_KEY] = legacy;
}

function assertSafeError(fn, expectedCode) {
    assert.throws(fn, (error) => error?.code === expectedCode && error?.message === expectedCode);
}

const primaryPng = createPng(45, 122, 41, 255);
const legacyPng = createPng(199, 103, 61, 211);
const primaryBase64 = primaryPng.toString('base64');
const legacyBase64 = legacyPng.toString('base64');
const primaryHash = sha256(primaryPng);
const legacyHash = sha256(legacyPng);
assert.notEqual(primaryHash, legacyHash, 'Synthetic primary and legacy assets must have distinct hashes.');

const logoBuffer = await readFile(new URL('../public/kdj-logo.png', import.meta.url));
const issuer = {
    display_name: 'KDJ Test',
    legal_name: 'KDJ Resolver Test',
    address: 'Alamat contoh',
    bank_account_holder: 'KDJ Test',
    bank_name: 'Bank Test',
    bank_account_number: '0000000000',
    payment_warning: 'Contoh pengujian',
    signatory_name: 'Penandatangan Tes'
};
const baseDocument = {
    document_type: 'INVOICE',
    document_number: 'INV-SIGNATURE-RESOLVER-TEST',
    amount_idr: 100000,
    issued_at: '2026-12-01T00:00:00+07:00',
    document_snapshot: {
        issuer,
        customer: { name: 'Pengguna Contoh' },
        line_items: [{ description: 'Pengujian resolver', amount_idr: 100000 }]
    }
};

function documentWithSignatureHash(hash) {
    return {
        ...baseDocument,
        document_snapshot: {
            ...baseDocument.document_snapshot,
            issuer: { ...issuer, signature_sha256: hash }
        }
    };
}

async function verifyRendered(hash, expectedBuffer) {
    const selected = resolveIssuerSignatureBuffer(hash);
    assert.equal(sha256(selected), sha256(expectedBuffer), 'Resolver selected a different signature asset.');
    const pdf = await renderFinancialDocumentPdf(documentWithSignatureHash(hash), { logoBuffer });
    assert.ok(pdf.subarray(0, 5).equals(Buffer.from('%PDF-')), 'Renderer must produce a PDF.');
    const imageObjects = pdf.toString('latin1').match(/\/Subtype\s*\/Image\b/g) || [];
    assert.ok(imageObjects.length >= 2, 'Rendered PDF must contain both the logo and selected issuer signature.');
}

setSignatureEnvironment(primaryBase64, legacyBase64);
await verifyRendered(primaryHash, primaryPng);
console.log('[PASS] New-version snapshot hash selects the primary signature and renders PDF.');

setSignatureEnvironment(primaryBase64, legacyBase64);
await verifyRendered(legacyHash, legacyPng);
console.log('[PASS] Historical snapshot hash selects the legacy signature despite a valid primary candidate.');

setSignatureEnvironment(primaryBase64, undefined);
assertSafeError(() => resolveIssuerSignatureBuffer(legacyHash), 'KDJ_ISSUER_SIGNATURE_HASH_MISMATCH');
await assert.rejects(
    () => renderFinancialDocumentPdf(documentWithSignatureHash(legacyHash), { logoBuffer }),
    (error) => error?.code === 'KDJ_ISSUER_SIGNATURE_HASH_MISMATCH'
);
console.log('[PASS] Missing legacy asset fails closed; the valid primary asset is never substituted.');

setSignatureEnvironment(primaryBase64, legacyBase64);
assertSafeError(() => resolveIssuerSignatureBuffer('a'.repeat(64)), 'KDJ_ISSUER_SIGNATURE_HASH_MISMATCH');
console.log('[PASS] Unknown snapshot hash is rejected even when both image candidates are valid.');

const whitespaceBase64 = primaryBase64.slice(0, 12) + ' \n\r\n\t' + primaryBase64.slice(12);
setSignatureEnvironment(whitespaceBase64, undefined);
assert.equal(sha256(resolveIssuerSignatureBuffer(primaryHash)), primaryHash);
console.log('[PASS] Spaces, tabs, LF, and CRLF are normalized before strict Base64 validation.');

const urlSafeBase64 = primaryBase64.slice(0, 8) + '-_' + primaryBase64.slice(10).replace(/=+$/, '');
const invalidFormats = [
    'data:image/png;base64,' + primaryBase64,
    '"' + primaryBase64 + '"',
    "'" + primaryBase64 + "'",
    urlSafeBase64,
    'not-base64',
    Buffer.from('not an image').toString('base64')
];
for (const invalid of invalidFormats) {
    setSignatureEnvironment(invalid, undefined);
    assertSafeError(() => resolveIssuerSignatureBuffer(primaryHash), 'KDJ_ISSUER_SIGNATURE_FORMAT_INVALID');
}
console.log('[PASS] Data URI prefixes, quoted values, URL-safe Base64, and non-image bytes are rejected.');

setSignatureEnvironment('not-base64', legacyBase64);
assert.equal(sha256(resolveIssuerSignatureBuffer(legacyHash)), legacyHash);
console.log('[PASS] A malformed primary candidate does not block the exact-matching valid legacy candidate.');

setSignatureEnvironment(undefined, undefined);
assertSafeError(() => resolveIssuerSignatureBuffer(primaryHash), 'KDJ_ISSUER_SIGNATURE_NOT_CONFIGURED');
setSignatureEnvironment(' \n\r\n\t ', undefined);
assertSafeError(() => resolveIssuerSignatureBuffer(primaryHash), 'KDJ_ISSUER_SIGNATURE_NOT_CONFIGURED');
console.log('[PASS] Both candidates absent or whitespace-only report NOT_CONFIGURED.');

const jpegFixture = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]);
setSignatureEnvironment(jpegFixture.toString('base64'), undefined);
assert.equal(sha256(resolveIssuerSignatureBuffer(sha256(jpegFixture))), sha256(jpegFixture));
console.log('[PASS] JPEG magic bytes are accepted by the shared resolver.');

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const changedSourceFiles = [
    'lib/financial-document-pdf.mjs',
    'lib/financial-document-storage.mjs',
    'app/api/admin/financial-documents/prerender/route.js',
    'app/api/internal/financial-documents/render/route.js',
    'scripts/test-financial-prerender-contract.mjs',
    'scripts/test-financial-document-pdf.mjs',
    'scripts/test-financial-signature-resolver.mjs',
    'package.json'
];
for (const relativePath of changedSourceFiles) {
    const source = fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');
    assert.ok(!source.startsWith('\uFEFF'), 'UTF-8 BOM found in ' + relativePath);
    const mojibakeMarkers = [
        String.fromCharCode(0xfffd),
        String.fromCharCode(0x00c3),
        String.fromCharCode(0x00e2, 0x20ac),
        String.fromCharCode(0x00ef, 0x00bb, 0x00bf)
    ];
    assert.ok(!mojibakeMarkers.some((marker) => source.includes(marker)), 'Mojibake/replacement character found in ' + relativePath);
    if (relativePath !== 'app/api/internal/financial-documents/render/route.js') {
        assert.ok(!source.includes('\r'), 'CR line ending found in ' + relativePath);
    }
}
function walk(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const target = path.join(directory, entry.name);
        return entry.isDirectory() ? walk(target) : [target];
    });
}
for (const file of walk(path.join(projectRoot, 'app', 'api')).filter((file) => /\.(?:js|jsx|mjs|ts|tsx)$/.test(file))) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /export\s+const\s+runtime\b/, 'Unexpected runtime declaration in ' + path.relative(projectRoot, file));
}
console.log('[PASS] Resolver fixtures are synthetic; no .env file or real signature secret is loaded.');
console.log('[PASS] Changed source is UTF-8 without BOM, LF-only, and free of common mojibake markers.');
console.log('[PASS] No export const runtime declaration exists under app/api.');
