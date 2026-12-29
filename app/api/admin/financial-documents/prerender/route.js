import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';
import { ensureFinancialDocumentPdf } from '@/lib/financial-document-storage.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BATCH_SIZE = 5;

function jsonError(message, status, code) {
  return NextResponse.json({ success: false, code, message }, {
    status,
    headers: { 'Cache-Control': 'no-store' }
  });
}

async function authorize(request) {
  const auth = await requireAdminSession(request);
  if (!auth.authorized) return { ok: false, response: auth.response };
  if (auth.admin?.role !== 'Super Admin' || auth.admin?.is_active === false) {
    return {
      ok: false,
      response: jsonError('Pre-render PDF hanya dapat digunakan Super Admin aktif.', 403, 'FINANCIAL_PRERENDER_FORBIDDEN')
    };
  }
  return { ok: true, admin: auth.admin };
}

function safeErrorCode(error) {
  // Inspect details only for allowlisted classification; never log raw messages or paths.
  const details = [error?.safeCode, error?.code, error?.message, error?.path].filter(Boolean).join(' ');

  if (details.includes('KDJ_ISSUER_SIGNATURE_NOT_CONFIGURED')) return 'KDJ_ISSUER_SIGNATURE_NOT_CONFIGURED';
  if (details.includes('KDJ_ISSUER_SIGNATURE_LEGACY_NOT_CONFIGURED')) return 'SIGNATURE_LEGACY_NOT_CONFIGURED';
  if (/KDJ_ISSUER_SIGNATURE_HASH_MISMATCH/i.test(details)) return 'SIGNATURE_HASH_MISMATCH';
  if (/KDJ_ISSUER_SIGNATURE_(?:BASE64_INVALID|FORMAT_INVALID)|KDJ_ISSUER_SIGNATURE_BASE64|Signature asset must be/i.test(details)) return 'SIGNATURE_FORMAT_INVALID';
  if (error?.code === 'ENOENT' && (details.includes('Helvetica.afm') || details.includes('/data/') || details.includes('standard-fonts'))) return 'PDF_FONT_ASSET_MISSING';
  if (error?.code === 'ENOENT' && details.toLowerCase().includes('kdj-logo.png')) return 'PDF_LOGO_ASSET_MISSING';
  if (/Financial PDF upload failed:|FINANCIAL_DOCUMENT_PDF_UPLOAD_FAILED/i.test(details)) return 'STORAGE_UPLOAD_FAILED';
  if (/Failed to persist financial PDF metadata:|FINANCIAL_DOCUMENT_PDF_METADATA_FAILED/i.test(details)) return 'MARK_RENDERED_RPC_FAILED';
  if (/Stored financial PDF is missing or its checksum|STORED_PDF_CHECKSUM_FAILED/i.test(details)) return 'STORED_PDF_CHECKSUM_FAILED';
  if (/KDJ_LOGO_ASSET_HASH_MISMATCH|Logo asset must/i.test(details)) return 'PDF_LOGO_ASSET_INVALID';
  if (details.includes('FINANCIAL_DOCUMENT_PDF_TOO_LARGE')) return 'FINANCIAL_DOCUMENT_PDF_TOO_LARGE';
  if (details.includes('FINANCIAL_DOCUMENT_NOT_FOUND')) return 'FINANCIAL_DOCUMENT_NOT_FOUND';
  if (details.includes('FINANCIAL_DOCUMENT_PDF_RENDER_FAILED')) return 'FINANCIAL_DOCUMENT_PDF_RENDER_FAILED';
  if (details.includes('DOCUMENT_NOT_RENDERABLE')) return 'DOCUMENT_NOT_RENDERABLE';
  if (details.includes('SUPERSEDED_DOCUMENT')) return 'SUPERSEDED_DOCUMENT';
  if (details.includes('OUTBOX_FAILED')) return 'OUTBOX_FAILED';
  if (details.includes('ALREADY_RENDERED')) return 'ALREADY_RENDERED';

  return 'RENDER_HELPER_FAILED';
}

function resultRow(documentId, documentType, status, ok, errorCode = null) {
  return {
    document_id: documentId,
    document_type: documentType || null,
    status: status || null,
    ok,
    error_code: errorCode
  };
}

async function getOverview(supabase, actorAdminId) {
  const { data, error } = await supabase.rpc('kdj_admin_list_financial_document_prerender', {
    p_actor_admin_id: actorAdminId
  });
  if (error) throw error;
  return data || {
    summary: { ready_to_render: 0, already_rendered: 0, excluded: 0 },
    eligible_documents: [],
    excluded_documents: []
  };
}

