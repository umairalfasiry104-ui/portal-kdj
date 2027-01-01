import { NextResponse } from 'next/server';
import { normalizeApplicantDocumentType } from '@/lib/applicant-document-validation.js';
import { getMissingRejectedApplicantDocumentTypes } from '@/lib/pendaftar-completeness.js';
import { getRegistrationStatusEmailLabel } from '@/lib/registration-status-email-template.mjs';
import { sendRegistrationStatusEmailSafely } from '@/lib/registration-status-notification.mjs';
import {
    getSupabaseAdmin,
    getUserSession,
    normalizePhoneLocal,
    normalizeInternationalPhone,
    getPhoneCandidates,
    ALLOWED_GENDER,
    normalizeJurusan,
    isRegistrationChoiceAllowed,
    callWaBotApi
} from '@/lib/security';

// Kontrak data customer: tidak memasukkan field operasional/internal Portal.
const CUSTOMER_UPDATE_COLUMNS = [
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
    'nominal_tagihan',
    'created_at',
    'updated_at'
].join(', ');

function toCustomerUpdateDto(record) {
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
        nominal_tagihan: record.nominal_tagihan,
        created_at: record.created_at,
        updated_at: record.updated_at
    };
}

function isValidDateString(dateStr) {
    if (
        typeof dateStr !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)
    ) {
        return false;
    }

    const parsed = new Date(`${dateStr}T00:00:00.000Z`);

    return (
        !Number.isNaN(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === dateStr
    );
}

function jakartaTodayIso() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return [values.year, values.month, values.day].join('-');
}

function calculateIsMinor(dateOfBirth) {
    if (typeof dateOfBirth !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) return false;
    const [birthYear, birthMonth, birthDay] = dateOfBirth.split('-').map(Number);
    const [todayYear, todayMonth, todayDay] = jakartaTodayIso().split('-').map(Number);
    let age = todayYear - birthYear;
    if (todayMonth < birthMonth || (todayMonth === birthMonth && todayDay < birthDay)) age -= 1;
    return age < 18;
}

const PARENT_CONSENT_VERSION = 'KDJ-PARENT-CONSENT-2026-12-v1';
const ACTIVE_PASSPORT_STATUSES = new Set(['SUDAH_ADA', 'BELUM_ADA']);

