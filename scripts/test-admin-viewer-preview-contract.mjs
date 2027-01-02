import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACADEMIC_DOCUMENT_MIME_TYPES,
  createAdminAcademicPreviewResponse,
  toViewerAcademicDocumentDto
} from '../lib/admin-academic-preview.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const pendaftarId = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const pdfBytes = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);

function rolePermission(role, permission) {
  return permission === 'dokumen.academic.read' &&
    ['Super Admin', 'Admin Verifikator', 'Admin Viewer'].includes(role);
}

function makeSupabase({ document, file }) {
  const filters = {};
  let downloadedPath = null;
  const supabase = {
    from(table) {
      assert.equal(table, 'dokumen_pendaftar');
      return {
        select(columns) {
          assert.match(columns, /pendaftar_id/);
          return this;
        },
        eq(column, value) {
          filters[column] = value;
          return this;
        },
        async maybeSingle() {
          if (
            document &&
            filters.id === document.id &&
            filters.pendaftar_id === document.pendaftar_id
          ) {
            return { data: document, error: null };
          }
          return { data: null, error: null };
        }
      };
    },
    storage: {
      from(bucket) {
        assert.equal(bucket, 'berkas_kdj');
        return {
          async download(objectPath) {
            downloadedPath = objectPath;
            return { data: file, error: null };
          }
        };
      }
    }
  };
  return { supabase, filters, getDownloadedPath: () => downloadedPath };
}

const defaultDocument = {
  id: documentId,
  pendaftar_id: pendaftarId,
  jenis_dokumen: 'ijazah',
  file_path: 'private/ijazah-sample.pdf',
  status_dokumen: 'pending'
};

async function preview({
  role = 'Admin Viewer',
  requestUrl = 'https://portal.example.test/api/admin/preview',
  requestedPendaftarId = pendaftarId,
  requestedDocumentId = documentId,
  document = defaultDocument,
  file = new Blob([pdfBytes], { type: 'application/pdf' })
} = {}) {
  const fake = makeSupabase({ document, file });
  const response = await createAdminAcademicPreviewResponse({
    request: new Request(requestUrl),
    pendaftarId: requestedPendaftarId,
    documentId: requestedDocumentId,
    admin: role ? { id: 'admin-1', role } : null,
    hasAdminPermission: rolePermission,
    getSupabaseAdmin: () => fake.supabase,
    storageBucket: 'berkas_kdj',
    extractStorageObjectPath: (storedPath) => {
      if (typeof storedPath !== 'string' || !storedPath || storedPath.includes('..')) return null;
      return storedPath;
    }
  });
  return { response, fake };
}

