import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';
import { normalizeEmail } from '@/lib/email';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message, status, code) {
    return NextResponse.json({ success: false, code, message }, { status });
}

export async function PATCH(req, context) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return auth.response;

    if (auth.admin?.role !== 'Super Admin' || auth.admin?.is_active !== true) {
        return fail('Perubahan email pendaftar hanya dapat dilakukan Super Admin aktif.', 403, 'ADMIN_EMAIL_CHANGE_FORBIDDEN');
    }

    try {
        const params = await context.params;
        const pendaftarId = String(params?.pendaftarId || '');
        if (!UUID_PATTERN.test(pendaftarId)) {
            return fail('ID pendaftar tidak valid.', 400, 'INVALID_PENDAFTAR_ID');
        }

        const body = await req.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return fail('Payload perubahan email tidak valid.', 400, 'INVALID_EMAIL_CHANGE_PAYLOAD');
        }

        const email = normalizeEmail(body.email);
        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        if (!email) {
            return fail('Format email baru tidak valid.', 400, 'INVALID_EMAIL');
        }
        if (reason.length < 5 || reason.length > 500) {
            return fail('Alasan perubahan wajib 5–500 karakter.', 400, 'INVALID_EMAIL_CHANGE_REASON');
        }

        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.rpc('kdj_admin_update_pendaftar_email', {
            p_pendaftar_id: pendaftarId,
            p_new_email: email,
            p_reason: reason,
            p_actor_admin_id: auth.admin.id
        });

        if (error) {
            if (error.code === '42501') {
                return fail('Aksi ditolak oleh otorisasi Super Admin.', 403, 'ADMIN_EMAIL_CHANGE_FORBIDDEN');
            }
            if (error.code === 'P0002') {
                return fail('Data pendaftar tidak ditemukan.', 404, 'PENDAFTAR_NOT_FOUND');
            }
            if (error.code === '22023') {
                return fail('Data perubahan email tidak valid.', 400, 'INVALID_EMAIL_CHANGE');
            }
            if (error.code === '23505') {
                return fail('Email tersebut sudah digunakan akun lain.', 409, 'EMAIL_ALREADY_IN_USE');
            }
            throw error;
        }

        if (data?.status === 'EMAIL_ALREADY_IN_USE') {
            return fail('Email tersebut sudah digunakan akun lain.', 409, 'EMAIL_ALREADY_IN_USE');
        }
        if (!['UPDATED', 'NOOP'].includes(data?.status)) {
            return fail('Perubahan email belum dapat dipastikan.', 500, 'EMAIL_CHANGE_RESULT_INVALID');
        }

        return NextResponse.json({
            success: true,
            status: data.status,
            email,
            invalidated_otp_count: Number(data.invalidated_otp_count || 0),
            message: data.status === 'NOOP'
                ? 'Email sudah sesuai; tidak ada perubahan yang diperlukan.'
                : 'Email pendaftar berhasil diperbarui. OTP pada email sebelumnya telah dibatalkan.'
        }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        // Intentionally log only a stable database code; never the submitted email or payload.
        console.error('[-] Admin applicant contact update failed:', error?.code || 'EMAIL_CHANGE_INTERNAL_ERROR');
        return fail('Gagal memperbarui email pendaftar.', 500, 'EMAIL_CHANGE_FAILED');
    }
}
