import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';
import { isSmtpConfigured, sendFinancialDocumentEmail } from '@/lib/email';
import {
    createFinancialDocumentEmailAttachment,
    sanitizeFinancialDocumentEmailError,
    selectReadyFinancialDocumentEmailItems
} from '@/lib/financial-document-email-dispatch.mjs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BATCH_SIZE = 5;
const BUCKET = 'kdj-financial-documents';
const MAX_PDF_BYTES = 10 * 1024 * 1024;

function jsonError(message, status, errorCode) {
    return NextResponse.json(
        { success: false, message, error_code: errorCode },
        { status, headers: { 'Cache-Control': 'no-store' } }
    );
}

async function authorize(request) {
    const auth = await requireAdminSession(request);
    if (!auth.authorized) return { ok: false, response: auth.response };
    if (auth.admin?.role !== 'Super Admin' || auth.admin?.is_active !== true) {
        return {
            ok: false,
            response: jsonError('Dispatcher email hanya dapat digunakan Super Admin aktif.', 403, 'FINANCIAL_EMAIL_DISPATCH_FORBIDDEN')
        };
    }
    return { ok: true, admin: auth.admin };
}

function safeItem(item) {
    return {
        document_id: item?.document_id || null,
        document_type: item?.document_type || null,
        document_number: item?.document_number || null,
        document_status: item?.document_status || item?.status || null,
        rendered: item?.rendered === true,
        has_email: item?.has_email === true,
        outbox_status: item?.outbox_status || 'PENDING',
        last_error_code: item?.last_error_code || null
    };
}

function safeResult(item, { ok = false, status = null, errorCode = null, skippedReason = null } = {}) {
    return {
        document_id: item?.document_id || null,
        document_type: item?.document_type || null,
        document_number: item?.document_number || null,
        status: status || item?.status || item?.document_status || null,
        ok,
        ...(skippedReason ? { skipped_reason: skippedReason } : {}),
        ...(errorCode ? { error_code: errorCode } : {})
    };
}

async function getOverview(supabase, actorAdminId) {
    const { data, error } = await supabase.rpc('kdj_admin_get_financial_document_email_dispatch', {
        p_actor_admin_id: actorAdminId
    });
    if (error) throw error;
    return data || { summary: {}, items: [] };
}

function classifyDryRun(item) {
    if (item.document_status === 'SUPERSEDED') return 'SUPERSEDED_DOCUMENT';
    if (!['ISSUED', 'PAID'].includes(item.document_status)) return 'DOCUMENT_NOT_DELIVERABLE';
    if (item.outbox_status === 'FAILED') return item.last_error_code || 'OUTBOX_FAILED';
    if (item.outbox_status === 'UNKNOWN') return 'DELIVERY_OUTCOME_UNKNOWN';
    if (item.outbox_status === 'SENT') return 'ALREADY_SENT';
    if (item.outbox_status === 'PROCESSING') return 'DISPATCH_ALREADY_CLAIMED';
    if (item.has_email !== true) return 'RECIPIENT_EMAIL_MISSING';
    if (item.rendered !== true) return 'ARTIFACT_NOT_RENDERED';
    return null;
}

async function finishClaim(supabase, actorAdminId, item, outcome, errorCode = null) {
    const { data, error } = await supabase.rpc('kdj_admin_finish_financial_document_email_dispatch', {
        p_actor_admin_id: actorAdminId,
        p_document_id: item.document_id,
        p_claim_token: item.claim_token,
        p_outcome: outcome,
        p_error_code: errorCode
    });
    if (error) throw error;
    if (data?.success !== true) throw new Error('FINANCIAL_EMAIL_DISPATCH_FINISH_FAILED');
    return data;
}

function finishOutcomeFor(errorCode) {
    if (errorCode === 'ARTIFACT_CHECKSUM_MISMATCH'
        || errorCode === 'DOCUMENT_NOT_DELIVERABLE'
        || errorCode === 'SUPERSEDED_DOCUMENT'
        || errorCode === 'OUTBOX_FAILED') {
        return 'FAILED';
    }
    if (errorCode === 'SMTP_SEND_FAILED' || errorCode === 'DELIVERY_OUTCOME_UNKNOWN') return 'UNKNOWN';
    return 'HOLD';
}