export async function GET(request) {
  const auth = await authorize(request);
  if (!auth.ok) return auth.response;

  try {
    const overview = await getOverview(getSupabaseAdmin(), auth.admin.id);
    return NextResponse.json({
      success: true,
      summary: overview.summary || { ready_to_render: 0, already_rendered: 0, excluded: 0 },
      eligible_documents: Array.isArray(overview.eligible_documents) ? overview.eligible_documents : [],
      excluded_documents: Array.isArray(overview.excluded_documents) ? overview.excluded_documents : []
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const mapped = safeErrorCode(error);
    if (error?.code === '42501') {
      return jsonError('Akses pre-render ditolak.', 403, 'FINANCIAL_PRERENDER_FORBIDDEN');
    }
    console.error('[-] /api/admin/financial-documents/prerender GET failed:', mapped);
    return jsonError('Ringkasan pre-render PDF gagal dimuat.', 503, 'FINANCIAL_PRERENDER_OVERVIEW_FAILED');
  }
}

export async function POST(request) {
  const auth = await authorize(request);
  if (!auth.ok) return auth.response;

  let body;
  try {
    const rawBody = await request.text();
    body = rawBody.trim() ? JSON.parse(rawBody) : {};
  } catch {
    return jsonError('Payload pre-render tidak valid.', 400, 'INVALID_PRERENDER_REQUEST');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonError('Payload pre-render tidak valid.', 400, 'INVALID_PRERENDER_REQUEST');
  }

  const hasIds = Object.prototype.hasOwnProperty.call(body, 'document_ids');
  const hasLimit = Object.prototype.hasOwnProperty.call(body, 'limit');
  let documentIds = [];

  if (hasIds) {
    if (hasLimit || !Array.isArray(body.document_ids)
        || body.document_ids.length < 1 || body.document_ids.length > MAX_BATCH_SIZE
        || body.document_ids.some((id) => typeof id !== 'string' || !UUID.test(id))
        || new Set(body.document_ids).size !== body.document_ids.length) {
      return jsonError('Gunakan document_ids unik yang valid, maksimal 5 dokumen, atau kirim limit saja.', 400, 'INVALID_PRERENDER_DOCUMENT_IDS');
    }
    documentIds = body.document_ids;
  } else {
    const limit = hasLimit ? body.limit : MAX_BATCH_SIZE;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH_SIZE) {
      return jsonError('Limit pre-render harus berupa bilangan bulat 1?5.', 400, 'INVALID_PRERENDER_LIMIT');
    }

    try {
      const overview = await getOverview(getSupabaseAdmin(), auth.admin.id);
      documentIds = (Array.isArray(overview.eligible_documents) ? overview.eligible_documents : [])
        .slice(0, limit)
        .map((item) => item.document_id)
        .filter((id) => typeof id === 'string' && UUID.test(id));
    } catch (error) {
      if (error?.code === '42501') {
        return jsonError('Akses pre-render ditolak.', 403, 'FINANCIAL_PRERENDER_FORBIDDEN');
      }
      console.error('[-] /api/admin/financial-documents/prerender candidate lookup failed:', safeErrorCode(error));
      return jsonError('Daftar dokumen pre-render gagal dimuat.', 503, 'FINANCIAL_PRERENDER_LIST_FAILED');
    }
  }

  const supabase = getSupabaseAdmin();
  const results = [];

  for (const documentId of documentIds) {
    let documentType = null;
    let status = null;
    try {
      const { data: prepared, error: prepareError } = await supabase.rpc('kdj_admin_prepare_financial_document_prerender', {
        p_actor_admin_id: auth.admin.id,
        p_document_id: documentId
      });
      if (prepareError) throw prepareError;

      documentType = prepared?.document_type || null;
      status = prepared?.status || null;
      if (prepared?.eligible !== true || !prepared?.document) {
        results.push(resultRow(documentId, documentType, status, false,
          prepared?.error_code || 'DOCUMENT_NOT_RENDERABLE'));
        continue;
      }

      const document = prepared.document;
      documentType = document.document_type;
      status = document.status;

      // Defense in depth: the database RPC remains the source of truth for eligibility.
      if (!['ISSUED', 'PAID'].includes(status) || document.rendered_at) {
        results.push(resultRow(documentId, documentType, status, false,
          document.rendered_at ? 'ALREADY_RENDERED' : 'DOCUMENT_NOT_RENDERABLE'));
        continue;
      }

      const rendered = await ensureFinancialDocumentPdf(supabase, document);

      // The helper verifies an existing immutable object but does not mark metadata when
      // storage_path/sha256 already existed; reconcile only that safe, byte-verified case.
      if (rendered.created === false) {
        const { data: marked, error: markError } = await supabase.rpc('kdj_financial_document_mark_rendered', {
          p_document_id: document.id,
          p_storage_path: rendered.storagePath,
          p_sha256: rendered.sha256
        });
        if (markError || marked?.success !== true) {
          const error = new Error('FINANCIAL_DOCUMENT_PDF_METADATA_FAILED');
          error.safeCode = 'FINANCIAL_DOCUMENT_PDF_METADATA_FAILED';
          throw error;
        }
      }

      results.push(resultRow(documentId, documentType, status, true));
    } catch (error) {
      const code = safeErrorCode(error);
      console.error('[-] /api/admin/financial-documents/prerender item failed:', code);
      results.push(resultRow(documentId, documentType, status, false, code));
    }
  }

  return NextResponse.json({
    success: true,
    processed: results.length,
    ok_count: results.filter((item) => item.ok).length,
    error_count: results.filter((item) => !item.ok).length,
    results
  }, { headers: { 'Cache-Control': 'no-store' } });
}
