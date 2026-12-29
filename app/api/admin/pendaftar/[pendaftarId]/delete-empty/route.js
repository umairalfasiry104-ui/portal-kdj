import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONFIRMATION_PHRASE = 'HAPUS DATA';

function fail(message, status, code, extra = {}) {
    return NextResponse.json({ success: false, code, message, ...extra }, { status });
}

async function authorize(req) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return { ok: false, response: auth.response };
    if (auth.admin?.role !== 'Super Admin' || auth.admin?.is_active !== true) {
        return {
            ok: false,
            response: fail('Penghapusan lead hanya dapat dilakukan Super Admin aktif.', 403, 'EARLY_MANUAL_DELETE_FORBIDDEN')
        };
    }
    return { ok: true, admin: auth.admin };
}

async function getPendaftarId(context) {
    const params = await context.params;
    const pendaftarId = String(params?.pendaftarId || '');
    return UUID_PATTERN.test(pendaftarId) ? pendaftarId : null;
}

export async function GET(req, context) {
    const auth = await authorize(req);
    if (!auth.ok) return auth.response;

    const pendaftarId = await getPendaftarId(context);
    if (!pendaftarId) {
        return fail('ID pendaftar tidak valid.', 400, 'INVALID_PENDAFTAR_ID');
    }

    try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.rpc('kdj_admin_preview_empty_lead_early', {
            p_pendaftar_id: pendaftarId,
            p_actor_admin_id: auth.admin.id
        });
        if (error) {
            if (error.code === '42501') {
                return fail('Aksi ditolak oleh otorisasi Super Admin.', 403, 'EARLY_MANUAL_DELETE_FORBIDDEN');
            }
            if (error.code === 'P0002') {
                return fail('Data pendaftar tidak ditemukan.', 404, 'PENDAFTAR_NOT_FOUND');
            }
            if (error.code === '22023') {
                return fail('Data pre-check tidak valid.', 400, 'INVALID_EARLY_MANUAL_DELETE_PRECHECK');
            }
            throw error;
        }

        return NextResponse.json({
            success: true,
            eligible: data?.status === 'ELIGIBLE',
            status: data?.status || 'BLOCKED',
            age_days: Number(data?.age_days || 0),
            blockers: Array.isArray(data?.blockers) ? data.blockers : [],
            archive_path: data?.archive_path || (data?.status === 'BLOCKED' ? '/admin/arsip' : null)
        }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        console.error('[-] Early lead-delete precheck failed:', error?.code || 'EARLY_DELETE_PRECHECK_FAILED');
        return fail('Pre-check penghapusan lead gagal dimuat.', 500, 'EARLY_DELETE_PRECHECK_FAILED');
    }
}

export async function POST(req, context) {
    const auth = await authorize(req);
    if (!auth.ok) return auth.response;

    const pendaftarId = await getPendaftarId(context);
    if (!pendaftarId) {
        return fail('ID pendaftar tidak valid.', 400, 'INVALID_PENDAFTAR_ID');
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return fail('Payload penghapusan lead tidak valid.', 400, 'INVALID_EARLY_DELETE_PAYLOAD');
    }

    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 10 || reason.length > 500) {
        return fail('Alasan penghapusan wajib 10–500 karakter.', 400, 'INVALID_EARLY_DELETE_REASON');
    }
    if (body.confirmation !== CONFIRMATION_PHRASE) {
        return fail('Ketik tepat "HAPUS DATA" untuk mengonfirmasi.', 400, 'EARLY_DELETE_CONFIRMATION_REQUIRED');
    }

    try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.rpc('kdj_admin_delete_empty_lead_early', {
            p_pendaftar_id: pendaftarId,
            p_actor_admin_id: auth.admin.id,
            p_reason: reason,
            p_confirmation: CONFIRMATION_PHRASE
        });

        if (error) {
            if (error.code === '42501') {
                return fail('Aksi ditolak oleh otorisasi Super Admin.', 403, 'EARLY_MANUAL_DELETE_FORBIDDEN');
            }
            if (error.code === 'P0002') {
                return fail('Data pendaftar tidak ditemukan.', 404, 'PENDAFTAR_NOT_FOUND');
            }
            if (error.code === '22023') {
                return fail('Status, umur lead, alasan, atau frasa konfirmasi tidak memenuhi syarat.', 409, 'EARLY_DELETE_NOT_ELIGIBLE');
            }
            throw error;
        }

        if (data?.status === 'BLOCKED') {
            return fail('Lead memiliki relasi atau legal hold; gunakan Arsip (#17), bukan penghapusan langsung.', 409, 'LEAD_DELETE_BLOCKED', {
                blockers: Array.isArray(data.blockers) ? data.blockers : [],
                archive_path: data.archive_path || '/admin/arsip'
            });
        }
        if (data?.status !== 'DELETED') {
            return fail('Hasil penghapusan tidak dapat dipastikan.', 500, 'EARLY_DELETE_RESULT_INVALID');
        }

        return NextResponse.json({
            success: true,
            status: 'DELETED',
            retention_tier: data.retention_tier,
            age_days: Number(data.age_days || 0),
            message: 'Lead kosong berhasil dihapus dan tindakan tercatat pada audit retensi.'
        }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        console.error('[-] Early lead-delete action failed:', error?.code || 'EARLY_DELETE_FAILED');
        return fail('Penghapusan lead gagal diproses.', 500, 'EARLY_DELETE_FAILED');
    }
}
