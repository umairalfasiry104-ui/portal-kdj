'use client';

import { useState, useEffect } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { validateApplicantDocumentMetadata } from '@/lib/applicant-document-validation.js';
import DeparturePaymentSection from './components/DeparturePaymentSection';
import FinancialDocumentsList from './components/FinancialDocumentsList';

// Komponen Logo Header Navbar (Auto-crop ruang kosong putih agar tampil besar & proporsional)
function KDJLogoHeader() {
    return (
        <Link href="/" className="bg-white px-4 h-14 sm:h-16 w-52 sm:w-64 rounded-xl shadow-md flex items-center justify-center overflow-hidden border-2 border-amber-400/80">
            <Image
                src="/logo-kdj-panjang.png"
                alt="Kuliah di Jordan"
                width={256}
                height={64}
                priority
                className="w-full h-auto object-contain scale-125"
            />
        </Link>
    );
}

// Komponen Logo Kotak (Untuk Card Login & Fallback Profil)
function KDJLogoSquare({ size = 'md' }) {
    const dim = size === 'lg' ? 'w-24 h-24' : 'w-14 h-14';
    return (
        <div className={`${dim} rounded-2xl bg-white p-1.5 shadow-md border-2 border-slate-100 flex items-center justify-center overflow-hidden`}>
            <Image
                src="/logo-kdj-square.png"
                alt="Logo KDJ"
                width={96}
                height={96}
                className="w-full h-full object-contain scale-105"
            />
        </div>
    );
}

function isMinorByBirthDate(dateOfBirth) {
    if (typeof dateOfBirth !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) return false;
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const today = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const [birthYear, birthMonth, birthDay] = dateOfBirth.split('-').map(Number);
    let age = Number(today.year) - birthYear;
    if (Number(today.month) < birthMonth || (Number(today.month) === birthMonth && Number(today.day) < birthDay)) age -= 1;
    return age < 18;
}

function formatGuardianPhoneForInput(rawPhone) {
    if (rawPhone === null || rawPhone === undefined) return '';
    const value = String(rawPhone).trim();
    const compact = value.replace(/[()\s.-]/g, '');
    const indonesiaMobile = compact.match(/^\+?62(8[0-9]{8,12})$/);
    return indonesiaMobile ? '0' + indonesiaMobile[1] : value;
}

// Top Bar & Navbar Resmi
function OfficialHeader({ rightAction }) {
    return (
        <header className="w-full">
            <div className="bg-[#042444] text-slate-200 text-xs py-2 px-4 sm:px-6 border-b border-[#0a3f73]">
                <div className="max-w-6xl mx-auto flex flex-wrap justify-between items-center gap-2">
                    <div className="flex items-center gap-5">
                        <span>Telepon: 0813-6624-5544</span>
                        <span>Email: admin@kuliahdijordan.com</span>
                    </div>
                    <div className="text-[11px] text-amber-400 font-medium">
                        Lembaga Pionir Pengurusan Kuliah di Yordania Sejak 2016
                    </div>
                </div>
            </div>

            <div className="bg-[#06315b] text-white py-3.5 px-4 sm:px-6 shadow-md border-b-4 border-amber-400">
                <div className="max-w-6xl mx-auto flex flex-wrap justify-between items-center gap-3">
                    <KDJLogoHeader />
                    {rightAction && <div className="shrink-0">{rightAction}</div>}
                </div>
            </div>
        </header>
    );
}

