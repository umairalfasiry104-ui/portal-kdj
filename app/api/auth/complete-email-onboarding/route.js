import { NextResponse } from 'next/server';
import { normalizeEmail } from '@/lib/email';
import {
    checkSharedRateLimit,
    getClientIpAddress,
    getPhoneCandidates,
    getSupabaseAdmin,
    normalizePhoneLocal,
    setUserSessionCookie,
    verifyEmailOnboardingToken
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

function conflictResponse(message) {
    return NextResponse.json({ success: false, message }, { status: 409 });
}

export async function POST(req) {
    try {
        const supabase = getSupabaseAdmin();
        const ipRateLimit = await checkSharedRateLimit(
            supabase,
            'customer-email-onboarding-ip',
            getClientIpAddress(req),
            20,
            10 * 60 * 1000
        );
        if (!ipRateLimit.allowed) {
            const retryAfter = Math.max(1, Number(ipRateLimit.retryAfterSec) || 1);
            return NextResponse.json(
                { success: false, message: 'Terlalu banyak permintaan. Silakan coba kembali nanti.' },
                { status: 429, headers: { 'Retry-After': String(retryAfter) } }
            );
        }

        const body = await req.json().catch(() => null);
        const token = typeof body?.onboardingToken === 'string' ? body.onboardingToken : '';
        const onboarding = verifyEmailOnboardingToken(token);
        if (!onboarding) {
            return NextResponse.json(
                { success: false, message: 'Sesi verifikasi email tidak valid atau telah kedaluwarsa. Silakan ulangi login email.' },
                { status: 400 }
            );
        }

        const email = normalizeEmail(onboarding.email);
        const phone = normalizePhoneLocal(body?.phone);
        if (!email || !phone) {
            return NextResponse.json(
                { success: false, message: 'Nomor WhatsApp aktif tidak valid. Gunakan format 08xxxxxxxxxx.' },
                { status: 400 }
            );
        }

        const candidates = getPhoneCandidates(phone);
        if (candidates.length === 0) {
            return NextResponse.json(
                { success: false, message: 'Nomor WhatsApp aktif tidak valid.' },
                { status: 400 }
            );
        }

        const { data: existingPhone, error: phoneLookupError } = await supabase
            .from('pendaftar')
            .select('id')
            .in('no_wa', candidates)
            .maybeSingle();
        if (phoneLookupError) {
            console.error('[-] Email onboarding phone lookup failed:', phoneLookupError.code || 'DB_ERROR');
            throw phoneLookupError;
        }
        if (existingPhone) {
            return conflictResponse(
                'Nomor WhatsApp ini sudah terdaftar pada akun lain. Silakan hubungi Admin KDJ untuk menautkan email ke akun Anda.'
            );
        }

        const { data: existingEmail, error: emailLookupError } = await supabase
            .from('pendaftar')
            .select('id')
            .eq('email', email)
            .maybeSingle();
        if (emailLookupError) {
            console.error('[-] Email onboarding duplicate lookup failed:', emailLookupError.code || 'DB_ERROR');
            throw emailLookupError;
        }
        if (existingEmail) {
            return conflictResponse(
                'Email ini baru saja digunakan untuk membuat akun. Silakan mulai login kembali dengan email OTP.'
            );
        }

        const nowIso = new Date().toISOString();
        const { data: createdUser, error: insertError } = await supabase
            .from('pendaftar')
            .insert({
                no_wa: phone,
                email,
                status_pendaftaran: 'draft_berkas',
                status_pembayaran: 'Belum Bayar',
                last_login_at: nowIso,
                last_activity_at: nowIso,
                form_started_at: null
            })
            .select(CUSTOMER_USER_COLUMNS)
            .single();

        if (insertError) {
            if (insertError.code === '23505') {
                return conflictResponse(
                    'Email atau nomor WhatsApp baru saja digunakan pada akun lain. Silakan mulai login kembali atau hubungi Admin KDJ.'
                );
            }
            console.error('[-] Email onboarding insert failed:', insertError.code || 'DB_ERROR');
            throw insertError;
        }

        const user = {
            id: createdUser.id,
            no_wa: createdUser.no_wa,
            nama_lengkap: createdUser.nama_lengkap,
            nama_orang_tua_wali: createdUser.nama_orang_tua_wali ?? null,
            no_wa_orang_tua_wali: createdUser.no_wa_orang_tua_wali ?? null,
            email: createdUser.email ?? email,
            passport_status: createdUser.passport_status || 'BELUM_ADA',
            is_minor: createdUser.is_minor === true,
            parent_consent_granted: createdUser.parent_consent_granted === true,
            parent_consent_at: createdUser.parent_consent_at ?? null,
            parent_consent_version: createdUser.parent_consent_version ?? null,
            ijazah_original_confirmed: createdUser.ijazah_original_confirmed === true,
            tempat_lahir: createdUser.tempat_lahir,
            tanggal_lahir: createdUser.tanggal_lahir,
            jenis_kelamin: createdUser.jenis_kelamin,
            no_paspor: createdUser.no_paspor,
            alamat_lengkap: createdUser.alamat_lengkap,
            asal_sekolah: createdUser.asal_sekolah,
            tahun_lulus: createdUser.tahun_lulus,
            pilihan_kampus: createdUser.pilihan_kampus,
            pilihan_jurusan: createdUser.pilihan_jurusan,
            status_pendaftaran: createdUser.status_pendaftaran,
            status_pembayaran: createdUser.status_pembayaran,
            bukti_bayar_url: createdUser.bukti_bayar_url ?? null,
            nominal_tagihan: createdUser.nominal_tagihan,
            created_at: createdUser.created_at,
            updated_at: createdUser.updated_at
        };

        const response = NextResponse.json({ success: true, user });
        setUserSessionCookie(response, user);
        return response;
    } catch (error) {
        console.error('[-] Email onboarding failed:', error?.code || 'EMAIL_ONBOARDING_ERROR');
        return NextResponse.json(
            { success: false, message: 'Gagal menyelesaikan pendaftaran awal. Silakan coba kembali.' },
            { status: 500 }
        );
    }
}
