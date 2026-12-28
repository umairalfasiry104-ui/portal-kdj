import { NextResponse } from 'next/server';
import { normalizeEmail as normalizeEmailAddress } from '@/lib/email';
import {
    checkSharedRateLimit,
    createEmailOnboardingToken,
    createSignedStorageUrl,
    getClientIpAddress,
    getSupabaseAdmin,
    hashEmailOtpCode,
    hashEmailOtpIdentity,
    hashEmailOtpThrottleKey,
    setUserSessionCookie
} from '@/lib/security';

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

function retryResponse(retryAfterSec) {
    const retryAfter = Math.max(1, Number(retryAfterSec) || 1);
    return NextResponse.json(
        { success: false, message: 'Terlalu banyak percobaan verifikasi. Silakan tunggu sebelum mencoba kembali.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter) } }
    );
}

export async function POST(req) {
    try {
        const supabase = getSupabaseAdmin();
        const ipRateLimit = await checkSharedRateLimit(
            supabase,
            'customer-email-otp-verify-ip',
            getClientIpAddress(req),
            20,
            10 * 60 * 1000
        );
        if (!ipRateLimit.allowed) return retryResponse(ipRateLimit.retryAfterSec);

        const body = await req.json().catch(() => null);
        const email = normalizeEmailAddress(body?.email);
        const otp = typeof body?.otp === 'string' ? body.otp.trim() : '';
        if (!email || !/^\d{6}$/.test(otp)) {
            return NextResponse.json(
                { success: false, message: 'Email dan kode OTP 6 digit wajib diisi dengan format yang benar.' },
                { status: 400 }
            );
        }

        const throttleKeyHash = hashEmailOtpThrottleKey('email', email);
        const { data: verifyResult, error: verifyError } = await supabase.rpc(
            'kdj_email_otp_verify_atomic',
            {
                p_email_hash: hashEmailOtpIdentity(email),
                p_otp_hash: hashEmailOtpCode(email, otp),
                p_throttle_key_hash: throttleKeyHash,
                p_max_attempts: 5,
                p_lock_minutes: 10
            }
        );
        if (verifyError) throw verifyError;

        if (verifyResult?.success !== true || verifyResult?.ok !== true) {
            const status = Number(verifyResult?.status) || 400;
            if (status === 429) {
                return retryResponse(verifyResult?.retry_after_seconds);
            }
            return NextResponse.json(
                { success: false, message: 'Kode OTP salah, kedaluwarsa, atau sudah digunakan.' },
                { status: 400 }
            );
        }

        const {
            data: existingUser,
            error: existingUserError
        } = await supabase
            .from('pendaftar')
            .select(CUSTOMER_USER_COLUMNS + ', archived_at')
            .eq('email', email)
            .maybeSingle();

        if (existingUserError) {
            console.error('[-] Email OTP account lookup failed:', existingUserError.code || 'DB_ERROR');
            throw existingUserError;
        }

        if (!existingUser) {
            return NextResponse.json({
                success: true,
                needsPhone: true,
                onboardingToken: createEmailOnboardingToken(email),
                email
            });
        }

        const wasArchived = Boolean(existingUser.archived_at);
        const { data: unarchiveData, error: unarchiveError } = await supabase.rpc(
            'kdj_auto_unarchive_pendaftar',
            {
                p_pendaftar_id: existingUser.id,
                p_source: 'AUTO_OTP_LOGIN',
                p_reason: 'Akun aktif kembali setelah verifikasi OTP berhasil.'
            }
        );

        if (
            unarchiveError ||
            unarchiveData?.success !== true ||
            unarchiveData?.pendaftar_id !== existingUser.id
        ) {
            console.error(
                '[-] Email OTP unarchive failed:',
                unarchiveError?.code || 'RPC_INVALID_RESPONSE'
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
            throw unarchiveError || new Error('EMAIL_OTP_ACTIVITY_UPDATE_FAILED');
        }

        const user = toCustomerUserDto(existingUser);
        if (user.bukti_bayar_url) {
            user.bukti_bayar_url = await createSignedStorageUrl(supabase, user.bukti_bayar_url);
        }

        const response = NextResponse.json({ success: true, needsPhone: false, user });
        setUserSessionCookie(response, user);
        return response;
    } catch (error) {
        console.error('[-] Email OTP verification failed:', error?.code || 'EMAIL_OTP_VERIFY_ERROR');
        return NextResponse.json(
            { success: false, message: 'Gagal memverifikasi kode OTP email.' },
            { status: 500 }
        );
    }
}