export async function POST(req) {
    try {
        const session = await getUserSession(req);
        if (!session) {
            return NextResponse.json(
                { success: false, message: 'Sesi login tidak valid atau telah berakhir. Silakan login kembali.' },
                { status: 401 }
            );
        }

const body = await req.json().catch(() => null);

// Payload harus berupa plain JSON object.
if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.getPrototypeOf(body) !== Object.prototype
) {
    return NextResponse.json(
        {
            success: false,
            message: 'Payload JSON tidak valid.'
        },
        { status: 400 }
    );
}

// Semua field formulir harus dikirim.
// Nilai kosong tetap diperbolehkan untuk penyimpanan draft.
const requiredFields = [
    'nama_lengkap',
    'tempat_lahir',
    'tanggal_lahir',
    'jenis_kelamin',
    'no_paspor',
    'passport_status',
    'email',
    'parent_consent_granted',
    'nama_orang_tua_wali',
    'no_wa_orang_tua_wali',
    'alamat_lengkap',
    'asal_sekolah',
    'tahun_lulus',
    'pilihan_kampus',
    'pilihan_jurusan'
];

const missingFields = requiredFields.filter(
    (field) => !Object.prototype.hasOwnProperty.call(body, field)
);

if (missingFields.length > 0) {
    return NextResponse.json(
        {
            success: false,
            message: 'Payload formulir tidak lengkap.',
            missing_fields: missingFields
        },
        { status: 422 }
    );
}

// Validasi tipe string.
const stringFields = [
    'nama_lengkap',
    'tempat_lahir',
    'no_paspor',
    'passport_status',
    'email',
    'nama_orang_tua_wali',
    'no_wa_orang_tua_wali',
    'alamat_lengkap',
    'asal_sekolah',
    'jenis_kelamin',
    'pilihan_kampus',
    'pilihan_jurusan'
];

const invalidStringFields = stringFields.filter(
    (field) => typeof body[field] !== 'string'
);

// Tanggal harus string atau null.
if (
    body.tanggal_lahir !== null &&
    typeof body.tanggal_lahir !== 'string'
) {
    invalidStringFields.push('tanggal_lahir');
}

// Tahun boleh berupa string, number, atau null.
if (
    body.tahun_lulus !== null &&
    typeof body.tahun_lulus !== 'string' &&
    typeof body.tahun_lulus !== 'number'
) {
    invalidStringFields.push('tahun_lulus');
}

// Nomor WhatsApp opsional karena identitas utama dari sesi.
if (
    body.no_wa !== undefined &&
    body.no_wa !== null &&
    typeof body.no_wa !== 'string'
) {
    invalidStringFields.push('no_wa');
}

if (invalidStringFields.length > 0) {
    return NextResponse.json(
        {
            success: false,
            message: 'Tipe data field formulir tidak valid.',
            invalid_fields: invalidStringFields
        },
        { status: 422 }
    );
}

for (const field of ['parent_consent_granted']) {
    if (body[field] !== undefined && typeof body[field] !== 'boolean') {
        return NextResponse.json(
            { success: false, message: `${field} harus berupa boolean.` },
            { status: 422 }
        );
    }
}

const {
    no_wa,
    nama_lengkap,
    nama_orang_tua_wali,
    no_wa_orang_tua_wali,
    tempat_lahir,
    tanggal_lahir,
    jenis_kelamin,
    no_paspor,
    alamat_lengkap,
    asal_sekolah,
    tahun_lulus,
    pilihan_kampus,
    pilihan_jurusan,
    is_final_submit,
    email,
    passport_status,
    parent_consent_granted,

} = body;

if (
    is_final_submit !== undefined &&
    typeof is_final_submit !== 'boolean'
) {
    return NextResponse.json(
        {
            success: false,
            message: 'is_final_submit harus berupa boolean.'
        },
        { status: 422 }
    );
}

const departureSelection = body.departure_package_selection;
if (departureSelection !== undefined && departureSelection !== null && (typeof departureSelection !== 'object' || Array.isArray(departureSelection) || !['REGULAR', 'JURUSAN_UMUM'].includes(departureSelection.selection_kind) || (departureSelection.selection_kind === 'REGULAR' && (typeof departureSelection.package_id !== 'string' || !departureSelection.package_id.trim())) || (departureSelection.selection_kind === 'JURUSAN_UMUM' && departureSelection.package_id != null))) {
    return NextResponse.json({ success: false, code: 'INVALID_H2_PACKAGE_SELECTION', message: 'Pilihan paket H2 tidak valid.' }, { status: 422 });
}

const is_initial_submit = body.is_initial_submit === true;
if (is_initial_submit && !departureSelection) {
    return NextResponse.json({ success: false, code: 'H2_PACKAGE_SELECTION_REQUIRED', message: 'Paket Keberangkatan wajib dipilih pada Halaman 2 sebelum tagihan dibuat.' }, { status: 422 });
}
const referralCode = typeof body.referral_code === 'string' ? body.referral_code.trim().toUpperCase() : '';
if (body.referral_code !== undefined && body.referral_code !== null && typeof body.referral_code !== 'string') {
    return NextResponse.json(
        { success: false, code: 'REFERRAL_CODE_INVALID', message: 'Kode promo harus berupa teks.' },
        { status: 422 }
    );
}
if (referralCode.length > 40 || (referralCode && !/^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(referralCode))) {
    return NextResponse.json(
        { success: false, code: 'REFERRAL_CODE_INVALID', message: 'Format kode promo tidak valid.' },
        { status: 422 }
    );
}
if (
    body.is_initial_submit !== undefined &&
    typeof body.is_initial_submit !== 'boolean'
) {
    return NextResponse.json(
        { success: false, message: 'is_initial_submit harus berupa boolean.' },
        { status: 422 }
    );
}
if (
    body.is_revision !== undefined &&
    typeof body.is_revision !== 'boolean'
) {
    return NextResponse.json(
        {
            success: false,
            message: 'is_revision harus berupa boolean.'
        },
        { status: 422 }
    );
}

        const sessionPhone = normalizePhoneLocal(session.no_wa);

if (!sessionPhone) {
    return NextResponse.json(
        {
            success: false,
            message: 'Sesi tidak memiliki nomor WhatsApp yang valid.'
        },
        { status: 403 }
    );
}

const hasPayloadPhone =
    no_wa !== undefined &&
    no_wa !== null &&
    String(no_wa).trim() !== '';

if (hasPayloadPhone) {
    const payloadPhone = normalizePhoneLocal(no_wa);

    if (!payloadPhone) {
        return NextResponse.json(
            {
                success: false,
                message: 'Format nomor WhatsApp pada payload tidak valid.'
            },
            { status: 400 }
        );
    }

    if (payloadPhone !== sessionPhone) {
        return NextResponse.json(
            {
                success: false,
                message: 'Akses ditolak: Anda hanya dapat mengubah data milik sendiri.'
            },
            { status: 403 }
        );
    }
}

        // Validasi tipe, panjang karakter, dan enum sesuai skema database (ACT-07)
        const cleanNama = typeof nama_lengkap === 'string' ? nama_lengkap.trim() : '';
        const cleanTempatLahir = typeof tempat_lahir === 'string' ? tempat_lahir.trim() : '';
        const hasParentName = Object.prototype.hasOwnProperty.call(body, 'nama_orang_tua_wali');
        const hasParentPhone = Object.prototype.hasOwnProperty.call(body, 'no_wa_orang_tua_wali');
        const cleanParentName = typeof nama_orang_tua_wali === 'string'
            ? nama_orang_tua_wali.trim()
            : '';
        const rawParentPhone = typeof no_wa_orang_tua_wali === 'string'
            ? no_wa_orang_tua_wali.trim()
            : '';
        const cleanParentPhone = rawParentPhone
            ? normalizeInternationalPhone(rawParentPhone)
            : null;
        const cleanPaspor = typeof no_paspor === 'string' ? no_paspor.trim() : '';
        const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        const cleanPassportStatus = typeof passport_status === 'string'
            ? passport_status.trim().toUpperCase()
            : 'BELUM_ADA';
        const isMinor = calculateIsMinor(tanggal_lahir);
        const parentConsentGranted = parent_consent_granted === true;
        const cleanAlamat = typeof alamat_lengkap === 'string' ? alamat_lengkap.trim() : '';
        const cleanSekolah = typeof asal_sekolah === 'string' ? asal_sekolah.trim() : '';
        const cleanGender = jenis_kelamin || 'Laki-laki';
        const cleanKampus = typeof pilihan_kampus === 'string' ? pilihan_kampus.trim() : '';
        const cleanJurusan = normalizeJurusan(pilihan_jurusan);

        if (
            cleanNama.length > 150 ||
            cleanParentName.length > 150 ||
            cleanTempatLahir.length > 100 ||
            cleanPaspor.length > 50 ||
            cleanSekolah.length > 150 ||
            cleanAlamat.length > 1000
        ) {
            return NextResponse.json(
                { success: false, message: 'Panjang karakter melebihi batas kolom yang diizinkan.' },
                { status: 422 }
            );
        }

        if (hasParentPhone && rawParentPhone && !cleanParentPhone) {
            return NextResponse.json(
                { success: false, message: 'Nomor WhatsApp orang tua/wali tidak valid. Masukkan nomor lokal yang valid, contoh 081234567890, atau nomor internasional yang valid.' },
                { status: 422 }
            );
        }

        if (cleanEmail && (
            cleanEmail.length > 254
            || !/^[^ @]+@[^ @]+[.][^ @]+$/.test(cleanEmail)
        )) {
            return NextResponse.json(
                { success: false, code: 'INVALID_EMAIL', message: 'Alamat email tidak valid.' },
                { status: 422 }
            );
        }

        if (!ACTIVE_PASSPORT_STATUSES.has(cleanPassportStatus)) {
            return NextResponse.json(
                { success: false, message: 'Status paspor tidak valid.' },
                { status: 422 }
            );
        }

        if (!ALLOWED_GENDER.includes(cleanGender)) {
            return NextResponse.json({ success: false, message: 'Jenis kelamin tidak valid.' }, { status: 422 });
        }

        if (tanggal_lahir && !isValidDateString(tanggal_lahir)) {
            return NextResponse.json({ success: false, message: 'Format tanggal lahir tidak valid (YYYY-MM-DD).' }, { status: 422 });
        }

        let parsedTahunLulus = null;

        const hasTahunLulus =
            tahun_lulus !== undefined &&
            tahun_lulus !== null &&
            !(typeof tahun_lulus === 'string' && tahun_lulus.trim() === '');

        if (hasTahunLulus) {
            const isAllowedType =
                typeof tahun_lulus === 'string' ||
                typeof tahun_lulus === 'number';

            const rawTahunLulus = isAllowedType
                ? String(tahun_lulus).trim()
                : '';

            const currentYear = new Date().getFullYear();

            if (!/^\d{4}$/.test(rawTahunLulus)) {
                return NextResponse.json(
                    {
                        success: false,
                        message: 'Tahun kelulusan tidak valid.'
                    },
                    { status: 422 }
                );
            }

            parsedTahunLulus = Number(rawTahunLulus);

            if (
                !Number.isInteger(parsedTahunLulus) ||
                parsedTahunLulus < 1990 ||
                parsedTahunLulus > currentYear + 2
            ) {
                return NextResponse.json(
                    {
                        success: false,
                        message: 'Tahun kelulusan tidak valid.'
                    },
                    { status: 422 }
                );
            }
        }

        const candidates = getPhoneCandidates(sessionPhone);
        if (candidates.length === 0) {
            return NextResponse.json(
                { success: false, message: 'Nomor WhatsApp sesi tidak valid.' },
                { status: 403 }
            );
        }

        const supabase = getSupabaseAdmin();
        const { data: currentRecord, error: fetchErr } = await supabase
            .from('pendaftar')
            .select('id, no_wa, email, nama_lengkap, status_pendaftaran, status_pembayaran, bukti_bayar_url, pilihan_kampus, pilihan_jurusan, parent_consent_at')
            // Identitas utama berasal dari UUID sesi, bukan payload browser.
            // Filter nomor tambahan mengikat ulang record ke nomor sesi.
            .eq('id', session.sub)
            .in('no_wa', candidates)
            .maybeSingle();

        if (fetchErr) {
            console.error(
                '[-] Gagal mengambil record pendaftar milik sesi:',
                fetchErr.code,
                fetchErr.message
            );
            throw fetchErr;
        }

        if (!currentRecord) {
            return NextResponse.json(
                { success: false, message: 'Data pendaftar tidak ditemukan.' },
                { status: 404 }
            );
        }

        const storedEmail = typeof currentRecord.email === 'string'
            ? currentRecord.email.trim().toLowerCase()
            : '';
        if (cleanEmail !== storedEmail) {
            return NextResponse.json({
                success: false,
                code: 'EMAIL_CHANGE_REQUIRES_ADMIN_LINK',
                message: 'Email tidak dapat diubah langsung melalui formulir. Untuk menautkan atau memperbarui email, hubungi Admin KDJ agar email diverifikasi atau ditautkan terlebih dahulu.'
            }, { status: 409 });
        }

        const rawMajorValue = typeof pilihan_jurusan === 'string' ? pilihan_jurusan.trim() : '';
        const isLegacyChoiceUnchanged = cleanKampus === currentRecord.pilihan_kampus
            && (rawMajorValue || null) === (currentRecord.pilihan_jurusan || null);
        if (!isRegistrationChoiceAllowed(
            cleanKampus,
            rawMajorValue,
            currentRecord.pilihan_kampus,
            currentRecord.pilihan_jurusan
        )) {
            return NextResponse.json(
                { success: false, code: 'INVALID_CAMPUS_MAJOR_COMBINATION', message: 'Kombinasi kampus dan jurusan tidak sesuai dengan daftar pilihan aktif.' },
                { status: 422 }
            );
        }

        const currentStatusNorm = (currentRecord.status_pendaftaran || '').toLowerCase();
        const isLockedStatus = ['submitted', 'menunggu verifikasi', 'revisi diajukan', 'approved', 'final_submit'].includes(currentStatusNorm);
        if (isLockedStatus) {
            return NextResponse.json(
                {
                    success: false,
                    message: 'Formulir pendaftaran sedang dikunci karena dalam proses verifikasi atau telah disetujui.'
                },
                { status: 403 }
            );
        }

        const isRevisionServer = currentStatusNorm === 'rejected';
        const isInitialFinalSubmit = is_initial_submit && is_final_submit === true && !isRevisionServer;
        let statusBaru = isRevisionServer
            ? 'Rejected'
            : is_final_submit === true ? 'Submitted' : 'draft_berkas';

        // Penegakan aturan Final Submit di sisi server (ACT-08 / T-14)
        if (is_final_submit === true) {
            if (
                !cleanNama ||
                !cleanTempatLahir ||
                !tanggal_lahir ||
                !cleanParentName ||
                !cleanParentPhone ||
                !cleanAlamat ||
                !cleanSekolah ||
                !parsedTahunLulus ||
                (cleanPassportStatus === 'SUDAH_ADA' && !cleanPaspor) ||
                (isMinor && !parentConsentGranted)
            ) {
                return NextResponse.json(
                    {
                        success: false,
                        message: 'Lengkapi identitas, email, kontak orang tua/wali, persetujuan wali bagi pendaftar di bawah 18 tahun, status paspor, dan data pendidikan sebelum mengirim pendaftaran.'
                    },
                    { status: 400 }
                );
            }

            const { data: registrationPayment, error: registrationPaymentError } = await supabase
                .from('kdj_registration_payments')
                .select('status')
                .eq('pendaftar_id', currentRecord.id)
                .maybeSingle();

            if (registrationPaymentError) throw registrationPaymentError;
            const isLegacyPaid = !registrationPayment && currentRecord.status_pembayaran === 'Lunas';
            if (registrationPayment?.status !== 'PAID' && !isLegacyPaid) {
                return NextResponse.json(
                    {
                        success: false,
                        code: 'REGISTRATION_PAYMENT_REQUIRED',
                        message: 'Pembayaran pendaftaran harus dikonfirmasi lunas sebelum berkas dikirim untuk verifikasi akademik.'
                    },
                    { status: 409 }
                );
            }

            const { data: docs, error: docsErr } = await supabase
                .from('dokumen_pendaftar')
                .select('id, jenis_dokumen, status_dokumen, created_at')
                .eq('pendaftar_id', currentRecord.id)
                .order('created_at', { ascending: true });

            if (docsErr) throw docsErr;

            const normalizedDocs = (docs || []).map((document) => ({
                ...document,
                type: normalizeApplicantDocumentType(document.jenis_dokumen),
                status: String(document.status_dokumen || '').toLowerCase()
            }));
            const uploadedTypes = new Set(normalizedDocs.map((document) => document.type));
            const requiredDocs = ['pasfoto', 'ijazah', 'transkrip', 'akta_kelahiran'];
            if (cleanPassportStatus === 'SUDAH_ADA') requiredDocs.push('paspor');
            const missingDocs = requiredDocs.filter((reqDoc) => !uploadedTypes.has(reqDoc));

            if (missingDocs.length > 0) {
                return NextResponse.json(
                    {
                        success: false,
                        message: 'Dokumen wajib belum lengkap: ' + missingDocs.join(', ').toUpperCase()
                    },
                    { status: 400 }
                );
            }

            if (isRevisionServer) {
                const missingRejectedTypes = getMissingRejectedApplicantDocumentTypes(docs || [], cleanPassportStatus);
                if (missingRejectedTypes.length > 0) {
                    const labels = {
                        pasfoto: 'Pas Foto',
                        paspor: 'Paspor',
                        ijazah: 'Ijazah',
                        transkrip: 'Transkrip',
                        akta_kelahiran: 'Akta Kelahiran'
                    };
                    const missingLabels = missingRejectedTypes.map((type) => labels[type] || type);
                    return NextResponse.json({
                        success: false,
                        code: 'REJECTED_DOCUMENTS_NOT_REPLACED',
                        missing_rejected_documents: missingRejectedTypes,
                        message: 'Revisi belum dapat dikirim. Ganti seluruh berkas yang ditolak terlebih dahulu: ' + missingLabels.join(', ') + '.'
                    }, { status: 409 });
                }
            }

            // Academic review submission is allowed only after the registration
            // invoice is confirmed PAID; invoice creation happens earlier while the
            // applicant record remains in draft_berkas.
            statusBaru = isRevisionServer ? 'Revisi Diajukan' : 'Submitted';
        }

        const { data: formStartedData, error: formStartedError } = await supabase.rpc(
            'kdj_record_pendaftar_form_started',
            { p_pendaftar_id: currentRecord.id }
        );
        if (formStartedError || formStartedData?.success !== true) {
            console.error(
                '[-] Gagal mencatat form_started_at pendaftar:',
                formStartedError?.code || 'RPC_INVALID_RESPONSE',
                formStartedError?.message || ''
            );
            throw formStartedError || new Error('Gagal mencatat aktivitas pengisian formulir.');
        }

        const updatePayload = {
            nama_lengkap: cleanNama,
            tempat_lahir: cleanTempatLahir,
            tanggal_lahir: tanggal_lahir || null,
            jenis_kelamin: cleanGender,
            no_paspor: cleanPassportStatus === 'SUDAH_ADA' ? cleanPaspor : null,
            passport_status: cleanPassportStatus,
            is_minor: isMinor,
            parent_consent_granted: parentConsentGranted,
            parent_consent_at: parentConsentGranted
                ? (currentRecord.parent_consent_at || new Date().toISOString())
                : null,
            parent_consent_version: parentConsentGranted ? PARENT_CONSENT_VERSION : null,
            alamat_lengkap: cleanAlamat,
            asal_sekolah: cleanSekolah,
            tahun_lulus: parsedTahunLulus,
            pilihan_kampus: cleanKampus,
            pilihan_jurusan: cleanKampus === 'Markaz Lughah (WISE University)'
                ? null
                : (isLegacyChoiceUnchanged ? rawMajorValue : cleanJurusan),
            status_pendaftaran: isInitialFinalSubmit ? 'draft_berkas' : statusBaru,
            updated_at: new Date().toISOString(),
            ...(hasParentName ? { nama_orang_tua_wali: cleanParentName } : {}),
            ...(hasParentPhone ? { no_wa_orang_tua_wali: cleanParentPhone } : {})
        };

        const { data: updatedUser, error: updateErr } = await supabase
            .from('pendaftar')
            .update(updatePayload)
            .eq('id', currentRecord.id)
            // Ulangi filter owner pada UPDATE untuk mencegah perubahan identitas
            // antara pembacaan record dan penulisan.
            .in('no_wa', candidates)
            .select(CUSTOMER_UPDATE_COLUMNS)
            .single();

        if (updateErr || !updatedUser) {
            throw updateErr || new Error('Gagal memperbarui data pendaftaran.');
        }

        let responseUser = updatedUser;
        let payment = null;
        if (departureSelection) {
            const { data: selectionData, error: selectionError } = await supabase.rpc('kdj_student_save_h2_package_selection', {
                p_pendaftar_id: currentRecord.id,
                p_selection_kind: departureSelection.selection_kind,
                p_package_id: departureSelection.package_id || null,
                p_referral_code: referralCode || null
            });
            if (selectionError || selectionData?.success !== true) {
                const selectionMessage = String(selectionError?.message || selectionData?.blocked_reason || '');
                const referralCodeError = ['REFERRAL_CODE_INVALID', 'REFERRAL_CODE_INACTIVE', 'REFERRAL_CODE_EXPIRED', 'REFERRAL_CODE_QUOTA_EXHAUSTED'].find((code) => selectionMessage.includes(code));
                if (referralCodeError) {
                    const messages = { REFERRAL_CODE_INVALID: 'Kode promo tidak ditemukan.', REFERRAL_CODE_INACTIVE: 'Kode promo sedang tidak aktif.', REFERRAL_CODE_EXPIRED: 'Kode promo belum berlaku atau sudah kedaluwarsa.', REFERRAL_CODE_QUOTA_EXHAUSTED: 'Kuota kode promo sudah habis.' };
                    return NextResponse.json({ success: false, code: referralCodeError, message: messages[referralCodeError] }, { status: 409 });
                }
                console.error('[-] H2 package selection RPC failed:', selectionError?.code || selectionData?.blocked_reason || 'INVALID_SELECTION');
                return NextResponse.json({ success: false, code: selectionError?.message || selectionData?.blocked_reason || 'H2_PACKAGE_SELECTION_FAILED', message: 'Pilihan paket H2 belum dapat disimpan. Periksa kembali pilihan kampus, jurusan, dan status paket.' }, { status: 409 });
            }
            const { error: invoiceCheckError } = await supabase.rpc('kdj_admin_maybe_issue_departure_package_invoice', { p_pendaftar_id: currentRecord.id });
            if (invoiceCheckError) throw invoiceCheckError;
        }
        if (is_initial_submit) {
            if (isRevisionServer || isLockedStatus) {
                return NextResponse.json(
                    { success: false, message: 'Data awal tidak dapat disubmit ulang pada status pendaftaran saat ini.' },
                    { status: 409 }
                );
            }

            const { data: paymentData, error: paymentError } = await supabase.rpc(
                'kdj_start_registration_payment',
                {
                    p_pendaftar_id: currentRecord.id,
                    // Referral is snapshotted when the initial invoice is created, even though
                    // academic-document submission happens only after the payment is confirmed PAID.
                    p_referral_code: is_initial_submit && !isRevisionServer ? referralCode || null : null
                }
            );

            if (paymentError) {
                const errorMessage = String(paymentError.message || '');
                const referralErrors = {
                    REFERRAL_CODE_INVALID: 'Kode promo tidak ditemukan. Periksa kembali kode yang dimasukkan.',
                    REFERRAL_CODE_INACTIVE: 'Kode promo sedang tidak aktif.',
                    REFERRAL_CODE_EXPIRED: 'Kode promo belum berlaku atau sudah kedaluwarsa.',
                    REFERRAL_CODE_QUOTA_EXHAUSTED: 'Kuota kode promo sudah habis.'
                };
                const referralError = Object.entries(referralErrors).find(([code]) => errorMessage.includes(code));
                console.error('[-] Gagal membuat invoice pendaftaran:', paymentError.code, referralError?.[0] || paymentError.message);
                if (referralError) {
                    return NextResponse.json({
                        success: false,
                        code: referralError[0],
                        message: referralError[1]
                    }, { status: 409 });
                }
                throw paymentError;
            }

            if (paymentData?.success !== true) {
                return NextResponse.json(
                    {
                        success: false,
                        code: paymentData?.code || 'PAYMENT_INVOICE_NOT_CREATED',
                        message: paymentData?.message || 'Tagihan pembayaran belum dapat dibuat.'
                    },
                    { status: 409 }
                );
            }

            payment = paymentData;

            if (isInitialFinalSubmit) {
                const { data: submittedUser, error: submitStatusError } = await supabase
                    .from('pendaftar')
                    .update({
                        status_pendaftaran: 'Submitted',
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', currentRecord.id)
                    .in('no_wa', candidates)
                    .select(CUSTOMER_UPDATE_COLUMNS)
                    .single();

                if (submitStatusError || !submittedUser) {
                    throw submitStatusError || new Error('Form berhasil ditagihkan, tetapi status submit belum dapat diperbarui.');
                }
                responseUser = submittedUser;
            }
        }

        // Pengiriman notifikasi WA dipisahkan dari keberhasilan transaksi DB (ACT-12, ACT-13, ACT-14)
        let waNotified = false;
        let correlationId = null;

        if (is_final_submit === true) {
            try {
                const botRes = await callWaBotApi(
                    '/notify-status',
                    {
                        phone: sessionPhone,
                        name: updatedUser.nama_lengkap || 'Calon Mahasiswa',
                        status: statusBaru,
                        note: isRevisionServer
                            ? 'Pendaftar telah memperbarui biodata dan berkas pendaftaran untuk pemeriksaan Admin.'
                            : `Pembayaran pendaftaran telah lunas dan berkas awal untuk ${updatedUser.pilihan_kampus} (${updatedUser.pilihan_jurusan || 'tanpa jurusan'}) telah dikirim untuk verifikasi akademik.`
                    },
                    { retryOnNetworkError: true }
                );
                waNotified = botRes.ok;
                correlationId = botRes.correlationId;
            } catch (waErr) {
                console.error('[-] Gagal mengirim notifikasi WA saat final submit:', waErr.message);
            }
        }

        if (
            is_final_submit === true
            && currentRecord.status_pendaftaran !== responseUser.status_pendaftaran
        ) {
            try {
                await sendRegistrationStatusEmailSafely({
                    email: responseUser.email,
                    applicantName: responseUser.nama_lengkap || 'Calon Mahasiswa',
                    statusLabel: getRegistrationStatusEmailLabel(responseUser.status_pendaftaran),
                    campus: responseUser.pilihan_kampus,
                    note: responseUser.status_pendaftaran === 'Revisi Diajukan'
                        ? 'Revisi biodata dan berkas telah diterima dan menunggu pemeriksaan Admin.'
                        : 'Berkas pendaftaran telah dikirim dan menunggu verifikasi Admin.'
                });
            } catch (emailError) {
                console.error('[-] Gagal mengirim email status final submit:', {
                    code: emailError?.safeCode || 'EMAIL_NOTIFICATION_FAILED'
                });
            }
        }

        return NextResponse.json({
            success: true,
            user: toCustomerUpdateDto(responseUser),
            ...(payment ? { payment } : {}),
            wa_notified: waNotified,
            correlation_id: correlationId
        });
    } catch (error) {
        if (error?.code === '23505') {
            return NextResponse.json(
                { success: false, code: 'EMAIL_ALREADY_REGISTERED', message: 'Email tersebut sudah digunakan pada pendaftar lain.' },
                { status: 409 }
            );
        }
        console.error('[-] Error /api/pendaftar POST:', error.message);
        return NextResponse.json(
            { success: false, message: 'Gagal menyimpan data pendaftaran.' },
            { status: 500 }
        );
    }
}
