import { NextResponse } from 'next/server';
import {
    getSupabaseAdmin,
    consumeOtpAtomically,
    checkSharedRateLimit,
    getClientIpAddress,
    SHARED_AUTH_RATE_LIMITS,
    getPhoneCandidates,
    setUserSessionCookie,
    clearSessionCookie,
    USER_COOKIE_NAME,
    createSignedStorageUrl
} from '@/lib/security';

// Hanya field yang diperlukan Portal customer yang boleh dikirim ke browser.
// Field operasional/internal seperti catatan_admin, catatan_pembayaran,
// last_message, last_reply, push_name, chat_handler, dan nama_leads dikecualikan.
const CUSTOMER_USER_COLUMNS = [
    'id',
    'no_wa',
    'nama_lengkap',
    'nama_orang_tua_wali',
    'no_wa_orang_tua_wali',
    'email',
    'passport_status',
    'is_minor',
    'parent_consent_granted',
    'parent_consent_at',
    'parent_consent_version',
    'ijazah_original_confirmed',
    'tempat_lahir',
    'tanggal_lahir',
    'jenis_kelamin',
    'no_paspor',
    'alamat_lengkap',
    'asal_sekolah',
    'tahun_lulus',
    'pilihan_kampus',
    'pilihan_jurusan',
    'status_pendaftaran',
    'status_pembayaran',
    'bukti_bayar_url',
    'nominal_tagihan',
    'created_at',
    'updated_at'
].join(', ');

function toCustomerUserDto(record) {
    return {
        id: record.id,
        no_wa: record.no_wa,
        nama_lengkap: record.nama_lengkap,
        nama_orang_tua_wali: record.nama_orang_tua_wali ?? null,
        no_wa_orang_tua_wali: record.no_wa_orang_tua_wali ?? null,
        email: record.email ?? null,
        passport_status: record.passport_status || 'BELUM_ADA',
        is_minor: record.is_minor === true,
        parent_consent_granted: record.parent_consent_granted === true,
        parent_consent_at: record.parent_consent_at ?? null,
        parent_consent_version: record.parent_consent_version ?? null,
        ijazah_original_confirmed: record.ijazah_original_confirmed === true,
        tempat_lahir: record.tempat_lahir,
        tanggal_lahir: record.tanggal_lahir,
        jenis_kelamin: record.jenis_kelamin,
        no_paspor: record.no_paspor,
        alamat_lengkap: record.alamat_lengkap,
        asal_sekolah: record.asal_sekolah,
        tahun_lulus: record.tahun_lulus,
        pilihan_kampus: record.pilihan_kampus,
        pilihan_jurusan: record.pilihan_jurusan,
        status_pendaftaran: record.status_pendaftaran,
        status_pembayaran: record.status_pembayaran,
        bukti_bayar_url: record.bukti_bayar_url ?? null,
        nominal_tagihan: record.nominal_tagihan,
        created_at: record.created_at,
        updated_at: record.updated_at
    };
}