// Recursive JSON contract: no signed URL, storage path, object path, or token field
// may be present anywhere in a Viewer response.
function assertNoRawStorageReference(value, location = '$') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoRawStorageReference(item, `${location}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') {
    if (typeof value === 'string') {
      assert.doesNotMatch(value, /\/storage\/v1\/object\/(?:sign|authenticated)|[?&](?:token|access_token)=/i, `raw storage credential at ${location}`);
      assert.doesNotMatch(value, /^https?:\/\//i, `external/raw URL at ${location}`);
    }
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    assert.doesNotMatch(key, /^(?:file_path|object_path|storage_path|download_url|signed_url|token|access_token)$/i, `raw storage field at ${location}.${key}`);
    assertNoRawStorageReference(nested, `${location}.${key}`);
  }
}

const viewerDto = toViewerAcademicDocumentDto(defaultDocument, pendaftarId);
assert.deepEqual(
  Object.keys(viewerDto).sort(),
  ['created_at', 'id', 'jenis_dokumen', 'mime_type', 'preview_url', 'status_dokumen', 'updated_at'].sort()
);
assert.equal(viewerDto.mime_type, 'application/pdf');
assert.match(viewerDto.preview_url, /^\/api\/admin\/pendaftar\//);

const simulatedAdminPendaftarViewerResponse = {
  success: true,
  data: [{ id: pendaftarId, dokumen_pendaftar: [viewerDto] }]
};
const simulatedUploadDokumenViewerResponse = {
  success: true,
  documents: [viewerDto],
  pendaftar: { id: pendaftarId, no_wa: '08xxxxxxxxxx' }
};
assertNoRawStorageReference(simulatedAdminPendaftarViewerResponse);
assertNoRawStorageReference(simulatedUploadDokumenViewerResponse);

const pendaftarRoute = read('app/api/admin/pendaftar/route.js');
const uploadRoute = read('app/api/upload-dokumen/route.js');
const studentProgressRoute = read('app/api/student-progress/route.js');
const departureDocumentProxyRoute = read('app/api/student-progress/[documentId]/download/route.js');
assert.match(pendaftarRoute, /toViewerAcademicDocumentDto/);
assert.match(pendaftarRoute, /role === 'Admin Viewer'/);
assert.match(pendaftarRoute, /dokumen_pendaftar:\s*academicDocs/);
assert.match(uploadRoute, /toViewerAcademicDocumentDto/);
assert.ok(uploadRoute.includes("const isViewer = adminRole?.role === 'Admin Viewer'"));
assert.match(read('lib/admin-academic-preview.mjs'), /preview_url/);
assert.match(pendaftarRoute, /createSignedStorageUrl/);
assert.match(uploadRoute, /createSignedStorageUrl/);

const security = read('lib/security.js');
const viewerPermissions = security.match(/'Admin Viewer': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const consultantPermissions = security.match(/'Admin Konsultan': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
const financePermissions = security.match(/'Admin Keuangan': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
assert.match(viewerPermissions, /dokumen\.academic\.read/);
assert.doesNotMatch(viewerPermissions, /departure\.documents\.(read|manage)/);
assert.doesNotMatch(consultantPermissions, /dokumen\.academic\.read/);
assert.match(financePermissions, /pendaftar\.biodata\.read/);
assert.doesNotMatch(financePermissions, /pendaftar\.verification\.read|pendaftar\.verification\.write|dokumen\.academic\.read|dokumen\.academic\.review/);
assert.doesNotMatch(consultantPermissions, /departure\.documents\.(read|manage)/);
assert.doesNotMatch(financePermissions, /departure\.documents\.(read|manage)/);
const verifierPermissions = security.match(/'Admin Verifikator': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';
assert.match(verifierPermissions, /departure\.documents\.read/);
assert.match(verifierPermissions, /departure\.documents\.manage/);
assert.match(studentProgressRoute, /getAdminContext\(req, 'departure\.documents\.read'\)/);
assert.match(departureDocumentProxyRoute, /hasAdminPermission\(auth\.admin, 'departure\.documents\.read'\)/);
assert.match(departureDocumentProxyRoute, /document\.document_status !== 'PUBLISHED'/);
assert.match(departureDocumentProxyRoute, /document\.is_current !== true/);

const proxyRoute = read('app/api/admin/pendaftar/[pendaftarId]/dokumen/[documentId]/preview/route.js');
const helperSource = read('lib/admin-academic-preview.mjs');
assert.match(proxyRoute, /requireAdminSession\(request\)/);
assert.match(proxyRoute, /hasAdminPermission/);
assert.match(proxyRoute, /createAdminAcademicPreviewResponse/);
assert.match(helperSource, /\.eq\('id', documentId\)[\s\S]*?\.eq\('pendaftar_id', pendaftarId\)/);
assert.match(helperSource, /storage[\s\S]*?\.download\(objectPath\)/);
assert.match(helperSource, /new Response\(file\.stream\(\)/);
assert.match(helperSource, /Content-Disposition': 'inline'/);
assert.match(helperSource, /X-Content-Type-Options': 'nosniff'/);
assert.match(helperSource, /Cache-Control': 'no-store, no-cache, must-revalidate, private'/);
assert.match(helperSource, /X-Frame-Options': 'SAMEORIGIN'/);
assert.match(helperSource, /Content-Security-Policy': "frame-ancestors 'self'"/);

const nextConfig = read('next.config.mjs');
assert.match(nextConfig, /X-Frame-Options', value: 'DENY'/);
assert.match(nextConfig, /api\/admin\/pendaftar\/:pendaftarId\/dokumen\/:documentId\/preview/);
assert.match(nextConfig, /X-Frame-Options', value: 'SAMEORIGIN'/);
assert.match(nextConfig, /frame-ancestors 'self'/);

const adminPage = read('app/admin/page.js');
const previewComponent = read('app/admin/components/AdminAcademicDocumentPreview.jsx');
assert.match(adminPage, /AdminAcademicDocumentPreview/);
assert.match(adminPage, /role === 'Admin Viewer'/);
assert.match(adminPage, /setAcademicPreviewDocument/);
assert.match(previewComponent, /<iframe/);
assert.match(previewComponent, /#toolbar=0&navpanes=0/);
assert.match(previewComponent, /<img/);
assert.match(previewComponent, /onContextMenu/);
assert.match(previewComponent, /Memuat preview dokumen/);
assert.match(previewComponent, /role="alert"/);

// Proxy negative/positive contracts with isolated Supabase stubs.
let result = await preview({ role: null });
assert.equal(result.response.status, 401, 'Unauthenticated requests must be rejected.');
for (const role of ['Admin Konsultan', 'Admin Keuangan']) {
  result = await preview({ role });
  assert.equal(result.response.status, 403, `${role} must be denied academic previews.`);
}

result = await preview({
  role: 'Admin Viewer',
  requestedPendaftarId: '33333333-3333-4333-8333-333333333333'
});
assert.equal(result.response.status, 404, 'Mismatched applicant ownership must not reveal a document.');

for (const query of ['download=1', 'print=1', 'export=1', 'mode=attachment']) {
  result = await preview({
    role: 'Admin Viewer',
    requestUrl: `https://portal.example.test/api/admin/preview?${query}`
  });
  assert.equal(result.response.status, 403, `Viewer action ${query} must be forbidden.`);
}

