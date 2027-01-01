import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession, hasAdminPermission } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_ROLES = new Set(['Super Admin', 'Admin Keuangan']);

function mapRpcError(error) {
    const message = String(error?.message || '');
    if (error?.code === '42501' || message.includes('PACKAGE_CHANGE_ADMIN_ROLE_REQUIRED')) return 403;
    if (error?.code === 'P0002') return 404;
    if (['22023', '40001'].includes(error?.code)) return 409;
    return 500;
}

function publicMessage(error) {
    const message = String(error?.message || '');
    if (message.includes('PACKAGE_CHANGE_PENDING_INSTALLMENT_REVIEW')) {
        return 'Masih ada bukti cicilan yang menunggu verifikasi. Review atau tolak bukti tersebut terlebih dahulu.';
    }
    if (message.includes('PACKAGE_CHANGE_OVERPAID_REFUND_REQUIRED')) {
        return 'Harga paket baru di bawah pembayaran terverifikasi. Jangan menerbitkan invoice; selesaikan kelebihan bayar melalui alur Refund D-04.';
    }
    if (message.includes('PACKAGE_CHANGE_EXACT_PAID_MANUAL_SETTLEMENT')) {
        return 'Harga paket baru tepat sama dengan pembayaran terverifikasi. Selesaikan secara manual tanpa menerbitkan invoice Rp0.';
    }
    if (message.includes('PACKAGE_CHANGE_STALE_STATE')) {
        return 'Data paket atau total tagihan sudah berubah. Muat ulang data sebelum mengulangi perubahan.';
    }
    if (message.includes('PACKAGE_CHANGE_TARGET_SAME_AS_CURRENT')) {
        return 'Paket tujuan sama dengan paket yang sedang aktif.';
    }
    if (message.includes('PACKAGE_NOT_FOUND_OR_INACTIVE')) {
        return 'Paket tujuan tidak ditemukan atau sudah tidak aktif.';
    }
    if (message.includes('DEPARTURE_ORDER_NOT_FOUND')) {
        return 'Order keberangkatan tidak ditemukan.';
    }
    if (message.includes('PACKAGE_CHANGE_ADMIN_ROLE_REQUIRED')) {
        return 'Hanya Super Admin atau Admin Keuangan yang dapat mengubah paket.';
    }
    return 'Perubahan paket manual tidak dapat diproses.';
}

export async function POST(req) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return auth.response;

    if (!ALLOWED_ROLES.has(auth.admin?.role)
        || !hasAdminPermission(auth.admin, 'departure.payment.review')) {
        return NextResponse.json({
            success: false,
            code: 'FORBIDDEN_ROLE_PERMISSION',
            message: 'Ubah paket manual hanya dapat dilakukan oleh Super Admin atau Admin Keuangan.'
        }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return NextResponse.json({ success: false, message: 'Payload ubah paket tidak valid.' }, { status: 400 });
    }

    const orderId = String(body.order_id || '');
    const packageId = typeof body.package_id === 'string' ? body.package_id.trim() : '';
    const expectedPackageId = body.expected_package_id === null ? null : typeof body.expected_package_id === 'string' ? body.expected_package_id.trim() : '';
    const expectedTotal = Number(body.expected_total_amount_idr);
    const reason = typeof body.reason === 'string'
        ? body.reason.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
        : '';

    if (!UUID_PATTERN.test(orderId)
        || !packageId
        || (expectedPackageId !== null && (!expectedPackageId || expectedPackageId.length > 64))
        || !Number.isSafeInteger(expectedTotal)
        || expectedTotal <= 0
        || reason.length < 3
        || reason.length > 1000) {
        return NextResponse.json({
            success: false,
            code: 'INVALID_PACKAGE_CHANGE_PAYLOAD',
            message: 'Order, paket tujuan, snapshot paket saat ini (NULL hanya untuk Jurusan Umum), total saat ini, dan alasan minimal 3 karakter wajib valid.'
        }, { status: 400 });
    }

    try {
        const supabase = getSupabaseAdmin();
        const { data, error } = await supabase.rpc('kdj_admin_change_departure_package', {
            p_order_id: orderId,
            p_package_id: packageId,
            p_expected_package_id: expectedPackageId,
            p_expected_total_amount_idr: expectedTotal,
            p_reason: reason,
            p_actor_admin_id: auth.admin.id
        });

        if (error) {
            const status = mapRpcError(error);
            console.error('[-] Manual departure package change RPC failed:', error?.code, error?.message);
            return NextResponse.json({
                success: false,
                code: String(error?.message || error?.code || 'PACKAGE_CHANGE_FAILED'),
                message: publicMessage(error)
            }, { status, headers: { 'Cache-Control': 'private, no-store' } });
        }

        if (data?.success !== true || !data?.invoice_id || !data?.order) {
            return NextResponse.json({
                success: false,
                code: 'PACKAGE_CHANGE_INCOMPLETE_RESULT',
                message: 'Database belum mengonfirmasi perubahan paket beserta invoice pengganti.'
            }, { status: 409 });
        }

        return NextResponse.json({
            success: true,
            result: data,
            message: 'Paket berhasil diubah. Satu invoice baru diterbitkan sebesar seluruh sisa pembayaran.'
        }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
        console.error('[-] Error POST manual departure package change:', error?.code, error?.message);
        return NextResponse.json({
            success: false,
            message: 'Terjadi kesalahan saat mengubah paket keberangkatan.'
        }, { status: 500, headers: { 'Cache-Control': 'private, no-store' } });
    }
}