export default function PortalKDJ() {
    const [phone, setPhone] = useState('');
    const [otp, setOtp] = useState('');
    const [authStep, setAuthStep] = useState(1);
    const [authChannel, setAuthChannel] = useState(
        'email'
    );
    const [emailAddress, setEmailAddress] = useState('');
    const [emailOtp, setEmailOtp] = useState('');
    const [emailAuthStep, setEmailAuthStep] = useState(1);
    const [emailOnboardingToken, setEmailOnboardingToken] = useState('');
    const [onboardingPhone, setOnboardingPhone] = useState('');
    const [emailRetryAfter, setEmailRetryAfter] = useState(0);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (emailRetryAfter <= 0) return undefined;
        const timer = setTimeout(() => {
            setEmailRetryAfter((current) => Math.max(0, current - 1));
        }, 1000);
        return () => clearTimeout(timer);
    }, [emailRetryAfter]);
    const [uploadingDoc, setUploadingDoc] = useState('');
    const [message, setMessage] = useState('');
    const [user, setUser] = useState(null);

    const [wizardStep, setWizardStep] = useState(1);
    const [countdownNow, setCountdownNow] = useState(0);
    const [uploadedDocs, setUploadedDocs] = useState({});
    const [buktiBayarUrl, setBuktiBayarUrl] = useState('');
    const [isUnlockedManually, setIsUnlockedManually] = useState(false);
    const [followupConsent, setFollowupConsent] = useState(false);
    const [savingFollowupConsent, setSavingFollowupConsent] = useState(false);
    const [followupConsentMessage, setFollowupConsentMessage] = useState('');
    const [referralCode, setReferralCode] = useState('');
    const [referralValidation, setReferralValidation] = useState(null);
    const [checkingReferralCode, setCheckingReferralCode] = useState(false);

    const [formData, setFormData] = useState({
        nama_lengkap: '',
        email: '',
        passport_status: 'BELUM_ADA',
        nama_orang_tua_wali: '',
        no_wa_orang_tua_wali: '',
        parent_consent_granted: false,
        tempat_lahir: '',
        tanggal_lahir: '',
        jenis_kelamin: 'Laki-laki',
        no_paspor: '',
        alamat_lengkap: '',
        asal_sekolah: '',
        tahun_lulus: '',
        pilihan_kampus: 'University of Jordan',
        pilihan_jurusan: 'Fiqh wa Ushul'
    });

    const handleCheckReferralCode = async () => {
        const normalizedCode = referralCode.trim().toUpperCase();
        if (!normalizedCode) {
            setReferralValidation(null);
            return;
        }
        setCheckingReferralCode(true);
        setReferralValidation(null);
        try {
            const response = await fetch('/api/referral-codes/validate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: normalizedCode })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.valid !== true) {
                setReferralValidation({
                    valid: false,
                    code: normalizedCode,
                    message: result?.message || 'Kode promo belum dapat divalidasi.'
                });
                return;
            }
            setReferralValidation({ ...result, code: normalizedCode });
        } catch {
            setReferralValidation({
                valid: false,
                code: normalizedCode,
                message: 'Gagal memeriksa kode promo. Periksa koneksi lalu coba kembali.'
            });
        } finally {
            setCheckingReferralCode(false);
        }
    };

    const fetchUploadedDocs = async (userPhone) => {
    try {
      const res = await fetch(`/api/upload-dokumen?no_wa=${encodeURIComponent(userPhone)}`);
      if (res.status === 401 || res.status === 403) {
        localStorage.removeItem('kdj_user');
        setUser(null);
        setFollowupConsent(false);
        setFollowupConsentMessage('');
        setAuthStep(1);
        return;
      }

      // Amankan pembacaan JSON dengan .catch() agar tidak crash jika server error 500
      const data = await res.json().catch(() => null);
      if (!data) {
        console.error('Server mengembalikan respons kosong atau error.');
        return;
      }

      if (data.success) {
        if (data.documents) {
          const mapDocs = {};
          data.documents.forEach((d) => {
            mapDocs[d.jenis_dokumen] = d;
          });
          setUploadedDocs(mapDocs);
        }
        // ... sisa kode selanjutnya ...
                // Sinkronkan status terbaru pendaftar dari database
                if (data.pendaftar) {
                    setBuktiBayarUrl(data.pendaftar.bukti_bayar_url || '');
                    setUser((prev) => {
                        const updatedUser = {
                            ...prev,
                            ...data.pendaftar,
                            registration_payment: data.registration_payment || null,
                            payment_server_now: data.server_now || null,
                            student_progress: data.student_progress || null,
                            student_progress_documents: data.student_progress_documents || []
                        };
                        localStorage.setItem('kdj_user', JSON.stringify(updatedUser));
                        return updatedUser;
                    });

                    // Isi formData jika sebelumnya masih kosong tetapi di DB sudah ada
                    setFormData((prev) => ({
                        ...prev,
                        nama_lengkap: prev.nama_lengkap || data.pendaftar.nama_lengkap || '',
                        email: prev.email || data.pendaftar.email || '',
                        passport_status: data.pendaftar.passport_status || prev.passport_status || 'BELUM_ADA',
                        nama_orang_tua_wali: prev.nama_orang_tua_wali || data.pendaftar.nama_orang_tua_wali || '',
                        no_wa_orang_tua_wali: formatGuardianPhoneForInput(prev.no_wa_orang_tua_wali || data.pendaftar.no_wa_orang_tua_wali || ''),
                        parent_consent_granted: data.pendaftar.parent_consent_granted === true,
                        tempat_lahir: prev.tempat_lahir || data.pendaftar.tempat_lahir || '',
                        tanggal_lahir: prev.tanggal_lahir || data.pendaftar.tanggal_lahir || '',
                        jenis_kelamin: prev.jenis_kelamin || data.pendaftar.jenis_kelamin || 'Laki-laki',
                        no_paspor: prev.no_paspor || data.pendaftar.no_paspor || '',
                        alamat_lengkap: prev.alamat_lengkap || data.pendaftar.alamat_lengkap || '',
                        asal_sekolah: prev.asal_sekolah || data.pendaftar.asal_sekolah || '',
                        tahun_lulus: prev.tahun_lulus || data.pendaftar.tahun_lulus || '',
                        pilihan_kampus: prev.pilihan_kampus || data.pendaftar.pilihan_kampus || 'University of Jordan',
                        pilihan_jurusan: prev.pilihan_jurusan || data.pendaftar.pilihan_jurusan || 'Fiqh wa Ushul'
                    }));

                    const st = (data.pendaftar.status_pendaftaran || '').toLowerCase();
                    const paymentState = data.registration_payment?.status
                        || (data.pendaftar.status_pembayaran === 'Lunas' ? 'PAID'
                            : data.pendaftar.status_pembayaran === 'Menunggu Verifikasi' ? 'PROOF_SUBMITTED'
                                : data.pendaftar.status_pembayaran === 'Ditolak' ? 'REVISION_REQUIRED' : null);
                    if (st === 'approved') {
                        setWizardStep(data.student_progress?.progress_status === 'DEPARTED' ? 6 : 5);
                    } else if (paymentState === 'PAID') {
                        setWizardStep(4);
                    } else if (paymentState) {
                        setWizardStep(3);
                    } else if (st === 'draft_berkas' || st === 'rejected') {
                        setWizardStep(2);
                    }
                }
            }
        } catch (err) {
            console.error('Gagal memuat dokumen:', err);
        }
    };

    useEffect(() => {
    const savedUser = localStorage.getItem('kdj_user');
    if (!savedUser) return;

    let parsed;

    try {
        parsed = JSON.parse(savedUser);
    } catch (error) {
        console.error('Gagal membaca sesi user:', error);
        localStorage.removeItem('kdj_user');
        return;
    }

    let cancelled = false;

    queueMicrotask(() => {
        if (cancelled) return;

        setUser(parsed);
        setBuktiBayarUrl(parsed.bukti_bayar_url || '');

        setFormData({
            nama_lengkap: parsed.nama_lengkap || '',
            email: parsed.email || '',
            passport_status: parsed.passport_status || 'BELUM_ADA',
            nama_orang_tua_wali: parsed.nama_orang_tua_wali || '',
            no_wa_orang_tua_wali: formatGuardianPhoneForInput(parsed.no_wa_orang_tua_wali || ''),
            parent_consent_granted: parsed.parent_consent_granted === true,
            tempat_lahir: parsed.tempat_lahir || '',
            tanggal_lahir: parsed.tanggal_lahir || '',
            jenis_kelamin: parsed.jenis_kelamin || 'Laki-laki',
            no_paspor: parsed.no_paspor || '',
            alamat_lengkap: parsed.alamat_lengkap || '',
            asal_sekolah: parsed.asal_sekolah || '',
            tahun_lulus: parsed.tahun_lulus || '',
            pilihan_kampus: parsed.pilihan_kampus || 'University of Jordan',
            pilihan_jurusan: parsed.pilihan_jurusan ?? 'Fiqh wa Ushul'
        });

        if (parsed.no_wa) {
            void fetchUploadedDocs(parsed.no_wa);
        }
    });

    return () => {
        cancelled = true;
    };
}, []);

    useEffect(() => {
        if (!user?.registration_payment?.deadline_at) return undefined;

        const timer = window.setInterval(() => setCountdownNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [user?.registration_payment?.deadline_at]);

    useEffect(() => {
        if (!user?.no_wa) return;

        let active = true;
        fetch('/api/followups/consent', { cache: 'no-store' })
            .then((response) => response.json().catch(() => null))
            .then((result) => {
                if (active && result?.success) setFollowupConsent(result.consented === true);
            })
            .catch(() => {});

        return () => { active = false; };
    }, [user?.no_wa]);

    const handleFollowupConsentChange = async (nextValue) => {
        setSavingFollowupConsent(true);
        setFollowupConsentMessage('');
        try {
            const response = await fetch('/api/followups/consent', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ consented: nextValue })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) {
                throw new Error(result?.message || 'Persetujuan belum dapat disimpan.');
            }
            setFollowupConsent(nextValue);
            setFollowupConsentMessage(result.message || 'Pengaturan persetujuan tersimpan.');
        } catch (error) {
            setFollowupConsentMessage(error.message || 'Persetujuan belum dapat disimpan.');
        } finally {
            setSavingFollowupConsent(false);
        }
    };

    const calculateProgress = () => {
        const fields = [
            formData.nama_lengkap, formData.tempat_lahir, formData.tanggal_lahir,
            formData.nama_orang_tua_wali, formData.no_wa_orang_tua_wali,
            formData.alamat_lengkap, formData.asal_sekolah,
            formData.tahun_lulus, formData.pilihan_kampus, formData.pilihan_jurusan,
            uploadedDocs['pasfoto'], uploadedDocs['ijazah'], uploadedDocs['transkrip'],
            uploadedDocs['akta_kelahiran'], buktiBayarUrl
        ];
        const filled = fields.filter((f) => f && String(f).trim() !== '').length;
        return Math.round((filled / fields.length) * 100);
    };

    const handleRequestOtp = async (e) => {
        e.preventDefault();
        setLoading(true);
        setMessage('');
        try {
            const res = await fetch('/api/auth/request-otp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ phone })
            });
            const data = await res.json();
            if (data.success) {
                setAuthStep(2);
                setMessage('✓ Kode OTP telah dikirim ke WhatsApp Anda!');
            } else {
                setMessage('✕ ' + data.message);
            }
        } catch {
            setMessage('✕ Gagal menghubungi server.');
        } finally {
            setLoading(false);
        }
    };

    const handleVerifyOtp = async (e) => {
        e.preventDefault();
        setLoading(true);
        setMessage('');
        try {
            const res = await fetch('/api/auth/verify-otp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ phone, otp })
            });
            const data = await res.json();
            if (data.success) {
                setUser(data.user);
                setBuktiBayarUrl(data.user.bukti_bayar_url || '');
                localStorage.setItem('kdj_user', JSON.stringify(data.user));
                setFormData({
                    nama_lengkap: data.user.nama_lengkap || '',
                    email: data.user.email || '',
                    passport_status: data.user.passport_status || 'BELUM_ADA',
                    nama_orang_tua_wali: data.user.nama_orang_tua_wali || '',
                    no_wa_orang_tua_wali: formatGuardianPhoneForInput(data.user.no_wa_orang_tua_wali || ''),
                    parent_consent_granted: data.user.parent_consent_granted === true,
                    tempat_lahir: data.user.tempat_lahir || '',
                    tanggal_lahir: data.user.tanggal_lahir || '',
                    jenis_kelamin: data.user.jenis_kelamin || 'Laki-laki',
                    no_paspor: data.user.no_paspor || '',
                    alamat_lengkap: data.user.alamat_lengkap || '',
                    asal_sekolah: data.user.asal_sekolah || '',
                    tahun_lulus: data.user.tahun_lulus || '',
                    pilihan_kampus: data.user.pilihan_kampus || 'University of Jordan',
                    pilihan_jurusan: data.user.pilihan_jurusan ?? 'Fiqh wa Ushul'
                });
                fetchUploadedDocs(data.user.no_wa);
            } else {
                setMessage('✕ ' + data.message);
            }
        } catch {
            setMessage('✕ Terjadi kesalahan jaringan.');
        } finally {
            setLoading(false);
        }
    };

    const handleEmailAuthenticatedUser = (customer) => {
        setUser(customer);
        setBuktiBayarUrl(customer.bukti_bayar_url || '');
        localStorage.setItem('kdj_user', JSON.stringify(customer));
        setFormData({
            nama_lengkap: customer.nama_lengkap || '',
            email: customer.email || emailAddress,
            passport_status: customer.passport_status || 'BELUM_ADA',
            nama_orang_tua_wali: customer.nama_orang_tua_wali || '',
            no_wa_orang_tua_wali: formatGuardianPhoneForInput(customer.no_wa_orang_tua_wali || ''),
            parent_consent_granted: customer.parent_consent_granted === true,
            tempat_lahir: customer.tempat_lahir || '',
            tanggal_lahir: customer.tanggal_lahir || '',
            jenis_kelamin: customer.jenis_kelamin || 'Laki-laki',
            no_paspor: customer.no_paspor || '',
            alamat_lengkap: customer.alamat_lengkap || '',
            asal_sekolah: customer.asal_sekolah || '',
            tahun_lulus: customer.tahun_lulus || '',
            pilihan_kampus: customer.pilihan_kampus || 'University of Jordan',
            pilihan_jurusan: customer.pilihan_jurusan ?? 'Fiqh wa Ushul'
        });
        if (customer.no_wa) fetchUploadedDocs(customer.no_wa);
    };

    const handleRequestEmailOtp = async (event) => {
        event?.preventDefault();
        setLoading(true);
        setMessage('');
        try {
            const response = await fetch('/api/auth/request-email-otp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: emailAddress })
            });
            const result = await response.json().catch(() => null);
            if (response.status === 429) {
                const retryAfter = Math.max(1, Number(response.headers.get('Retry-After')) || 1);
                setEmailRetryAfter(retryAfter);
                setMessage('❌ ' + (result?.message || 'Terlalu banyak permintaan.') + ' Coba kembali dalam ' + retryAfter + ' detik.');
            } else if (response.ok && result?.success === true) {
                setEmailAuthStep(2);
                setEmailOtp('');
                setEmailOnboardingToken('');
                setEmailRetryAfter(60);
                setMessage('✅ ' + result.message);
            } else {
                setMessage('❌ ' + (result?.message || 'Gagal mengirim kode OTP email.'));
            }
        } catch {
            setMessage('❌ Gagal menghubungi server email OTP.');
        } finally {
            setLoading(false);
        }
    };

    const handleVerifyEmailOtp = async (event) => {
        event.preventDefault();
        setLoading(true);
        setMessage('');
        try {
            const response = await fetch('/api/auth/verify-email-otp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: emailAddress, otp: emailOtp })
            });
            const result = await response.json().catch(() => null);
            if (response.status === 429) {
                const retryAfter = Math.max(1, Number(response.headers.get('Retry-After')) || 1);
                setEmailRetryAfter(retryAfter);
                setMessage('❌ ' + (result?.message || 'Terlalu banyak percobaan.') + ' Coba kembali dalam ' + retryAfter + ' detik.');
                return;
            }
            if (!response.ok || result?.success !== true) {
                setMessage('❌ ' + (result?.message || 'Kode OTP email belum dapat diverifikasi.'));
                return;
            }
            if (result.needsPhone === true) {
                setEmailOnboardingToken(result.onboardingToken || '');
                setEmailAddress(result.email || emailAddress);
                setEmailAuthStep(3);
                setMessage('✅ Email Anda berhasil diverifikasi. Lengkapi nomor WhatsApp aktif untuk membuat akun Portal KDJ.');
                return;
            }
            if (result.user) {
                handleEmailAuthenticatedUser(result.user);
            } else {
                setMessage('❌ Respons login email tidak lengkap. Silakan coba kembali.');
            }
        } catch {
            setMessage('❌ Terjadi kesalahan jaringan saat memverifikasi email.');
        } finally {
            setLoading(false);
        }
    };

    const handleCompleteEmailOnboarding = async (event) => {
        event.preventDefault();
        setLoading(true);
        setMessage('');
        try {
            const response = await fetch('/api/auth/complete-email-onboarding', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    onboardingToken: emailOnboardingToken,
                    phone: onboardingPhone
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true || !result.user) {
                setMessage('❌ ' + (result?.message || 'Gagal menyelesaikan pendaftaran awal.'));
                return;
            }
            handleEmailAuthenticatedUser(result.user);
        } catch {
            setMessage('❌ Terjadi kesalahan jaringan saat menyelesaikan pendaftaran awal.');
        } finally {
            setLoading(false);
        }
    };

    const handleChangeEmail = () => {
        setEmailAuthStep(1);
        setEmailOtp('');
        setEmailOnboardingToken('');
        setOnboardingPhone('');
        setEmailRetryAfter(0);
        setMessage('');
    };

    const handleSaveStep = async (nextStep) => {
        const isInitialPaymentSubmit = nextStep === 'initial_payment';
        const isFinalSubmit = nextStep === null;
        const hasPaidRegistration = user?.registration_payment?.status === 'PAID'
            || user?.status_pembayaran === 'Lunas';
        const hasExistingPaymentWorkflow = Boolean(user?.registration_payment?.id)
            || hasPaidRegistration
            || Boolean(user?.bukti_bayar_url)
            || ['Menunggu Verifikasi', 'Ditolak'].includes(user?.status_pembayaran);
        const isInitialSubmit = (isInitialPaymentSubmit || isFinalSubmit) && !hasExistingPaymentWorkflow;
        const isFinalSubmitStatusLocked = ['submitted', 'menunggu verifikasi', 'revisi diajukan', 'approved', 'final_submit']
            .includes(String(user?.status_pendaftaran || '').toLowerCase());
        if (isFinalSubmit && isFinalSubmitStatusLocked && !isUnlockedManually) {
            if (user?.registration_payment?.id) {
                await fetchUploadedDocs(user.no_wa);
                setWizardStep(4);
            }
            alert('Pendaftaran Anda sudah dikirim dan sedang diproses. Submit ulang formulir akademik tidak diperlukan.');
            return;
        }
        if (isInitialPaymentSubmit && hasExistingPaymentWorkflow) {
            setWizardStep(hasPaidRegistration ? (user?.status_pendaftaran === 'Approved' ? 5 : 4) : 3);
            return;
        }
        if (isFinalSubmit && !hasPaidRegistration) {
            if (hasExistingPaymentWorkflow) setWizardStep(3);
            alert('Pembayaran pendaftaran harus dikonfirmasi lunas sebelum berkas akademik dikirim untuk verifikasi.');
            return;
        }
        const isMinorApplicant = isMinorByBirthDate(formData.tanggal_lahir);

        if (isInitialSubmit && referralCode.trim()) {
            const normalizedCode = referralCode.trim().toUpperCase();
            if (referralValidation?.valid !== true || referralValidation.code !== normalizedCode) {
                alert('Periksa kode promo terlebih dahulu. Kode yang tidak valid tidak dapat digunakan untuk membuat invoice.');
                return;
            }
        }

        if (isInitialPaymentSubmit || isFinalSubmit) {
            const requiredFields = [
                'nama_lengkap', 'email', 'nama_orang_tua_wali', 'no_wa_orang_tua_wali',
                'tempat_lahir', 'tanggal_lahir', 'alamat_lengkap', 'asal_sekolah',
                'tahun_lulus', 'pilihan_kampus', 'passport_status'
            ];
            if (formData.passport_status === 'SUDAH_ADA' && !formData.no_paspor.trim()) {
                alert('Nomor paspor wajib diisi karena status paspor dipilih Sudah ada.');
                setWizardStep(1);
                return;
            }
            const missingFields = requiredFields.filter((field) => (
                formData[field] === null || formData[field] === undefined || String(formData[field]).trim() === ''
            ));
            if (formData.pilihan_kampus !== 'Markaz Lughah (WISE University)' && !formData.pilihan_jurusan) {
                missingFields.push('pilihan_jurusan');
            }
            if (missingFields.length > 0) {
                alert('Lengkapi seluruh data diri, email, kontak orang tua/wali, dan pilihan pendidikan terlebih dahulu.');
                setWizardStep(['nama_lengkap','email','nama_orang_tua_wali','no_wa_orang_tua_wali','tempat_lahir','tanggal_lahir','alamat_lengkap'].some((field) => missingFields.includes(field)) ? 1 : 2);
                return;
            }
            if (isMinorApplicant && formData.parent_consent_granted !== true) {
                alert('Pendaftar berusia di bawah 18 tahun wajib mencentang persetujuan orang tua/wali.');
                setWizardStep(1);
                return;
            }
            if (isFinalSubmit) {
                const requiredDocs = ['pasfoto', 'ijazah', 'transkrip', 'akta_kelahiran'];
                if (formData.passport_status === 'SUDAH_ADA') requiredDocs.push('paspor');
                const missingDocs = requiredDocs.filter((doc) => !uploadedDocs[doc]);
                if (missingDocs.length > 0) {
                    alert(`Mohon unggah seluruh dokumen wajib: ${missingDocs.join(', ').toUpperCase()}.`);
                    setWizardStep(4);
                    return;
                }
            }
        }

        setLoading(true);
        const currentStatus = (user?.status_pendaftaran || '').toLowerCase();
        const isRevision = currentStatus === 'rejected';

        try {
            const response = await fetch('/api/pendaftar', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    no_wa: user.no_wa,
                    ...formData,
                    passport_status: formData.passport_status,
                    is_initial_submit: isInitialSubmit,
                    is_final_submit: isFinalSubmit,
                    is_revision: isRevision,
                    referral_code: isInitialSubmit ? referralCode.trim().toUpperCase() : null
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                const errorMessage = result?.message || 'Terjadi kesalahan saat menyimpan pendaftaran.';
                if (response.status === 403) {
                    // Refresh server state when the server already considers this applicant Submitted/locked.
                    await fetchUploadedDocs(user.no_wa);
                }
                alert('Gagal menyimpan pendaftaran: ' + errorMessage);
                return;
            }

            const safeStatus = isFinalSubmit
                ? (isRevision ? 'Revisi Diajukan' : (result.user?.status_pendaftaran || 'draft_berkas'))
                : (isRevision ? 'Rejected' : (result.user?.status_pendaftaran || 'Draft'));
            const updatedUser = {
                ...user,
                ...formData,
                ...(result.user || {}),
                ...(result.payment ? { registration_payment: result.payment } : {}),
                status_pendaftaran: safeStatus
            };

            setUser(updatedUser);
            localStorage.setItem('kdj_user', JSON.stringify(updatedUser));

            if (isInitialPaymentSubmit) {
                // Create the invoice only after biodata, education, and the optional
                // referral have been validated; academic files stay locked until PAID.
                await fetchUploadedDocs(user.no_wa);
                setWizardStep(3);
            } else if (nextStep) {
                setWizardStep(nextStep);
            } else if (isFinalSubmit) {
                // Refresh applicant/payment ledger after the paid applicant submits the
                // completed academic documents for review.
                await fetchUploadedDocs(user.no_wa);
                setWizardStep(4);
            }
        } catch {
            alert('✕ Terjadi kesalahan saat menyimpan data.');
        } finally {
            setLoading(false);
        }
    };

    const handleFileUpload = async (e, jenisDokumen) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const isPaymentProofUpload = jenisDokumen === 'bukti_bayar';
        const isRegistrationPaid = user?.registration_payment?.status === 'PAID'
            || user?.status_pembayaran === 'Lunas';
        if (!isPaymentProofUpload && !isRegistrationPaid) {
            alert('Berkas akademik hanya dapat diunggah setelah pembayaran pendaftaran dikonfirmasi lunas.');
            e.target.value = '';
            return;
        }

        const fileValidation = validateApplicantDocumentMetadata(file);
        if (!fileValidation.ok) {
            alert(fileValidation.message);
            return;
        }
        const originalExtension = String(file.name || '').toLowerCase().split('.').pop();
        const acceptedExtensions = file.type === 'application/pdf'
            ? ['pdf']
            : file.type === 'image/jpeg'
                ? ['jpg', 'jpeg']
                : ['png'];
        if (!acceptedExtensions.includes(originalExtension)) {
            alert('Ekstensi file harus sesuai dengan tipe PDF, JPEG, atau PNG.');
            return;
        }

        setUploadingDoc(jenisDokumen);
        const data = new FormData();
        data.append('file', file);
        data.append('jenis_dokumen', jenisDokumen);
        data.append('no_wa', user.no_wa);

        try {
            const res = await fetch('/api/upload-dokumen', {
                method: 'POST',
                body: data
            });
            const result = await res.json();

            if (result.success) {
                if (jenisDokumen === 'bukti_bayar') {
                    setBuktiBayarUrl(result.url);
                    const updatedUser = {
                        ...user,
                        bukti_bayar_url: result.url,
                        status_pembayaran: 'Menunggu Verifikasi',
                        registration_payment: user.registration_payment
                            ? { ...user.registration_payment, status: 'PROOF_SUBMITTED' }
                            : user.registration_payment
                    };
                    setUser(updatedUser);
                    localStorage.setItem('kdj_user', JSON.stringify(updatedUser));
                    await fetchUploadedDocs(user.no_wa);
                    alert('✓ Bukti transfer pembayaran berhasil diunggah dan menunggu pemeriksaan Admin!');
                } else {
                    setUploadedDocs((prev) => ({ ...prev, [jenisDokumen]: result.doc }));
                    alert(`✓ Dokumen ${jenisDokumen} berhasil diunggah!`);
                }
            } else {
                alert('✕ Gagal upload: ' + result.message);
            }
        } catch {
            alert('✕ Terjadi kesalahan saat mengunggah file.');
        } finally {
            setUploadingDoc('');
        }
    };

    const handleLogout = async () => {
        try {
            await fetch('/api/auth/verify-otp', { method: 'DELETE' });
        } catch {}
        localStorage.removeItem('kdj_user');
        setUser(null);
        setFollowupConsent(false);
        setFollowupConsentMessage('');
        setOtp('');
        setAuthStep(1);
    };

    // ================= TAMPILAN DASHBOARD =================
    if (user) {
        const progress = calculateProgress();
        const rawStatus = user.status_pendaftaran || 'Draft';
        const normStatus = rawStatus.toLowerCase();

        // Status penguncian form & deteksi mode revisi
        const isRejected = normStatus === 'rejected';
        const isApproved = normStatus === 'approved';
        const isWaitingVerification =
            ['submitted', 'menunggu verifikasi', 'revisi diajukan', 'final_submit'].includes(normStatus);

        // Academic form/document lock is independent of whether proof of payment has been uploaded.
        const isAcademicLocked = (isApproved || isWaitingVerification) && !isUnlockedManually;

        const persistedPaymentStatus = user?.registration_payment?.status
            || (user?.status_pembayaran === 'Lunas' ? 'PAID'
                : user?.status_pembayaran === 'Menunggu Verifikasi' ? 'PROOF_SUBMITTED'
                    : user?.status_pembayaran === 'Ditolak' ? 'REVISION_REQUIRED'
                        : 'PENDING_PAYMENT');
        const deadlineMs = Date.parse(user?.registration_payment?.deadline_at || '');
        const deadlineExpired = Number.isFinite(deadlineMs)
            && countdownNow > 0
            && deadlineMs <= countdownNow;
        const paymentStatus = deadlineExpired
            && ['PENDING_PAYMENT', 'REOPENED', 'REVISION_REQUIRED'].includes(persistedPaymentStatus)
                ? 'EXPIRED'
                : persistedPaymentStatus;
        const paymentRemainingMs = Number.isFinite(deadlineMs) && countdownNow > 0
            ? Math.max(0, deadlineMs - countdownNow)
            : null;
        const paymentCountdown = paymentRemainingMs === null
            ? null
            : [
                Math.floor(paymentRemainingMs / 3600000),
                Math.floor((paymentRemainingMs % 3600000) / 60000),
                Math.floor((paymentRemainingMs % 60000) / 1000)
            ].map((value) => String(value).padStart(2, '0')).join(':');
        const paymentStatusLabel = ({
            PENDING_PAYMENT: 'Menunggu Pembayaran',
            PROOF_SUBMITTED: 'Menunggu Verifikasi Admin',
            REVISION_REQUIRED: 'Bukti Pembayaran Perlu Revisi',
            PAID: 'Lunas',
            EXPIRED: 'Kedaluwarsa',
            REOPENED: 'Tagihan Dibuka Kembali'
        })[paymentStatus] || 'Belum Ada Tagihan';
        const hasPaidRegistration = paymentStatus === 'PAID';
        const canUploadPaymentProof = Boolean(user?.registration_payment?.id)
            && !hasPaidRegistration
            && ['PENDING_PAYMENT', 'REVISION_REQUIRED', 'REOPENED'].includes(paymentStatus);
        const hasExistingPaymentWorkflow = Boolean(user?.registration_payment?.id)
            || hasPaidRegistration
            || Boolean(user?.bukti_bayar_url)
            || ['Menunggu Verifikasi', 'Ditolak'].includes(user?.status_pembayaran);
        const isInitialSubmit = !hasExistingPaymentWorkflow && !isAcademicLocked;

        const inputClass =
            'w-full px-3.5 py-2.5 bg-white text-slate-900 placeholder:text-slate-400 disabled:bg-slate-100 disabled:text-slate-500 border border-slate-300 rounded-lg text-sm focus:outline-none focus:border-[#06315b] focus:ring-1 focus:ring-[#06315b]';
        const standardMajors = ['Fiqh wa Ushul', 'Ushuluddin', 'Ekonomi Syariah', 'Dirosat Islamiyah', 'Sastra Arab', 'Umum'];
        const wiseOnlineMajors = ["Fiqh Syafi'i", 'Fiqh Hanafi', 'Fiqh Maliki'];
        const campusMajors = formData.pilihan_kampus === 'WISE Online'
            ? wiseOnlineMajors
            : standardMajors;
        const activeCampuses = [
            'University of Jordan',
            'Yarmouk University',
            'WISE University',
            'WISE Online',
            'Markaz Lughah (WISE University)'
        ];
        const legacyMajors = ['Syariah', 'Aqidah', 'Fiqh wa Ushuluhu', 'Bahasa & Sastra Arab', 'Syariah / Ushuluddin'];
        const isLegacyMajorValue = Boolean(formData.pilihan_jurusan)
            && !campusMajors.includes(formData.pilihan_jurusan)
            && legacyMajors.includes(formData.pilihan_jurusan);
        const isLegacyCampusValue = !activeCampuses.includes(formData.pilihan_kampus);
        const requiredAcademicDocs = [
            'pasfoto', 'ijazah', 'transkrip', 'akta_kelahiran',
            ...(formData.passport_status === 'SUDAH_ADA' ? ['paspor'] : [])
        ];
        const pendingRequiredDocs = requiredAcademicDocs.filter((docType) => uploadedDocs[docType]?.status_dokumen !== 'approved');
        const isUmumConsultationPending = String(formData.pilihan_jurusan || '').trim().toLowerCase() === 'umum';
        const canAccessDeparturePackage = isApproved && hasPaidRegistration && pendingRequiredDocs.length === 0 && !isUmumConsultationPending;

        return (
            <div className="min-h-screen bg-slate-100 text-slate-800 pb-14">
                <OfficialHeader
                    rightAction={
                        <button
                            onClick={handleLogout}
                            className="px-4 py-1.5 bg-amber-400 hover:bg-amber-300 text-[#06315b] font-bold text-xs rounded-lg transition shadow-sm"
                        >
                            Keluar (Logout)
                        </button>
                    }
                />

                <div className="bg-[#06315b] text-white pt-6 pb-24 px-4 sm:px-6 text-center">
                    <div className="w-16 h-0.5 bg-amber-400 mx-auto mb-3" />
                    <h1 className="text-xl sm:text-2xl font-extrabold uppercase tracking-wide">
                        PORTAL PENDAFTARAN MAHASISWA BARU KDJ
                    </h1>
                    <p className="text-xs sm:text-sm text-slate-200 max-w-2xl mx-auto mt-1">
                        Lengkapi tahapan biodata, pilihan universitas di Yordania, dokumen pemberkasan, serta pembayaran administrasi Anda di bawah ini.
                    </p>
                </div>

                <div className="max-w-6xl mx-auto px-4 sm:px-6 -mt-14 grid grid-cols-1 lg:grid-cols-4 gap-6 relative z-10 items-start">
                    <div className="lg:col-span-3 min-w-0 bg-white rounded-2xl shadow-md border-t-4 border-amber-400 p-6 sm:p-8">

                        {/* BANNER STATUS & CATATAN ADMIN */}
                        {isRejected && (
                            <div className="mb-8 p-5 bg-red-50 border-l-4 border-red-600 rounded-r-xl shadow-sm">
                                <div className="flex items-center justify-between flex-wrap gap-2">
                                    <h3 className="text-red-800 font-extrabold text-base flex items-center gap-2">
                                        Berkas / Pembayaran Perlu Direvisi (Ditolak Sementara)
                                    </h3>
                                    <span className="px-3 py-1 text-[11px] font-extrabold bg-red-200 text-red-900 rounded-full uppercase">
                                        Perlu Perbaikan
                                    </span>
                                </div>
                                <div className="mt-3 p-3.5 bg-white border border-red-200 rounded-lg text-sm text-slate-800 font-semibold">
                                    Catatan Admin: &ldquo;{user.catatan_admin || 'Mohon periksa kembali kelengkapan dan kejelasan dokumen atau bukti pembayaran Anda.'}&rdquo;
                                </div>
                                <p className="text-red-700 mt-2.5 text-xs">
                                    Silakan unggah ulang dokumen yang diminta pada <strong>Halaman 4</strong> atau bukti bayar pada <strong>Halaman 3</strong>, lalu klik tombol <strong>Kirim Ulang Perbaikan</strong>.
                                </p>
                            </div>
                        )}

                        {isWaitingVerification && (
                            <div className="mb-8 p-5 bg-amber-50 border-l-4 border-amber-400 rounded-r-xl shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                <div>
                                    <h3 className="text-[#06315b] font-extrabold text-base flex items-center gap-2">
                                        Pendaftaran Sedang Diverifikasi Tim Admin
                                    </h3>
                                    <p className="text-slate-600 mt-1 text-xs leading-relaxed">
                                        {isUnlockedManually
                                            ? 'Mode edit aktif. Jangan lupa klik simpan setelah memperbarui data Anda.'
                                            : 'Formulir dan dokumen Anda saat ini dikunci sementara karena sedang dalam antrean pemeriksaan.'}
                                    </p>
                                </div>
                                {!isUnlockedManually && (
                                    <button
                                        type="button"
                                        onClick={() => setIsUnlockedManually(true)}
                                        className="px-3.5 py-2 bg-white hover:bg-slate-100 text-[#06315b] border border-amber-400 rounded-lg text-xs font-bold shrink-0 shadow-sm transition"
                                    >
                                        Edit Data / Berkas
                                    </button>
                                )}
                            </div>
                        )}

                        {isApproved && (
                            <div className="mb-8 p-5 bg-emerald-50 border-l-4 border-emerald-600 rounded-r-xl shadow-sm">
                                <h3 className="text-emerald-800 font-extrabold text-base flex items-center gap-2">
                                    ✓ Pendaftaran & Berkas Disetujui (Approved)
                                </h3>
                                <p className="text-emerald-700 mt-1 text-xs leading-relaxed">
                                    Alhamdulillah! Seluruh berkas persyaratan dan pembayaran administrasi Anda telah dinyatakan lengkap dan valid oleh Tim Kuliah di Jordan.
                                </p>
                                {user.catatan_admin && (
                                    <div className="mt-2 p-2.5 bg-white border border-emerald-200 rounded-lg text-xs text-slate-700">
                                        <strong>Pesan Admin:</strong> {user.catatan_admin}
                                    </div>
                                )}
                            </div>
                        )}


                        {/* WIZARD NAVIGATION (6 HALAMAN PENDAFTARAN) */}
                        <div className="mb-10 overflow-x-auto pb-2 sm:overflow-visible">
                            <div className="mx-auto grid min-w-[672px] max-w-2xl grid-cols-6 sm:min-w-0">
                                {[
                                    { num: 1, label: 'Data Diri' },
                                    { num: 2, label: 'Pemilihan Kampus & Jurusan' },
                                    { num: 3, label: 'Pembayaran Pendaftaran' },
                                    { num: 4, label: 'Isi Berkas' },
                                    { num: 5, label: 'Paket & Pembayaran' },
                                    { num: 6, label: 'Status Keberangkatan' }
                                ].map((item, idx) => (
                                    <div key={item.num} className="relative flex min-w-0 flex-col items-center">
                                        {idx < 5 && (
                                            <div
                                                aria-hidden="true"
                                                className={"absolute left-1/2 right-[-50%] top-5 z-0 h-0.5 transition " + (wizardStep > item.num ? "bg-[#06315b]" : "bg-slate-200")}
                                            />
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => setWizardStep(item.num)}
                                            aria-current={wizardStep === item.num ? 'step' : undefined}
                                            className="relative z-10 flex w-full min-w-0 flex-col items-center rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2"
                                        >
                                            <div className={"flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 text-sm font-bold transition " + (wizardStep === item.num ? "border-[#06315b] bg-amber-400 text-[#06315b] shadow" : wizardStep > item.num ? "border-[#06315b] bg-[#06315b] text-white" : "border-slate-300 bg-white text-slate-400")}>
                                                {item.num}
                                            </div>
                                            <span className={"mt-2 max-w-[112px] whitespace-normal break-words text-center text-[10.5px] font-bold leading-tight sm:text-[11px] " + (wizardStep >= item.num ? "text-[#06315b]" : "text-slate-400")}>
                                                {item.label}
                                            </span>
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* STEP 1: DATA DIRI */}
                        {wizardStep === 1 && (
                            <div className="space-y-6">
                                <div className="border-l-4 border-[#06315b] pl-3">
                                    <h2 className="text-base font-bold text-[#06315b]">
                                        1. Isi Data Diri
                                    </h2>
                                    <p className="text-xs text-slate-500">Isi identitas diri sesuai dengan Paspor atau KTP resmi.</p>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                                    <div>
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Nama Lengkap (Sesuai Paspor) <span className="text-red-500">*</span></label>
                                        <input
                                            type="text"
                                            disabled={isAcademicLocked}
                                            value={formData.nama_lengkap}
                                            onChange={(e) => setFormData({ ...formData, nama_lengkap: e.target.value })}
                                            placeholder="Masukkan nama lengkap"
                                            className={inputClass}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Jenis Kelamin <span className="text-red-500">*</span></label>
                                        <select
                                            disabled={isAcademicLocked}
                                            value={formData.jenis_kelamin}
                                            onChange={(e) => setFormData({ ...formData, jenis_kelamin: e.target.value })}
                                            className={inputClass}
                                        >
                                            <option value="Laki-laki">Laki-laki (Male)</option>
                                            <option value="Perempuan">Perempuan (Female)</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Tempat Lahir <span className="text-red-500">*</span></label>
                                        <input
                                            type="text"
                                            disabled={isAcademicLocked}
                                            value={formData.tempat_lahir}
                                            onChange={(e) => setFormData({ ...formData, tempat_lahir: e.target.value })}
                                            placeholder="Contoh: Semarang"
                                            className={inputClass}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Tanggal Lahir <span className="text-red-500">*</span></label>
                                        <input
                                            type="date"
                                            disabled={isAcademicLocked}
                                            value={formData.tanggal_lahir}
                                            onChange={(e) => setFormData({ ...formData, tanggal_lahir: e.target.value })}
                                            className={inputClass}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Status Paspor <span className="text-red-500">*</span></label>
                                        <select
                                            disabled={isAcademicLocked}
                                            value={formData.passport_status}
                                            onChange={(event) => setFormData({ ...formData, passport_status: event.target.value })}
                                            className={inputClass}
                                        >
                                            <option value="SUDAH_ADA">Sudah ada</option>
                                            <option value="BELUM_ADA">Belum ada</option>
                                        </select>
                                        {formData.passport_status === 'SUDAH_ADA' ? (
                                            <>
                                                <label className="block text-xs font-semibold text-slate-700 mt-3 mb-1.5">Nomor Paspor <span className="text-red-500">*</span></label>
                                                <input
                                                    type="text"
                                                    disabled={isAcademicLocked}
                                                    value={formData.no_paspor}
                                                    onChange={(event) => setFormData({ ...formData, no_paspor: event.target.value })}
                                                    placeholder="Contoh: X1234567"
                                                    className={inputClass}
                                                />
                                            </>
                                        ) : (
                                            <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] leading-relaxed text-amber-900">
                                                Paspor belum tersedia. Paspor wajib diserahkan langsung kepada Admin Verifikator paling lambat H-45 sebelum keberangkatan. Kolom nomor dan upload paspor tidak diperlukan pada tahap ini.
                                            </p>
                                        )}
                                    </div>
                                    <div>
                                        <label htmlFor="registration-email" className="block text-xs font-semibold text-slate-700 mb-1.5">Email Aktif <span className="text-red-500">*</span></label>
                                        <input
                                            id="registration-email"
                                            type="email"
                                            autoComplete="email"
                                            maxLength={254}
                                            disabled={isAcademicLocked}
                                            value={formData.email}
                                            onChange={(event) => setFormData({ ...formData, email: event.target.value.trimStart() })}
                                            placeholder="nama@email.com"
                                            className={inputClass}
                                        />
                                        <p className="mt-1 text-[10px] text-slate-500">Email ini disimpan sebagai kontak utama dan dapat digunakan untuk login melalui Email OTP. Pastikan alamat email selalu aktif dan dapat Anda akses.</p>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Nomor WhatsApp Terdaftar</label>
                                        <input
                                            type="text"
                                            disabled
                                            value={user.no_wa || ''}
                                            className="w-full px-3.5 py-2.5 bg-slate-100 border border-slate-200 rounded-lg text-sm text-slate-500 font-mono"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Nama Orang Tua/Wali <span className="text-red-500">*</span></label>
                                        <input
                                            type="text"
                                            maxLength={150}
                                            disabled={isAcademicLocked}
                                            value={formData.nama_orang_tua_wali}
                                            onChange={(e) => setFormData({ ...formData, nama_orang_tua_wali: e.target.value })}
                                            placeholder="Masukkan nama orang tua/wali"
                                            className={inputClass}
                                        />
                                    </div>
                                    <div>
                                        <label htmlFor="parent-whatsapp-phone" className="block text-xs font-semibold text-slate-700 mb-1.5">Nomor WhatsApp Orang Tua/Wali <span className="text-red-500">*</span></label>
                                        <input
                                            id="parent-whatsapp-phone"
                                            type="tel"
                                            inputMode="tel"
                                            autoComplete="tel-national"
                                            maxLength={20}
                                            disabled={isAcademicLocked}
                                            value={formData.no_wa_orang_tua_wali}
                                            onChange={(e) => setFormData({ ...formData, no_wa_orang_tua_wali: e.target.value })}
                                            placeholder="Contoh: 081234567890"
                                            className={inputClass}
                                        />
                                        <p className="mt-1 text-[10px] text-slate-500">Nomor WhatsApp aktif yang dapat dihubungi.</p>
                                    </div>
                                    {isMinorByBirthDate(formData.tanggal_lahir) && (
                                        <div className="md:col-span-2 rounded-xl border border-amber-300 bg-amber-50 p-4">
                                            <p className="text-xs font-extrabold text-amber-950">Persetujuan Orang Tua/Wali — Wajib karena usia di bawah 18 tahun</p>
                                            <label className="mt-2 flex items-start gap-2 text-xs leading-relaxed text-amber-950">
                                                <input
                                                    type="checkbox"
                                                    checked={formData.parent_consent_granted === true}
                                                    disabled={isAcademicLocked}
                                                    onChange={(event) => setFormData({ ...formData, parent_consent_granted: event.target.checked })}
                                                    className="mt-0.5 h-4 w-4 accent-[#06315b]"
                                                />
                                                <span>Saya menyatakan bahwa orang tua/wali telah mengetahui dan menyetujui proses pendaftaran serta pengurusan studi saya melalui KDJ.</span>
                                            </label>
                                            <p className="mt-2 text-[10px] text-amber-800">Kotak ini tidak dicentang otomatis. Server menghitung usia berdasarkan tanggal kalender Asia/Jakarta.</p>
                                        </div>
                                    )}
                                    <div className="md:col-span-2">
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Alamat Lengkap Domisili <span className="text-red-500">*</span></label>
                                        <textarea
                                            rows={2}
                                            disabled={isAcademicLocked}
                                            value={formData.alamat_lengkap}
                                            onChange={(e) => setFormData({ ...formData, alamat_lengkap: e.target.value })}
                                            placeholder="Nama jalan, kecamatan, kabupaten/kota, provinsi..."
                                            className={inputClass}
                                        />
                                    </div>
                                </div>

                                <div className="flex justify-end pt-4 border-t border-slate-100">
                                    {isAcademicLocked ? (
                                        <button type="button" onClick={() => setWizardStep(2)} className="px-6 py-2.5 bg-[#06315b] text-amber-400 text-sm font-bold rounded-lg transition shadow">
                                            Lanjut ke Step 2 &rarr;
                                        </button>
                                    ) : (
                                        <button type="button" onClick={() => handleSaveStep(2)} disabled={loading} className="px-6 py-2.5 bg-[#06315b] hover:bg-[#042444] text-amber-400 text-sm font-bold rounded-lg transition shadow">
                                            {loading ? 'Menyimpan...' : 'Simpan & Lanjut (Next) >'}
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* STEP 2: KAMPUS & JURUSAN */}
                        {wizardStep === 2 && (
                            <div className="space-y-6">
                                <div className="border-l-4 border-[#06315b] pl-3">
                                    <h2 className="text-base font-bold text-[#06315b]">2. Pemilihan Kampus & Jurusan</h2>
                                    <p className="text-xs text-slate-500">Masukkan data sekolah asal serta kampus tujuan Anda di Yordania.</p>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                                    <div>
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Nama Sekolah / Pesantren Asal <span className="text-red-500">*</span></label>
                                        <input
                                            type="text"
                                            disabled={isAcademicLocked}
                                            value={formData.asal_sekolah}
                                            onChange={(e) => setFormData({ ...formData, asal_sekolah: e.target.value })}
                                            placeholder="Contoh: MA Al-Irsyad / SMA Negeri 1"
                                            className={inputClass}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Tahun Kelulusan <span className="text-red-500">*</span></label>
                                        <input
                                            type="number"
                                            disabled={isAcademicLocked}
                                            value={formData.tahun_lulus}
                                            onChange={(e) => setFormData({ ...formData, tahun_lulus: e.target.value })}
                                            placeholder="Contoh: 2026"
                                            className={inputClass}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">Pilihan Kampus / Program <span className="text-red-500">*</span></label>
                                        <select
                                            disabled={isAcademicLocked}
                                            value={formData.pilihan_kampus}
                                            onChange={(event) => {
                                                const nextCampus = event.target.value;
                                                const nextMajors = nextCampus === 'WISE Online'
                                                    ? wiseOnlineMajors
                                                    : nextCampus === 'Markaz Lughah (WISE University)' ? [] : standardMajors;
                                                setFormData({
                                                    ...formData,
                                                    pilihan_kampus: nextCampus,
                                                    pilihan_jurusan: nextMajors[0] || ''
                                                });
                                            }}
                                            className={inputClass}
                                        >
                                            {isLegacyCampusValue && (
                                                <option value={formData.pilihan_kampus} disabled>
                                                    {formData.pilihan_kampus} (data lama — tidak tersedia untuk pilihan baru)
                                                </option>
                                            )}
                                            <option value="University of Jordan">University of Jordan</option>
                                            <option value="Yarmouk University">Yarmouk University</option>
                                            <option value="WISE University">WISE University</option>
                                            <option value="WISE Online">WISE Online</option>
                                            <option value="Markaz Lughah (WISE University)">Markaz Lughah (WISE University)</option>
                                        </select>
                                    </div>
                                    <div>
                                        {formData.pilihan_kampus === 'Markaz Lughah (WISE University)' ? (
                                            <>
                                                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Jurusan</label>
                                                <div className="rounded-lg border border-slate-200 bg-slate-100 p-3 text-xs text-slate-600">
                                                    Program Markaz Lughah (WISE University) tidak menggunakan pilihan jurusan.
                                                </div>
                                            </>
                                        ) : (
                                            <>
                                                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Pilihan Jurusan <span className="text-red-500">*</span></label>
                                                <select
                                                    disabled={isAcademicLocked}
                                                    value={formData.pilihan_jurusan}
                                                    onChange={(event) => setFormData({ ...formData, pilihan_jurusan: event.target.value })}
                                                    className={inputClass}
                                                >
                                                    {isLegacyMajorValue && (
                                                        <option value={formData.pilihan_jurusan} disabled>
                                                            {formData.pilihan_jurusan} (data lama — tidak tersedia untuk pilihan baru)
                                                        </option>
                                                    )}
                                                    {campusMajors.map((major) => (
                                                        <option key={major} value={major}>
                                                            {major === 'Umum' ? 'Umum (wajib konsultasi Admin)' : major}
                                                        </option>
                                                    ))}
                                                </select>
                                                {formData.pilihan_jurusan === 'Umum' ? (
                                                    <p className="mt-1.5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] leading-relaxed text-amber-900">
                                                        Pilihan Umum otomatis menahan pemilihan paket keberangkatan sampai Admin Konsultan menyelesaikan konsultasi dan menetapkan program.
                                                    </p>
                                                ) : (
                                                    <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                                                        Pilihan jurusan mengikuti kampus/program yang dipilih.
                                                    </p>
                                                )}
                                            </>
                                        )}
                                    </div>
                                </div>

                                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
                                    <label className="flex items-start gap-3 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={followupConsent}
                                            disabled={savingFollowupConsent}
                                            onChange={(event) => void handleFollowupConsentChange(event.target.checked)}
                                            className="mt-0.5 h-4 w-4 accent-[#06315b]"
                                        />
                                        <span className="text-xs leading-relaxed text-slate-700">
                                            Saya setuju menerima maksimal 3 pesan tindak lanjut WhatsApp dari Kuliah di Jordan (KDJ) terkait pertanyaan saya sebelumnya, pada sekitar H+1, H+3, dan H+7 setelah percakapan. Saya dapat menghentikannya kapan saja dengan membalas STOP.
                                            <span className="block text-[10px] text-slate-500 mt-1">Opsional. Tidak dicentang secara default dan tidak memengaruhi proses pendaftaran.</span>
                                        </span>
                                    </label>
                                    {savingFollowupConsent && <p className="text-[10px] text-slate-500">Menyimpan persetujuan...</p>}
                                    {followupConsentMessage && <p role="status" className="text-[10px] text-slate-600">{followupConsentMessage}</p>}
                                </div>

                                {isInitialSubmit && (
                                    <section className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3" aria-label="Kode Promo atau Referral">
                                        <div>
                                            <label htmlFor="registration-referral-code" className="text-sm font-extrabold text-[#06315b]">Kode Promo / Referral (Opsional)</label>
                                            <p className="mt-1 text-xs text-slate-500">Masukkan kode promo sebelum konfirmasi Halaman 2. Nominal potongan final dihitung dan dikunci server-side pada snapshot tagihan.</p>
                                        </div>
                                        <div className="flex flex-col sm:flex-row gap-2">
                                            <input id="registration-referral-code" type="text" value={referralCode} maxLength={40} autoComplete="off" spellCheck={false}
                                                placeholder="Masukkan kode promo" aria-label="Kode Promo / Referral (Opsional)"
                                                onChange={(event) => { setReferralCode(event.target.value.toUpperCase()); setReferralValidation(null); }}
                                                className={inputClass + ' uppercase'} />
                                            <button type="button" onClick={handleCheckReferralCode}
                                                disabled={checkingReferralCode || !referralCode.trim()}
                                                className="shrink-0 rounded-lg bg-[#06315b] px-4 py-2.5 text-xs font-bold text-amber-300 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500">
                                                {checkingReferralCode ? 'Memeriksa...' : 'Terapkan / Cek Kode'}
                                            </button>
                                            <button type="button" onClick={() => { setReferralCode(''); setReferralValidation(null); }}
                                                disabled={!referralCode && !referralValidation}
                                                className="shrink-0 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 disabled:cursor-not-allowed disabled:text-slate-400">
                                                Hapus
                                            </button>
                                        </div>
                                        {!referralCode.trim() ? (
                                            <p className="text-xs text-slate-500">Kode referral tidak wajib. Anda tetap dapat melanjutkan tanpa kode.</p>
                                        ) : referralValidation?.valid === true && referralValidation.code === referralCode.trim().toUpperCase() ? (
                                            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-1">
                                                <p className="font-bold">Kode {referralValidation.code} berhasil diterapkan.</p>
                                                <p>Diskon biaya pendaftaran: {new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Number(referralValidation.registration_discount_amount_idr) || 0)}.</p>
                                                <p className="font-semibold">Estimasi biaya pendaftaran: {new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Math.max(0, 2000000 - (Number(referralValidation.registration_discount_amount_idr) || 0)))}.</p>
                                                {(Number(referralValidation.platinum_extra_discount_amount_idr) || 0) > 0 && (
                                                    <p>Potongan tambahan paket Platinum: {new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Number(referralValidation.platinum_extra_discount_amount_idr) || 0)} (terpisah dari biaya pendaftaran).</p>
                                                )}
                                            </div>
                                        ) : (
                                            <p role="alert" className="text-xs font-medium text-rose-700">
                                                {referralValidation?.valid === false
                                                    ? (referralValidation.message || 'Kode promo belum valid. Periksa kembali atau hapus kode untuk melanjutkan tanpa promo.')
                                                    : 'Tekan Terapkan / Cek Kode untuk memeriksa kode sebelum mengirim pendaftaran.'}
                                            </p>
                                        )}
                                    </section>
                                )}

                                <FinancialDocumentsList
                                    title="Invoice & Kwitansi Pendaftaran"
                                    description="Invoice tagihan pendaftaran dan kuitansi setelah pembayaran diverifikasi Admin."
                                    compact
                                />

                                <div className="flex flex-wrap justify-between items-center gap-3 pt-4 border-t border-slate-100">
                                    <button type="button" onClick={() => setWizardStep(1)} className="px-5 py-2.5 border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-semibold rounded-lg transition">
                                        &lt; Kembali
                                    </button>
                                    {isAcademicLocked || !isInitialSubmit ? (
                                        <button type="button" onClick={() => setWizardStep(user?.status_pendaftaran === 'Approved' ? 5 : hasPaidRegistration ? 4 : 3)} className="px-6 py-2.5 bg-[#06315b] text-amber-400 text-sm font-bold rounded-lg transition shadow">
                                            Lanjut ke Halaman Berikutnya &rarr;
                                        </button>
                                    ) : (
                                        <button type="button" onClick={() => handleSaveStep('initial_payment')} disabled={loading} className="px-6 py-2.5 bg-[#06315b] hover:bg-[#042444] text-amber-400 text-sm font-bold rounded-lg transition shadow">
                                            {loading ? 'Membuat tagihan...' : 'Konfirmasi Selesai & Buat Tagihan'}
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* STEP 3: PEMBAYARAN PENDAFTARAN */}
                        {wizardStep === 3 && (
                            <div className="space-y-6">
                                <div className="border-l-4 border-[#06315b] pl-3">
                                    <h2 className="text-base font-bold text-[#06315b]">3. Pembayaran Pendaftaran</h2>
                                    <p className="text-xs text-slate-500">Selesaikan pembayaran tagihan pendaftaran dan unggah bukti transfer Anda di bawah ini.</p>
                                </div>

                                {/* Ringkasan Tagihan */}
                                <div className="p-5 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                                    <div className="flex justify-between items-center text-xs sm:text-sm text-slate-600 border-b border-slate-200 pb-3">
                                        <span>Deskripsi Tagihan</span>
                                        <span className="font-bold text-[#06315b]">Biaya Pendaftaran & Pemberkasan KDJ</span>
                                    </div>
                                    <div className="flex justify-between items-center text-xs sm:text-sm text-slate-600 border-b border-slate-200 pb-3">
                                        <span>Status Pembayaran</span>
                                        <span className={`px-2.5 py-0.5 rounded font-extrabold uppercase text-[11px] ${
                                            hasPaidRegistration
                                                ? 'bg-emerald-200 text-emerald-900'
                                                : paymentStatus === 'REVISION_REQUIRED' || paymentStatus === 'EXPIRED'
                                                    ? 'bg-red-200 text-red-900'
                                                    : paymentStatus === 'PROOF_SUBMITTED'
                                                        ? 'bg-amber-200 text-amber-900'
                                                        : 'bg-slate-200 text-slate-700'
                                        }`}>
                                            {paymentStatusLabel}
                                        </span>
                                    </div>
                                    {Number(user.registration_payment?.base_amount_idr) > 0 && (
                                        <>
                                            <div className="flex justify-between items-center text-xs sm:text-sm text-slate-600">
                                                <span>Tarif dasar pendaftaran</span>
                                                <span className="font-semibold">Rp {Number(user.registration_payment.base_amount_idr).toLocaleString('id-ID')}</span>
                                            </div>
                                            {Number(user.registration_payment.discount_amount_idr) > 0 && (
                                                <div className="flex justify-between items-center text-xs sm:text-sm text-emerald-700">
                                                    <span>Potongan referral tersimpan</span>
                                                    <span className="font-semibold">Rp {Number(user.registration_payment.discount_amount_idr).toLocaleString('id-ID')}</span>
                                                </div>
                                            )}
                                        </>
                                    )}
                                    <div className="flex justify-between items-center pt-1">
                                        <span className="text-sm font-bold text-slate-800">Total Nominal Tagihan</span>
                                        <span className="text-xl sm:text-2xl font-extrabold text-[#06315b]">
                                            {user.registration_payment?.id || hasPaidRegistration || user.bukti_bayar_url
                                                ? 'Rp ' + Number(user.registration_payment?.amount_idr ?? user.nominal_tagihan ?? 2000000).toLocaleString('id-ID')
                                                : 'Belum diterbitkan'}
                                        </span>
                                    </div>
                                </div>

                                {user?.registration_payment?.deadline_at && ['PENDING_PAYMENT', 'REOPENED'].includes(paymentStatus) && (
                                    <div className={`p-4 border rounded-xl ${paymentRemainingMs === 0 ? 'border-red-300 bg-red-50' : 'border-amber-300 bg-amber-50'}`}>
                                        <div className="text-xs font-bold text-[#06315b]">Batas Pembayaran 24 Jam</div>
                                        <div className="text-2xl font-extrabold font-mono mt-1 text-[#06315b]">
                                            {paymentCountdown || 'Menghitung...'}
                                        </div>
                                        <p className="text-[11px] text-slate-600 mt-1">
                                            {paymentRemainingMs === 0
                                                ? 'Waktu pembayaran telah habis. Hubungi Admin jika ingin meminta pembukaan kembali tagihan.'
                                                : `Batas akhir: ${new Date(user.registration_payment.deadline_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`}
                                        </p>
                                    </div>
                                )}

                                {paymentStatus === 'PROOF_SUBMITTED' && (
                                    <div className="p-4 border border-amber-200 bg-amber-50 rounded-xl text-xs text-amber-900">
                                        Bukti pembayaran telah diterima dan sedang menunggu pemeriksaan Admin. Jika dikirim sebelum batas waktu, bukti tetap dapat diperiksa meskipun proses verifikasi melewati 24 jam.
                                    </div>
                                )}

                                {paymentStatus === 'REVISION_REQUIRED' && (
                                    <div className="p-4 border border-red-200 bg-red-50 rounded-xl text-xs text-red-900">
                                        Bukti pembayaran perlu diperbaiki. Unggah ulang bukti pembayaran yang benar. Alasan revisi: {user.catatan_pembayaran || 'Silakan hubungi Admin.'}
                                    </div>
                                )}

                                {paymentStatus === 'EXPIRED' && (
                                    <div className="p-4 border border-red-200 bg-red-50 rounded-xl text-xs text-red-900">
                                        Batas pembayaran telah berakhir. Data pendaftaran Anda tetap tersimpan; hubungi Admin untuk meminta pembukaan kembali.
                                    </div>
                                )}

                                {hasPaidRegistration && (
                                    <div className="p-4 border border-emerald-200 bg-emerald-50 rounded-xl text-xs text-emerald-900">
                                        Pembayaran pendaftaran sudah dikonfirmasi Lunas.
                                    </div>
                                )}

                                {/* Rekening Tujuan */}
                                <div className="p-4 bg-amber-50/70 border border-amber-300 rounded-xl">
                                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#06315b] mb-2">
                                        Rekening Resmi Pembayaran KDJ
                                    </h4>
                                    <div className="space-y-1 text-xs sm:text-sm text-slate-700">
                                        <p>Bank Tujuan: <strong className="text-[#06315b]">Bank Syariah Indonesia (BSI)</strong></p>
                                        <p>Nomor Rekening: <strong className="font-mono text-base text-[#06315b] bg-white px-2 py-0.5 rounded border border-amber-200">7169735128</strong></p>
                                        <p>Atas Nama: <strong className="text-[#06315b]">Yayasan Generasi Cerdas Akhlakul Karimah</strong></p>
                                    </div>
                                    <p className="text-[11px] text-slate-500 mt-3">
                                        *Harap cantumkan Nama Lengkap dan Nomor WhatsApp Anda pada berita/catatan transfer.
                                    </p>
                                </div>

                                {/* Box Upload Bukti Bayar */}
                                <div className={`p-4 border rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 transition ${
                                    buktiBayarUrl ? 'border-emerald-300 bg-emerald-50/40' : 'border-dashed border-slate-300 bg-slate-50'
                                }`}>
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <span className="text-sm font-bold text-[#06315b]">Bukti Transfer Pembayaran</span>
                                            <span className="text-[11px] px-2 py-0.5 bg-amber-100 text-[#06315b] rounded font-bold">Wajib</span>
                                        </div>
                                        {buktiBayarUrl ? (
                                            <div className="flex items-center gap-3 mt-1">
                                                <span className="text-xs text-emerald-700 font-semibold">✓ Bukti Transfer Terunggah</span>
                                                <Link href={buktiBayarUrl} target="_blank" rel="noreferrer" className="text-xs text-[#06315b] font-semibold underline">
                                                    Lihat Bukti Transfer
                                                </Link>
                                            </div>
                                        ) : (
                                            <p className="text-xs text-slate-400 mt-0.5">Unggah struk / tangkapan layar bukti transfer (JPG/PNG/PDF, Maks. 5 MB)</p>
                                        )}
                                    </div>

                                    {canUploadPaymentProof && (
                                        <label className={`cursor-pointer px-4 py-2 text-xs font-bold rounded-lg shadow-sm transition shrink-0 ${
                                            uploadingDoc === 'bukti_bayar'
                                                ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                                                : buktiBayarUrl
                                                ? 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                                                : 'bg-[#06315b] hover:bg-[#042444] text-amber-400'
                                        }`}>
                                            {uploadingDoc === 'bukti_bayar' ? 'Mengunggah...' : buktiBayarUrl ? 'Ganti Bukti Bayar' : 'Upload Bukti Bayar'}
                                            <input
                                                type="file"
                                                accept=".pdf,.jpg,.jpeg,.png"
                                                disabled={uploadingDoc === 'bukti_bayar'}
                                                className="hidden"
                                                onChange={(e) => handleFileUpload(e, 'bukti_bayar')}
                                            />
                                        </label>
                                    )}
                                </div>

                                <FinancialDocumentsList
                                    title="Invoice & Kwitansi Pendaftaran"
                                    description="Invoice tagihan pendaftaran dan kuitansi setelah pembayaran diverifikasi Admin."
                                    compact
                                />

                                <div className="flex flex-wrap justify-between items-center gap-3 pt-4 border-t border-slate-100">
                                    <button
                                        type="button"
                                        onClick={() => setWizardStep(4)}
                                        disabled={loading}
                                        className="px-6 py-2.5 text-sm font-extrabold rounded-lg transition shadow-md bg-amber-400 hover:bg-amber-300 text-[#06315b]"
                                    >
                                        Lanjut ke Isi Berkas
                                    </button>
                                </div>
                            </div>
                        )}


                        {/* STEP 4: ISI BERKAS */}
                        {wizardStep === 4 && (
                            <div className="space-y-6">
                                <div className="border-l-4 border-[#06315b] pl-3">
                                    <h2 className="text-base font-bold text-[#06315b]">4. Isi Berkas Pendaftaran</h2>
                                    <p className="text-xs text-slate-500">Lengkapi dokumen akademik wajib dalam format PDF/JPEG/PNG (maksimal 5 MB). Seluruh unggah dan submit dikunci sampai pembayaran pendaftaran berstatus PAID.</p>
                                </div>

                                {!hasPaidRegistration && (
                                    <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
                                        <p className="font-extrabold">Halaman 4 tetap tersedia, tetapi terkunci.</p>
                                        <p className="mt-1">Seluruh tombol unggah dan pengiriman berkas akademik baru dibuka setelah pembayaran pendaftaran berstatus PAID.</p>
                                    </div>
                                )}

                                <div className="space-y-4">
                                    {[
                                        { id: 'pasfoto', title: 'Pasfoto Resmi (4×6, Latar Putih)', req: 'Wajib' },
                                        ...(formData.passport_status === 'SUDAH_ADA'
                                            ? [{ id: 'paspor', title: 'Scan Halaman Identitas Paspor Aktif', req: 'Wajib' }]
                                            : []),
                                        { id: 'ijazah', title: 'Scan Ijazah SMA / MA / Pesantren Sederajat', req: 'Wajib' },
                                        { id: 'transkrip', title: 'Transkrip Nilai / SKHUN', req: 'Wajib' },
                                        { id: 'akta_kelahiran', title: 'Scan Akta Kelahiran', req: 'Wajib' }
                                    ].map((doc) => {
                                        const uploaded = uploadedDocs[doc.id];
                                        const isCurrentUploading = uploadingDoc === doc.id;

                                        return (
                                            <div key={doc.id} className={`p-4 border rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 transition ${
                                                uploaded ? 'border-emerald-300 bg-emerald-50/40' : 'border-dashed border-slate-300 bg-slate-50'
                                            }`}>
                                                <div>
                                                    <div className="flex items-center gap-2">
                                                        <span className="text-sm font-bold text-[#06315b]">{doc.title}</span>
                                                        <span className="text-[11px] px-2 py-0.5 bg-amber-100 text-[#06315b] rounded font-bold">{doc.req}</span>
                                                    </div>
                                                    {uploaded ? (
                                                        <div className="flex items-center gap-3 mt-1">
                                                            <span className="text-xs text-emerald-700 font-semibold">✓ Berkas Terunggah</span>
                                                            <span className={`text-[11px] px-2 py-0.5 rounded font-bold uppercase ${
                                                                uploaded.status_dokumen === 'approved' ? 'bg-emerald-200 text-emerald-900' :
                                                                uploaded.status_dokumen === 'rejected' ? 'bg-red-200 text-red-900' :
                                                                'bg-amber-200 text-amber-900'
                                                            }`}>
                                                                Status: {uploaded.status_dokumen}
                                                            </span>
                                                            <Link href={uploaded.file_path} target="_blank" rel="noreferrer" className="text-xs text-[#06315b] font-semibold underline">
                                                                Lihat File
                                                            </Link>
                                                        </div>
                                                    ) : (
                                                        <p className="text-xs text-slate-400 mt-0.5">
                                                            {hasPaidRegistration ? 'Belum ada file diunggah (PDF/JPG/PNG)' : 'Upload tersedia setelah pembayaran pendaftaran lunas.'}
                                                        </p>
                                                    )}
                                                </div>

                                                {!isAcademicLocked && hasPaidRegistration && (
                                                    <label className={`cursor-pointer px-4 py-2 text-xs font-bold rounded-lg shadow-sm transition shrink-0 ${
                                                        isCurrentUploading
                                                            ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                                                            : uploaded
                                                            ? 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                                                            : 'bg-[#06315b] hover:bg-[#042444] text-amber-400'
                                                    }`}>
                                                        {isCurrentUploading ? 'Mengunggah...' : uploaded ? 'Ganti Berkas' : 'Pilih & Upload'}
                                                        <input
                                                            type="file"
                                                            accept=".pdf,.jpg,.jpeg,.png"
                                                            disabled={isCurrentUploading || isAcademicLocked}
                                                            className="hidden"
                                                            onChange={(e) => handleFileUpload(e, doc.id)}
                                                        />
                                                    </label>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>

                                <FinancialDocumentsList
                                    title="Invoice & Kwitansi Pendaftaran"
                                    description="Invoice tagihan pendaftaran dan kuitansi setelah pembayaran diverifikasi Admin."
                                    compact
                                />



                                {isAcademicLocked && (
                                    <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                                        Formulir akademik sedang dikunci. Submit ulang dan perubahan dokumen akademik dinonaktifkan selama verifikasi.
                                    </p>
                                )}

                                <div className="flex flex-wrap justify-between items-center gap-3 pt-4 border-t border-slate-100">
                                    <button type="button" onClick={() => setWizardStep(3)} className="px-5 py-2.5 border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-semibold rounded-lg transition">
                                        &lt; Kembali ke Pembayaran
                                    </button>
                                    {hasPaidRegistration ? (
                                        <button type="button" onClick={() => handleSaveStep(null)} disabled={loading || isAcademicLocked} className="px-6 py-2.5 bg-[#06315b] hover:bg-[#042444] disabled:bg-slate-200 disabled:text-slate-500 text-amber-400 text-sm font-bold rounded-lg transition shadow">
                                            {loading ? 'Mengirim...' : isAcademicLocked ? 'Menunggu Verifikasi Admin' : 'Kirim Berkas untuk Verifikasi'}
                                        </button>
                                    ) : (
                                        <p role="status" className="text-xs font-semibold text-amber-900">Pembayaran pendaftaran harus berstatus PAID sebelum berkas dapat diunggah atau dikirim.</p>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* STEP 5: PEMILIHAN PAKET & PEMBAYARAN PAKET */}
                        {wizardStep === 5 && (
                            <div className="space-y-6">
                                <div className="border-l-4 border-[#06315b] pl-3">
                                    <h2 className="text-base font-extrabold text-[#06315b]">5. Pemilihan Paket Keberangkatan & Pembayaran Paket</h2>
                                    <p className="mt-1 text-xs text-slate-600">Pemilihan paket dan pembayaran/cicilan berada dalam satu halaman. Halaman ini tetap dapat dibuka untuk melihat syarat yang belum terpenuhi.</p>
                                </div>
                                {!canAccessDeparturePackage ? (
                                    <section role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3 text-xs text-amber-950">
                                        <p className="font-extrabold">Pemilihan paket dan pembayaran paket belum terbuka.</p>
                                        <ul className="list-disc pl-5 space-y-1">
                                            <li className={hasPaidRegistration ? 'text-emerald-800' : 'font-semibold'}>{hasPaidRegistration ? 'Pembayaran pendaftaran: PAID.' : 'Pembayaran pendaftaran harus PAID.'}</li>
                                            <li className={isApproved ? 'text-emerald-800' : 'font-semibold'}>{isApproved ? 'Verifikasi berkas akademik: Approved.' : 'Seluruh berkas wajib harus diverifikasi dan status pendaftaran menjadi Approved.'}</li>
                                            {pendingRequiredDocs.map((docType) => (
                                                <li key={docType}>Berkas {docType.replace('_', ' ')} belum berstatus approved.</li>
                                            ))}
                                            {isUmumConsultationPending && <li>Jurusan Umum memerlukan konsultasi Admin dan penetapan jurusan sebelum paket dapat dipilih.</li>}
                                        </ul>
                                        <p>Setelah semua syarat terpenuhi, pilihan paket, invoice paket, dan pembayaran/cicilan akan tersedia di halaman ini.</p>
                                    </section>
                                ) : (
                                    <DeparturePaymentSection onPaymentSuccess={() => { if (user?.no_wa) fetchUploadedDocs(user.no_wa); }} />
                                )}
                            </div>
                        )}

                        {/* STEP 6: DOKUMEN & STATUS KEBERANGKATAN */}
                        {wizardStep === 6 && (
                            <section className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 sm:p-5 space-y-4">
                                <div>
                                    <h2 className="text-base font-extrabold text-[#06315b]">6. LOA, Suketmah, Visa, Tiket & Status Keberangkatan</h2>
                                    <p className="mt-1 text-xs text-slate-600">Dokumen yang telah dipublikasikan Admin akan tampil di sini. Unduhan hanya dibuka setelah pembayaran paket lunas 100%.</p>
                                </div>
                                {!isApproved ? (
                                    <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                                        Progres lanjutan dan dokumen keberangkatan tersedia setelah seluruh berkas akademik diverifikasi dan status pendaftaran menjadi Approved.
                                    </div>
                                ) : (
                                    <>
                                        <div className="rounded-lg border border-emerald-200 bg-white p-3">
                                            <p className="text-[11px] uppercase font-bold text-slate-500">Tahap utama saat ini</p>
                                            <p className="mt-1 text-sm font-extrabold text-emerald-800">
                                                {({
                                                    TRANSLATION_AND_CAMPUS_REGISTRATION: 'Proses Penerjemahan & Pendaftaran ke Kampus Tujuan',
                                                    WAITING_DEPARTURE: 'Menunggu Keberangkatan',
                                                    DEPARTED: 'Sudah Berangkat'
                                                })[user.student_progress?.progress_status] || 'Proses Penerjemahan & Pendaftaran ke Kampus Tujuan'}
                                            </p>
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            {[
                                                { type: 'LOA', label: 'Letter of Acceptance (LOA)' },
                                                { type: 'SUKETMAH', label: 'Suketmah' },
                                                { type: 'VISA', label: 'Visa' },
                                                { type: 'TICKET', label: 'Tiket Keberangkatan' }
                                            ].map((item) => {
                                                const document = (user.student_progress_documents || []).find((entry) => entry.document_type === item.type);
                                                return (
                                                    <div key={item.type} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3">
                                                        <div className="min-w-0">
                                                            <p className="text-xs font-bold text-slate-800">{item.label}</p>
                                                            <p className="mt-1 text-[11px] text-slate-500">{document ? 'Tersedia - versi ' + document.version_no : 'Belum dipublikasikan'}</p>
                                                        </div>
                                                        {document?.download_url ? (
                                                            <a href={document.download_url} target="_blank" rel="noreferrer" className="shrink-0 rounded-md bg-[#06315b] px-3 py-2 text-[11px] font-bold text-white">Unduh</a>
                                                        ) : document?.download_locked ? (
                                                            <span className="shrink-0 rounded-md bg-amber-100 text-amber-900 border border-amber-300 px-2 py-1 text-[10px] font-bold" title={document.lock_reason}>Terkunci - belum lunas</span>
                                                        ) : (
                                                            <span className="shrink-0 text-[11px] font-semibold text-slate-400">Menunggu publikasi</span>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                        {user.student_progress?.updated_at && (
                                            <p className="text-[10px] text-slate-500">Pembaruan terakhir: {new Date(user.student_progress.updated_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB</p>
                                        )}
                                    </>
                                )}
                                <div className="border-t border-emerald-200 pt-3 text-xs text-slate-600">
                                    Alur status: <strong>TRANSLATION_AND_CAMPUS_REGISTRATION</strong> -&gt; <strong>WAITING_DEPARTURE</strong> -&gt; <strong>DEPARTED</strong>. Status DEPARTED hanya dapat ditetapkan Admin setelah paket lunas 100% dan seluruh dokumen wajib dipublikasikan.
                                </div>
                            </section>
                        )}

                    </div>

                    {/* SIDEBAR KARTU PROFIL */}
                    <div className="lg:col-span-1 flex min-w-0 flex-col gap-4">
                        <div className="bg-white rounded-2xl shadow-md border-t-4 border-[#06315b] p-6 text-center">
                            {uploadedDocs['pasfoto'] ? (
                                <Image src={uploadedDocs['pasfoto'].file_path} alt="Foto Profil" width={96} height={96} unoptimized className="w-24 h-24 rounded-full object-cover mx-auto mb-3 border-4 border-amber-400 shadow" />
                            ) : (
                                <div className="flex justify-center mb-3">
                                    <KDJLogoSquare size="lg" />
                                </div>
                            )}

                            <div className="text-xs font-extrabold text-[#06315b] mb-1">{progress}% Complete</div>
                            <div className="w-full bg-slate-200 h-2 rounded-full overflow-hidden mb-3">
                                <div className="bg-amber-400 h-full transition-all duration-300" style={{ width: `${progress}%` }} />
                            </div>

                            <h3 className="font-extrabold text-[#06315b] text-sm truncate">
                                {formData.nama_lengkap || 'Calon Mahasiswa KDJ'}
                            </h3>
                            <p className="text-xs text-slate-500 mb-5 font-mono">{user.no_wa}</p>

                            <div className="border-t border-slate-100 pt-4 text-left space-y-3 text-xs">
                                <div className="flex justify-between items-center gap-2">
                                    <span className="text-slate-400 shrink-0">ID Type</span>
                                    <span className="font-bold text-slate-700 truncate text-right">Passport</span>
                                </div>
                                <div className="flex justify-between items-center gap-2">
                                    <span className="text-slate-400 shrink-0">No. Paspor</span>
                                    <span className="font-bold text-slate-700 truncate text-right">{formData.no_paspor || '-'}</span>
                                </div>
                                <div className="flex justify-between items-center gap-2">
                                    <span className="text-slate-400 shrink-0">Tgl Lahir</span>
                                    <span className="font-bold text-slate-700 truncate text-right">{formData.tanggal_lahir || '-'}</span>
                                </div>
                                <div className="flex justify-between items-center gap-2">
                                    <span className="text-slate-400 shrink-0">Gender</span>
                                    <span className="font-bold text-slate-700 truncate text-right">{formData.jenis_kelamin}</span>
                                </div>
                                <div className="flex justify-between items-center gap-2">
                                    <span className="text-slate-400 shrink-0">Kampus</span>
                                    <span className="font-bold text-[#06315b] truncate text-right">{formData.pilihan_kampus}</span>
                                </div>
                                <div className="flex justify-between items-center gap-2 pt-1">
                                    <span className="text-slate-400 shrink-0">Status Berkas</span>
                                    <span className={`px-2.5 py-1 rounded font-extrabold uppercase text-[10px] ${
                                        isApproved ? 'bg-emerald-200 text-emerald-900' :
                                        isRejected ? 'bg-red-200 text-red-900' :
                                        'bg-amber-400 text-[#06315b]'
                                    }`}>
                                        {user.status_pendaftaran?.replace('_', ' ') || 'Leads Baru'}
                                    </span>
                                </div>
                                <div className="flex justify-between items-center gap-2 pt-1">
                                    <span className="text-slate-400 shrink-0">Pembayaran</span>
                                    <span className={`px-2 py-0.5 rounded font-bold uppercase text-[10px] ${
                                        user.status_pembayaran === 'Lunas' ? 'bg-emerald-100 text-emerald-800' :
                                        user.status_pembayaran === 'Menunggu Verifikasi' ? 'bg-amber-100 text-amber-800' :
                                        'bg-slate-100 text-slate-600'
                                    }`}>
                                        {user.status_pembayaran || 'Belum Bayar'}
                                    </span>
                                </div>
                            </div>
                        </div>
                        {user?.id && (
                            <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-md">
                                <FinancialDocumentsList title="Invoice & Kwitansi Pembayaran" description="Invoice tagihan dan kwitansi setelah pembayaran diverifikasi Admin KDJ." compact />
                            </section>
                        )}
                    </div>

                </div>
            </div>
        );
    }

    // ================= TAMPILAN LOGIN MAHASISWA =================
    return (
        <div className="min-h-screen flex flex-col bg-[#06315b]">
            <OfficialHeader />

            <main className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6 relative">
                <div className="text-center max-w-2xl mb-8 text-white">
                    <div className="w-16 h-0.5 bg-amber-400 mx-auto mb-4" />
                    <h1 className="text-xl sm:text-2xl font-extrabold uppercase tracking-wide">
                        SELAMAT DATANG DI PORTAL RESMI KULIAHDIJORDAN
                    </h1>
                    <p className="text-xs sm:text-sm text-slate-200 mt-2 leading-relaxed">
                        Nikmati fasilitas pengurusan perkuliahan di Yordania dengan Mudah, Profesional, dan Sesuai Syariat dengan Jaminan 100% diterima di kampus Yordania.
                    </p>
                </div>

                <div className="w-full max-w-md bg-white text-slate-800 rounded-2xl p-6 sm:p-8 shadow-2xl border-t-8 border-amber-400">
                    <div className="flex flex-col items-center text-center mb-6">
                        <KDJLogoSquare size="lg" />
                        <h2 className="text-lg font-extrabold text-[#06315b] mt-3">
                            Login / Pendaftaran Mahasiswa
                        </h2>
                        <p className="text-slate-500 text-xs mt-0.5">
                            {authChannel === 'email'
                                ? 'Masuk menggunakan alamat email aktif Anda'
                                : 'Masuk menggunakan nomor WhatsApp aktif'}
                        </p>
                    </div>

                    <p className="mb-2 text-center text-[11px] font-semibold text-[#06315b]">Email OTP adalah alur masuk utama. WhatsApp OTP tetap tersedia sebagai alternatif.</p>
                    <div className="grid grid-cols-2 gap-2 mb-5 rounded-xl bg-slate-100 p-1">
                        <button
                            type="button"
                            onClick={() => { setAuthChannel('email'); setMessage(''); }}
                            aria-pressed={authChannel === 'email'}
                            className={`rounded-lg px-3 py-2.5 text-sm font-extrabold transition ${
                                authChannel === 'email'
                                    ? 'bg-[#06315b] text-amber-400 shadow'
                                    : 'text-slate-500 hover:text-[#06315b]'
                            }`}
                        >
                            Email
                        </button>
                        <button
                            type="button"
                            onClick={() => { setAuthChannel('whatsapp'); setMessage(''); }}
                            aria-pressed={authChannel === 'whatsapp'}
                            className={`rounded-lg px-3 py-2.5 text-sm font-extrabold transition ${
                                authChannel === 'whatsapp'
                                    ? 'bg-[#06315b] text-amber-400 shadow'
                                    : 'text-slate-500 hover:text-[#06315b]'
                            }`}
                        >
                            WhatsApp
                        </button>
                    </div>

                    {message && (
                        <div className="mb-4 p-3 rounded-lg text-xs font-semibold bg-slate-100 border border-slate-300 text-[#06315b] text-center">
                            {message}
                        </div>
                    )}

                    {authChannel === 'email' ? (
                        <div className="space-y-4">
                            {emailAuthStep === 1 && (
                                <form onSubmit={handleRequestEmailOtp} className="space-y-4">
                                    <div>
                                        <label htmlFor="login-email-address" className="block text-xs font-bold text-[#06315b] mb-1">
                                            Email Aktif
                                        </label>
                                        <input
                                            id="login-email-address"
                                            type="email"
                                            required
                                            maxLength={254}
                                            autoComplete="email"
                                            placeholder="nama@email.com"
                                            value={emailAddress}
                                            onChange={(event) => setEmailAddress(event.target.value)}
                                            className="w-full px-4 py-3 bg-slate-50 text-slate-900 placeholder:text-slate-400 border border-slate-300 rounded-xl text-sm focus:outline-none focus:border-[#06315b]"
                                        />
                                    </div>
                                    <button
                                        type="submit"
                                        disabled={loading}
                                        className="w-full py-3 bg-amber-400 hover:bg-amber-300 text-[#06315b] font-extrabold rounded-xl text-sm transition shadow-md disabled:opacity-60"
                                    >
                                        {loading ? 'Mengirim OTP...' : 'Kirim Kode OTP via Email'}
                                    </button>
                                </form>
                            )}

                            {emailAuthStep === 2 && (
                                <form onSubmit={handleVerifyEmailOtp} className="space-y-4">
                                    <div>
                                        <p className="text-xs text-center text-slate-600 mb-2">
                                            Kode verifikasi dikirim ke <strong>{emailAddress}</strong>
                                        </p>
                                        <label htmlFor="login-email-otp" className="block text-xs font-bold text-[#06315b] mb-1 text-center">
                                            Masukkan 6 Digit Kode OTP
                                        </label>
                                        <input
                                            id="login-email-otp"
                                            type="text"
                                            required
                                            inputMode="numeric"
                                            autoComplete="one-time-code"
                                            pattern="[0-9]{6}"
                                            maxLength={6}
                                            placeholder="123456"
                                            value={emailOtp}
                                            onChange={(event) => setEmailOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
                                            className="w-full text-center tracking-widest text-2xl font-bold px-4 py-3 bg-slate-50 text-slate-900 placeholder:text-slate-300 border border-slate-300 rounded-xl focus:outline-none focus:border-[#06315b]"
                                        />
                                    </div>
                                    <button
                                        type="submit"
                                        disabled={loading}
                                        className="w-full py-3 bg-[#06315b] hover:bg-[#042444] text-amber-400 font-extrabold rounded-xl text-sm transition shadow-md disabled:opacity-60"
                                    >
                                        {loading ? 'Memverifikasi...' : 'Verifikasi Kode OTP'}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleRequestEmailOtp}
                                        disabled={loading || emailRetryAfter > 0}
                                        className="w-full py-2 text-xs text-[#06315b] hover:underline font-bold disabled:text-slate-400 disabled:no-underline"
                                    >
                                        {emailRetryAfter > 0
                                            ? 'Kirim ulang dalam ' + emailRetryAfter + ' detik'
                                            : 'Kirim ulang kode OTP'}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleChangeEmail}
                                        disabled={loading}
                                        className="w-full py-1.5 text-xs text-slate-500 hover:text-[#06315b] font-semibold"
                                    >
                                        &larr; Ganti Email
                                    </button>
                                </form>
                            )}

                            {emailAuthStep === 3 && (
                                <form onSubmit={handleCompleteEmailOnboarding} className="space-y-4">
                                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800 leading-relaxed">
                                        <strong>Email berhasil diverifikasi.</strong>
                                        <p className="mt-1">Email {emailAddress} siap digunakan untuk akun Portal KDJ Anda. Lengkapi nomor WhatsApp aktif untuk melanjutkan ke formulir pendaftaran.</p>
                                    </div>
                                    <div>
                                        <label htmlFor="email-onboarding-whatsapp" className="block text-xs font-bold text-[#06315b] mb-1">
                                            Nomor WhatsApp Aktif
                                        </label>
                                        <input
                                            id="email-onboarding-whatsapp"
                                            type="tel"
                                            inputMode="tel"
                                            autoComplete="tel"
                                            required
                                            maxLength={20}
                                            placeholder="Contoh: 08xxxxxxxxxx"
                                            value={onboardingPhone}
                                            onChange={(event) => setOnboardingPhone(event.target.value)}
                                            className="w-full px-4 py-3 bg-slate-50 text-slate-900 placeholder:text-slate-400 border border-slate-300 rounded-xl text-sm focus:outline-none focus:border-[#06315b]"
                                        />
                                    </div>
                                    <button
                                        type="submit"
                                        disabled={loading || !emailOnboardingToken}
                                        className="w-full py-3 bg-amber-400 hover:bg-amber-300 text-[#06315b] font-extrabold rounded-xl text-sm transition shadow-md disabled:opacity-60"
                                    >
                                        {loading ? 'Menyiapkan akun...' : 'Lanjutkan ke Formulir Pendaftaran'}
                                    </button>
                                    <p className="text-[11px] leading-relaxed text-slate-500 text-center">
                                        Peserta lama yang emailnya belum terhubung dengan akun dapat menghubungi Admin KDJ untuk proses penautan. Login WhatsApp sementara dapat tidak tersedia.
                                    </p>
                                </form>
                            )}
                        </div>
                    ) : (
                        authStep === 1 ? (
                            <form onSubmit={handleRequestOtp} className="space-y-4">
                                <div>
                                    <label htmlFor="login-whatsapp-phone" className="block text-xs font-bold text-[#06315b] mb-1">
                                        Nomor WhatsApp (Format 08xx)
                                    </label>
                                    <input
                                        id="login-whatsapp-phone"
                                        type="text"
                                        required
                                        placeholder="Contoh: 0851xxxxxxxx"
                                        value={phone}
                                        onChange={(e) => setPhone(e.target.value)}
                                        className="w-full px-4 py-3 bg-slate-50 text-slate-900 placeholder:text-slate-400 border border-slate-300 rounded-xl text-sm focus:outline-none focus:border-[#06315b]"
                                    />
                                </div>
                                <button
                                    type="submit"
                                    disabled={loading}
                                    className="w-full py-3 bg-amber-400 hover:bg-amber-300 text-[#06315b] font-extrabold rounded-xl text-sm transition shadow-md"
                                >
                                    {loading ? 'Mengirim OTP...' : 'Kirim Kode OTP via WhatsApp'}
                                </button>
                            </form>
                        ) : (
                            <form onSubmit={handleVerifyOtp} className="space-y-4">
                                <div>
                                    <label htmlFor="login-whatsapp-otp" className="block text-xs font-bold text-[#06315b] mb-1 text-center">
                                        Masukkan 6 Digit Kode OTP
                                    </label>
                                    <input
                                        id="login-whatsapp-otp"
                                        type="text"
                                        required
                                        maxLength={6}
                                        placeholder="123456"
                                        value={otp}
                                        onChange={(e) => setOtp(e.target.value)}
                                        className="w-full text-center tracking-widest text-2xl font-bold px-4 py-3 bg-slate-50 text-slate-900 placeholder:text-slate-300 border border-slate-300 rounded-xl focus:outline-none focus:border-[#06315b]"
                                    />
                                </div>
                                <button
                                    type="submit"
                                    disabled={loading}
                                    className="w-full py-3 bg-[#06315b] hover:bg-[#042444] text-amber-400 font-extrabold rounded-xl text-sm transition shadow-md"
                                >
                                    {loading ? 'Memverifikasi...' : 'Verifikasi & Masuk Portal'}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setAuthStep(1)}
                                    className="w-full py-1.5 text-xs text-slate-500 hover:text-[#06315b] font-semibold"
                                >
                                    &larr; Ganti Nomor WhatsApp
                                </button>
                            </form>
                        )
                    )}
                </div>
            </main>

            <div className="h-4 bg-amber-400 w-full" />
        </div>
    );
}