async function releaseAfterPreSendFailure(supabase, actorAdminId, item, errorCode) {
    await finishClaim(supabase, actorAdminId, item, finishOutcomeFor(errorCode), errorCode);
}

async function getDryRunResults(supabase, actorAdminId, documentIds, limit) {
    const overview = await getOverview(supabase, actorAdminId);
    const allItems = Array.isArray(overview.items) ? overview.items : [];
    let selected;

    if (documentIds) {
        const byId = new Map(allItems.map((item) => [item.document_id, item]));
        selected = documentIds.map((id) => byId.get(id) || {
            document_id: id,
            document_type: null,
            document_number: null,
            document_status: null,
            rendered: false,
            has_email: false,
            outbox_status: 'NOT_FOUND',
            last_error_code: 'FINANCIAL_DOCUMENT_NOT_FOUND'
        });
    } else {
        selected = selectReadyFinancialDocumentEmailItems(allItems, limit);
    }

    const results = selected.map((item) => {
        const safe = safeResult(item);
        if (item.last_error_code === 'FINANCIAL_DOCUMENT_NOT_FOUND') {
            return { ...safe, ok: false, error_code: 'FINANCIAL_DOCUMENT_NOT_FOUND' };
        }
        const code = classifyDryRun(item);
        return code
            ? { ...safe, ok: false, skipped_reason: code, error_code: code }
            : { ...safe, status: 'DRY_RUN_READY', ok: true, skipped_reason: 'DRY_RUN_ONLY' };
    });

    return { overview, results };
}