export async function POST(req) {
    try {
        const supabase = getSupabaseAdmin();
        const clientIp = getClientIpAddress(req);
        const ipRateLimit = SHARED_AUTH_RATE_LIMITS.customerOtpVerifyIp;
        const ipRateCheck = await checkSharedRateLimit(
            supabase,
            ipRateLimit.scope,
            clientIp,
            ipRateLimit.maxRequests,
            ipRateLimit.windowMs
        );

        if (!ipRateCheck.allowed) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Terlalu banyak percobaan verifikasi dari jaringan ini. Silakan coba lagi nanti.'
                },
                {
                    status: 429,
                    headers: { 'Retry-After': String(ipRateCheck.retryAfterSec) }
                }
            );
        }

        const body = await req.json().catch(() => null);
        const phone = body?.phone;
        const otp = body?.otp;

        if (!phone || !otp) {
            return NextResponse.json(
                { success: false, message: 'Nomor WA dan OTP wajib diisi' },
                { status: 400 }
            );
        }

        const otpResult = await consumeOtpAtomically(supabase, phone, otp);

        if (!otpResult.valid) {
            return NextResponse.json(
                { success: false, message: otpResult.message },
                { status: otpResult.status }
            );
        }

        const normalizedPhone = otpResult.normalizedPhone;
        const candidates = getPhoneCandidates(normalizedPhone);

        if (candidates.length === 0) {
            return NextResponse.json(
                { success: false, message: 'Nomor WhatsApp tidak valid.' },
                { status: 400 }
            );
        }

        // Query error wajib dibedakan dari record yang memang tidak ditemukan.
        // maybeSingle juga fail-closed jika data lama menghasilkan lebih dari satu kandidat.
        const {
            data: existingUser,
            error: existingUserError
        } = await supabase
            .from('pendaftar')
            .select(`${CUSTOMER_USER_COLUMNS}, archived_at`)
            .in('no_wa', candidates)
            .maybeSingle();

        if (existingUserError) {
            console.error(
                '[-] Gagal mencari pendaftar setelah OTP valid:',
                existingUserError.code,
                existingUserError.message
            );
            throw existingUserError;
        }

        let userRecord = existingUser;

        if (userRecord) {
            const wasArchived = Boolean(userRecord.archived_at);
            const { data: unarchiveData, error: unarchiveError } = await supabase.rpc(
                'kdj_auto_unarchive_pendaftar',
                {
                    p_pendaftar_id: userRecord.id,
                    p_source: 'AUTO_OTP_LOGIN',
                    p_reason: 'Akun aktif kembali setelah verifikasi OTP berhasil.'
                }
            );

            if (
                unarchiveError
                || unarchiveData?.success !== true
                || unarchiveData?.pendaftar_id !== userRecord.id
            ) {
                console.error(
                    '[-] Gagal memulihkan/memperbarui status login pendaftar:',
                    unarchiveError?.code || 'RPC_INVALID_RESPONSE',
                    unarchiveError?.message || ''
                );
                if (wasArchived) {
                    return NextResponse.json(
                        {
                            success: false,
                            code: 'ARCHIVE_UNARCHIVE_FAILED',
                            message: 'Akun terarsip belum dapat dipulihkan saat ini. Silakan coba kembali.'
                        },
                        { status: 503 }
                    );
                }
                throw unarchiveError || new Error('Gagal memperbarui aktivitas login pendaftar.');
            }
        } else {
            // Pendaftar baru dibuat dengan status draft eksplisit, timestamp login/aktivitas,
            // dan form_started_at tetap NULL agar tidak dianggap sudah mengisi formulir.
            const nowIso = new Date().toISOString();
            const {
                data: createdUser,
                error: insertError
            } = await supabase
                .from('pendaftar')
                .insert({
                    no_wa: normalizedPhone,
                    status_pendaftaran: 'draft_berkas',
                    status_pembayaran: 'Belum Bayar',
                    last_login_at: nowIso,
                    last_activity_at: nowIso,
                    form_started_at: null
                })
                .select(CUSTOMER_USER_COLUMNS)
                .single();

            if (insertError) throw insertError;
            userRecord = createdUser;
        }

        // DTO eksplisit mencegah kolom internal ikut terekspos jika query berkembang.
        const user = toCustomerUserDto(userRecord);

        if (user.bukti_bayar_url) {
            user.bukti_bayar_url = await createSignedStorageUrl(
                supabase,
                user.bukti_bayar_url
            );
        }

        const response = NextResponse.json({ success: true, user });
        setUserSessionCookie(response, user);
        return response;
    } catch (error) {
        console.error('[-] Error verify-otp:', error.message);
        return NextResponse.json(
            { success: false, message: 'Gagal memverifikasi kode OTP.' },
            { status: 500 }
        );
    }
}

export async function DELETE() {
    const response = NextResponse.json({ success: true, message: 'Sesi pengguna dihapus.' });
    clearSessionCookie(response, USER_COOKIE_NAME);
    return response;
}
