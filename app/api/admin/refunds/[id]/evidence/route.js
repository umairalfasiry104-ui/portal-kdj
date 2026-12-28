import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession, hasAdminPermission } from '@/lib/security';
import { createRefundEvidenceSignedUrl, uploadRefundEvidence } from '@/lib/refund-evidence-storage.mjs';

const ALLOWED_ROLES = new Set(['Super Admin', 'Admin Keuangan']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const response = (body, status = 200) => NextResponse.json(body, {
    status, headers: { 'Cache-Control': 'private, no-store, max-age=0' }
});

async function authorize(req) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return { error: auth.response };
    if (!ALLOWED_ROLES.has(auth.admin?.role) || !hasAdminPermission(auth.admin, 'departure.payment.review')) {
        return { error: response({ success: false, code: 'REFUND_ADMIN_ROLE_REQUIRED' }, 403) };
    }
    return { admin: auth.admin };
}

async function loadRefund(supabase, id) {
    const { data, error } = await supabase.from('refund_requests')
        .select('id,pendaftar_id,status,deduction_amount_idr,deduction_evidence_path,deduction_evidence_mime,deduction_evidence_size_bytes,deduction_evidence_sha256,transfer_proof_path,transfer_proof_mime,transfer_proof_size_bytes,transfer_proof_sha256')
        .eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
}

export async function GET(req, context) {
    const auth = await authorize(req);
    if (auth.error) return auth.error;
    const { id } = await context.params;
    if (!UUID.test(String(id || ''))) return response({ success: false, code: 'INVALID_REFUND_REQUEST_ID' }, 400);
    const evidenceType = new URL(req.url).searchParams.get('type');
    if (!['DEDUCTION', 'TRANSFER'].includes(evidenceType)) {
        return response({ success: false, code: 'INVALID_REFUND_EVIDENCE_TYPE' }, 400);
    }
    try {
        const supabase = getSupabaseAdmin();
        const refund = await loadRefund(supabase, id);
        if (!refund) return response({ success: false, code: 'REFUND_REQUEST_NOT_FOUND' }, 404);
        const storagePath = evidenceType === 'DEDUCTION' ? refund.deduction_evidence_path : refund.transfer_proof_path;
        const expectedPrefix = `${refund.pendaftar_id}/${refund.id}/${evidenceType}/`;
        if (!storagePath || !storagePath.startsWith(expectedPrefix)) {
            return response({ success: false, code: 'REFUND_EVIDENCE_NOT_FOUND' }, 404);
        }
        // Signed URL generation follows exact role authorization and DB-backed path ownership check.
        const signedUrl = await createRefundEvidenceSignedUrl(supabase, storagePath);
        return response({ success: true, evidence: { type: evidenceType, signed_url: signedUrl } });
    } catch (error) {
        console.error('[-] Refund evidence signed URL failed:', error?.message);
        return response({ success: false, message: 'Bukti refund belum dapat dibuka.' }, 500);
    }
}

export async function POST(req, context) {
    const auth = await authorize(req);
    if (auth.error) return auth.error;
    const { id } = await context.params;
    if (!UUID.test(String(id || ''))) return response({ success: false, code: 'INVALID_REFUND_REQUEST_ID' }, 400);
    try {
        const supabase = getSupabaseAdmin();
        const refund = await loadRefund(supabase, id);
        if (!refund) return response({ success: false, code: 'REFUND_REQUEST_NOT_FOUND' }, 404);
        const form = await req.formData();
        const evidenceType = form.get('type');
        const file = form.get('file');
        if (!['DEDUCTION', 'TRANSFER'].includes(evidenceType) || !file || typeof file.arrayBuffer !== 'function') {
            return response({ success: false, code: 'INVALID_REFUND_EVIDENCE_UPLOAD' }, 400);
        }
        if (evidenceType === 'DEDUCTION' && (refund.status !== 'REQUESTED' || Number(refund.deduction_amount_idr) <= 0)) {
            return response({ success: false, code: 'REFUND_DEDUCTION_EVIDENCE_NOT_ACCEPTED_IN_CURRENT_STATE' }, 409);
        }
        if (evidenceType === 'TRANSFER' && refund.status !== 'APPROVED') {
            return response({ success: false, code: 'REFUND_TRANSFER_EVIDENCE_NOT_ACCEPTED_IN_CURRENT_STATE' }, 409);
        }

        const evidence = await uploadRefundEvidence(supabase, {
            file, pendaftarId: refund.pendaftar_id, refundRequestId: refund.id, evidenceType
        });
        const { data, error } = await supabase.rpc('kdj_admin_attach_refund_evidence', {
            p_refund_request_id: refund.id, p_evidence_type: evidenceType,
            p_storage_path: evidence.storagePath, p_original_filename: evidence.originalFilename,
            p_mime_type: evidence.mimeType, p_size_bytes: evidence.sizeBytes,
            p_sha256: evidence.sha256, p_actor_admin_id: auth.admin.id
        });
        if (error) {
            const status = error.code === '42501' ? 403 : error.code === 'P0002' ? 404
                : ['22023', '23514', '40001'].includes(error.code) ? 409 : 500;
            return response({ success: false, code: error.message || error.code || 'REFUND_EVIDENCE_ATTACH_FAILED',
                message: error.message || 'Metadata bukti refund tidak dapat disimpan.' }, status);
        }
        return response({ success: true, evidence: {
            type: evidenceType, original_filename: evidence.originalFilename,
            mime_type: evidence.mimeType, size_bytes: evidence.sizeBytes, sha256: evidence.sha256
        }, result: { success: data?.success === true } });
    } catch (error) {
        const code = error?.code || 'REFUND_EVIDENCE_UPLOAD_FAILED';
        const status = ['FILE_EMPTY', 'FILE_TOO_LARGE', 'FILE_MIME_NOT_ALLOWED', 'FILE_MAGIC_BYTES_INVALID'].includes(code) ? 400 : 500;
        console.error('[-] Refund evidence upload failed:', code, error?.message);
        return response({ success: false, code, message: error?.message || 'Bukti refund gagal diunggah.' }, status);
    }
}