result = await preview({
  role: 'Admin Viewer',
  file: new Blob(['<html>not a document</html>'], { type: 'text/html' })
});
assert.equal(result.response.status, 415, 'Unsupported MIME must be rejected.');

for (const role of ['Admin Viewer', 'Admin Verifikator', 'Super Admin']) {
  result = await preview({ role });
  assert.equal(result.response.status, 200, `${role} should retain academic preview access.`);
  assert.equal(result.response.headers.get('content-type'), 'application/pdf');
  assert.equal(result.response.headers.get('content-disposition'), 'inline');
  assert.equal(result.response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(result.response.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, private');
  assert.equal(result.response.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(result.response.headers.get('content-security-policy'), "frame-ancestors 'self'");
  assert.ok(result.fake.getDownloadedPath(), 'The private object path should be used only server-side.');
  const content = new Uint8Array(await result.response.arrayBuffer());
  assert.deepEqual(content, pdfBytes);
}

assert.equal(ACADEMIC_DOCUMENT_MIME_TYPES.pdf, 'application/pdf');

const imageCases = [
  { mimeType: 'image/jpeg', bytes: [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10] },
  { mimeType: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }
];
for (const imageCase of imageCases) {
  const imageResult = await preview({
    role: 'Admin Viewer',
    file: new Blob([Uint8Array.from(imageCase.bytes)], { type: imageCase.mimeType })
  });
  assert.equal(imageResult.response.status, 200, `${imageCase.mimeType} should be previewable.`);
  assert.equal(imageResult.response.headers.get('content-type'), imageCase.mimeType);
}

console.log('[PASS] Viewer JSON contracts recursively exclude raw Storage URLs, object paths, and token fields.');
console.log('[PASS] Admin Viewer remains academic preview-only and is denied departure-document access; only Super Admin/Verifikator may read/manage departure documents.');
console.log('[PASS] Proxy blocks IDOR and Viewer download/print/export intents; unsupported MIME/signatures are rejected.');
console.log('[PASS] Private Storage files stream inline with no-store, nosniff, and same-origin framing headers.');
