import { NextResponse } from 'next/server';
import {
    getSupabaseAdmin,
    requireAdminSession,
    hasAdminPermission
} from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function canReadNotifications(role) {
    return hasAdminPermission(role, 'pendaftar.notification.read');
}

function canRetryNotifications(role) {
    return hasAdminPermission(role, 'pendaftar.notification.retry');
}

export async function GET(req) {
    try {
        const authCheck = await requireAdminSession(req);
        if (!authCheck.authorized) return authCheck.response;

        if (!canReadNotifications(authCheck.admin?.role)) {
            return NextResponse.json(
                { success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message: 'Akses riwayat notifikasi pendaftar tidak diizinkan.' },
                { status: 403 }
            );
        }

        const { searchParams } = new URL(req.url);
        const pendaftarId = searchParams.get('pendaftar_id');
        if (typeof pendaftarId !== 'string' || !UUID_PATTERN.test(pendaftarId)) {
            return NextResponse.json(
                { success: false, message: 'pendaftar_id tidak valid.' },
                { status: 400 }
            );
        }

        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase
            .from('kdj_registration_status_notification_outbox')
            .select('id, event_type, status, status_label, attempts, manual_retry_count, last_error, sent_at, created_at, last_manual_retry_at, last_manual_retry_reason')
            .eq('pendaftar_id', pendaftarId)
            .order('created_at', { ascending: false })
            .limit(10);

        if (error) throw error;
        return NextResponse.json({ success: true, notifications: data || [] });
    } catch (error) {
        console.error('[-] Error /api/admin/pendaftar/status-notifications GET:', error?.code, error?.message);
        return NextResponse.json(
            { success: false, message: 'Gagal memuat riwayat notifikasi status.' },
            { status: 500 }
        );
    }
}

export async function POST(req) {
    try {
        const authCheck = await requireAdminSession(req);
        if (!authCheck.authorized) return authCheck.response;

        if (!canRetryNotifications(authCheck.admin?.role)) {
            return NextResponse.json(
                { success: false, code: 'FORBIDDEN_ROLE_PERMISSION', message: 'Akses retry notifikasi pendaftar tidak diizinkan.' },
                { status: 403 }
            );
        }

        const body = await req.json().catch(() => null);
        const notificationId = body?.notification_id;
        const confirmUnknown = body?.confirm_unknown === true;
        const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';

        if (
            typeof notificationId !== 'string' ||
            !UUID_PATTERN.test(notificationId) ||
            reason.length < 3 ||
            reason.length > 1000
        ) {
            return NextResponse.json(
                { success: false, message: 'ID notifikasi dan alasan retry wajib valid (minimal 3 karakter).' },
                { status: 400 }
            );
        }

        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.rpc(
            'kdj_retry_registration_status_notification',
            {
                p_notification_id: notificationId,
                p_confirm_unknown: confirmUnknown,
                p_actor_admin_id: authCheck.admin.id,
                p_reason: reason
            }
        );

        if (error) {
            if (error.code === '42501') {
                return NextResponse.json({ success: false, message: 'Akses retry notifikasi ditolak.' }, { status: 403 });
            }
            throw error;
        }

        if (data?.ok !== true) {
            const messages = {
                NOTIFICATION_NOT_FOUND: 'Notifikasi tidak ditemukan.',
                NOTIFICATION_NOT_RETRYABLE: 'Notifikasi tidak berada dalam status yang dapat dicoba ulang.',
                NOTIFICATION_SUPERSEDED: 'Notifikasi ini sudah digantikan perubahan status terbaru.',
                UNKNOWN_REQUIRES_CONFIRMATION: 'Konfirmasi bahwa pesan sebelumnya belum diterima wajib diberikan untuk status UNKNOWN.',
                MANUAL_RETRY_LIMIT_REACHED: 'Batas percobaan ulang manual sudah tercapai.',
                RETRY_ADMIN_REQUIRED: 'Hanya Super Admin atau Admin Verifikator aktif yang dapat mencoba ulang.',
                PENDAFTAR_NOT_FOUND: 'Data pendaftar tidak ditemukan.'
            };
            return NextResponse.json(
                {
                    success: false,
                    code: data?.code || 'RETRY_REJECTED',
                    message: messages[data?.code] || 'Notifikasi belum dapat dimasukkan kembali ke antrean.'
                },
                { status: 409 }
            );
        }

        return NextResponse.json({ success: true, result: data });
    } catch (error) {
        console.error('[-] Error /api/admin/pendaftar/status-notifications POST:', error?.code, error?.message);
        return NextResponse.json(
            { success: false, message: 'Gagal memproses retry notifikasi status.' },
            { status: 500 }
        );
    }
}