export async function GET(request) {
    const auth = await authorize(request);
    if (!auth.ok) return auth.response;

    try {
        const overview = await getOverview(getSupabaseAdmin(), auth.admin.id);
        return NextResponse.json({
            success: true,
            summary: overview.summary || {
                ready_to_send: 0,
                email_missing: 0,
                not_rendered: 0,
                sent: 0,
                excluded: 0
            },
            items: (Array.isArray(overview.items) ? overview.items : []).map(safeItem)
        }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        if (error?.code === '42501') {
            return jsonError('Akses dispatcher email ditolak.', 403, 'FINANCIAL_EMAIL_DISPATCH_FORBIDDEN');
        }
        console.error('[-] Financial document email overview failed:', 'FINANCIAL_EMAIL_OVERVIEW_FAILED');
        return jsonError('Ringkasan pengiriman email gagal dimuat.', 503, 'FINANCIAL_EMAIL_OVERVIEW_FAILED');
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
        return jsonError('Payload dispatcher email tidak valid.', 400, 'INVALID_FINANCIAL_EMAIL_DISPATCH_REQUEST');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return jsonError('Payload dispatcher email tidak valid.', 400, 'INVALID_FINANCIAL_EMAIL_DISPATCH_REQUEST');
    }

    const hasIds = Object.prototype.hasOwnProperty.call(body, 'document_ids');
    const hasLimit = Object.prototype.hasOwnProperty.call(body, 'limit');
    const dryRun = body.dry_run === true;
    if (Object.prototype.hasOwnProperty.call(body, 'dry_run') && typeof body.dry_run !== 'boolean') {
        return jsonError('dry_run harus berupa boolean.', 400, 'INVALID_FINANCIAL_EMAIL_DISPATCH_REQUEST');
    }

    let documentIds = null;
    let limit = hasLimit ? body.limit : 1;
    if (hasIds) {
        if (hasLimit || !Array.isArray(body.document_ids)
            || body.document_ids.length < 1 || body.document_ids.length > MAX_BATCH_SIZE
            || body.document_ids.some((id) => typeof id !== 'string' || !UUID_PATTERN.test(id))
            || new Set(body.document_ids).size !== body.document_ids.length) {
            return jsonError('Gunakan document_ids unik maksimal 5, atau kirim limit 1 sampai 5.', 400, 'INVALID_FINANCIAL_EMAIL_DISPATCH_IDS');
        }
        documentIds = body.document_ids;
        limit = documentIds.length;
    } else if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH_SIZE) {
        return jsonError('Limit dispatcher email harus berupa bilangan bulat 1 sampai 5.', 400, 'INVALID_FINANCIAL_EMAIL_DISPATCH_LIMIT');
    }

    const supabase = getSupabaseAdmin();

    if (dryRun) {
        try {
            const preview = await getDryRunResults(supabase, auth.admin.id, documentIds, limit);
            return NextResponse.json({
                success: true,
                dry_run: true,
                processed: preview.results.length,
                results: preview.results
            }, { headers: { 'Cache-Control': 'no-store' } });
        } catch (error) {
            if (error?.code === '42501') {
                return jsonError('Akses dispatcher email ditolak.', 403, 'FINANCIAL_EMAIL_DISPATCH_FORBIDDEN');
            }
            console.error('[-] Financial document email dry-run failed:', 'FINANCIAL_EMAIL_DRY_RUN_FAILED');
            return jsonError('Pratinjau dispatcher email gagal diproses.', 503, 'FINANCIAL_EMAIL_DRY_RUN_FAILED');
        }
    }

    if (!isSmtpConfigured()) {
        return jsonError('Konfigurasi SMTP belum lengkap.', 503, 'SMTP_CONFIG_MISSING');
    }

    if (!documentIds) {
        try {
            const overview = await getOverview(supabase, auth.admin.id);
            documentIds = selectReadyFinancialDocumentEmailItems(overview.items, limit)
                .map((item) => item.document_id);
            limit = documentIds.length;
        } catch {
            console.error('[-] Financial document email candidate selection failed:', 'FINANCIAL_EMAIL_CANDIDATE_SELECTION_FAILED');
            return jsonError('Kandidat dokumen siap kirim gagal dipilih.', 503, 'FINANCIAL_EMAIL_CANDIDATE_SELECTION_FAILED');
        }
    }
    if (documentIds.length === 0) {
        return NextResponse.json({ success: true, processed: 0, results: [] }, {
            headers: { 'Cache-Control': 'no-store' }
        });
    }

    let claimed;
    try {
        const { data, error } = await supabase.rpc('kdj_admin_claim_financial_document_email_dispatch', {
            p_actor_admin_id: auth.admin.id,
            p_document_ids: documentIds,
            p_batch_size: limit
        });
        if (error) throw error;
        claimed = Array.isArray(data?.results) ? data.results : [];
    } catch (error) {
        if (error?.code === '42501') {
            return jsonError('Akses dispatcher email ditolak.', 403, 'FINANCIAL_EMAIL_DISPATCH_FORBIDDEN');
        }
        if (error?.code === '22023') {
            return jsonError('Permintaan dispatcher email tidak valid.', 400, 'INVALID_FINANCIAL_EMAIL_DISPATCH_REQUEST');
        }
        console.error('[-] Financial document email claim failed:', 'FINANCIAL_EMAIL_CLAIM_FAILED');
        return jsonError('Antrean email dokumen gagal diklaim.', 503, 'FINANCIAL_EMAIL_CLAIM_FAILED');
    }

    const results = [];
    const processedIds = new Set();

    for (const item of claimed) {
        if (!item?.document_id) continue;
        processedIds.add(item.document_id);

        if (item.claimed !== true) {
            const code = sanitizeFinancialDocumentEmailError({ safeCode: item.error_code });
            results.push(safeResult(item, {
                ok: false,
                skippedReason: code,
                errorCode: code
            }));
            continue;
        }

        let authorization;
        try {
            const { data, error } = await supabase.rpc('kdj_admin_authorize_financial_document_email_dispatch', {
                p_actor_admin_id: auth.admin.id,
                p_document_id: item.document_id,
                p_claim_token: item.claim_token
            });
            if (error) throw error;
            authorization = data;
        } catch {
            try {
                await finishClaim(supabase, auth.admin.id, item, 'RETRY', 'SMTP_SEND_FAILED');
            } catch {
                // A retained lease becomes UNKNOWN instead of being resent without proof.
            }
            results.push(safeResult(item, {
                ok: false,
                errorCode: 'SMTP_SEND_FAILED'
            }));
            continue;
        }

        if (authorization?.authorized !== true) {
            const code = sanitizeFinancialDocumentEmailError({ safeCode: authorization?.error_code });
            if (code !== 'DISPATCH_ALREADY_CLAIMED') {
                try {
                    await releaseAfterPreSendFailure(supabase, auth.admin.id, item, code);
                } catch {
                    // The lease remains isolated; no SMTP call is made on failed authorization.
                }
            }
            results.push(safeResult(item, {
                ok: false,
                skippedReason: code,
                errorCode: code
            }));
            continue;
        }

        let attachment;
        try {
            if (authorization.storage_bucket !== BUCKET || item.storage_bucket !== BUCKET) {
                throw Object.assign(new Error('DOCUMENT_NOT_DELIVERABLE'), { safeCode: 'DOCUMENT_NOT_DELIVERABLE' });
            }
            const { data: pdfBlob, error: downloadError } = await supabase.storage
                .from(BUCKET)
                .download(authorization.storage_path);
            if (downloadError || !pdfBlob) {
                throw Object.assign(new Error('ARTIFACT_NOT_RENDERED'), { safeCode: 'ARTIFACT_NOT_RENDERED' });
            }
            const pdfBuffer = Buffer.from(await pdfBlob.arrayBuffer());
            if (pdfBuffer.length > MAX_PDF_BYTES) {
                throw Object.assign(new Error('ARTIFACT_NOT_RENDERED'), { safeCode: 'ARTIFACT_NOT_RENDERED' });
            }
            attachment = createFinancialDocumentEmailAttachment(
                pdfBuffer,
                authorization.sha256,
                authorization.document_number
            );
        } catch (error) {
            const code = sanitizeFinancialDocumentEmailError(error);
            try {
                await releaseAfterPreSendFailure(supabase, auth.admin.id, item, code);
            } catch {
                // No email has been sent; an unreleased claim will expire into UNKNOWN.
            }
            results.push(safeResult(item, {
                ok: false,
                skippedReason: code,
                errorCode: code
            }));
            continue;
        }

        try {
            await sendFinancialDocumentEmail({
                to: authorization.recipient_email,
                documentNumber: authorization.document_number,
                documentType: authorization.document_type,
                attachment
            });
        } catch (error) {
            const code = sanitizeFinancialDocumentEmailError(error);
            try {
                await releaseAfterPreSendFailure(supabase, auth.admin.id, item, code);
            } catch {
                // SMTP may have accepted the message before the connection failed; UNKNOWN prevents duplicate retry.
            }
            console.error('[-] Financial document email send failed:', code);
            results.push(safeResult(item, {
                ok: false,
                skippedReason: code,
                errorCode: code
            }));
            continue;
        }

        try {
            await finishClaim(supabase, auth.admin.id, item, 'SENT', null);
            results.push(safeResult(item, { ok: true, status: 'SENT' }));
        } catch {
            // SMTP may have accepted the message; leave the claim for UNKNOWN reconciliation.
            console.error('[-] Financial document email completion uncertain:', 'DELIVERY_OUTCOME_UNKNOWN');
            results.push(safeResult(item, {
                ok: false,
                errorCode: 'DELIVERY_OUTCOME_UNKNOWN'
            }));
        }
    }

    if (documentIds) {
        for (const id of documentIds) {
            if (!processedIds.has(id)) {
                results.push(safeResult({ document_id: id }, {
                    ok: false,
                    skippedReason: 'FINANCIAL_DOCUMENT_NOT_FOUND',
                    errorCode: 'FINANCIAL_DOCUMENT_NOT_FOUND'
                }));
            }
        }
    }

    let summary = null;
    try {
        const overview = await getOverview(supabase, auth.admin.id);
        summary = overview.summary || null;
    } catch {
        // Per-document outcomes remain authoritative if refreshing the summary fails.
    }

    return NextResponse.json({
        success: true,
        dry_run: false,
        processed: results.length,
        ok_count: results.filter((item) => item.ok).length,
        error_count: results.filter((item) => !item.ok).length,
        summary,
        results
    }, { headers: { 'Cache-Control': 'no-store' } });
}
