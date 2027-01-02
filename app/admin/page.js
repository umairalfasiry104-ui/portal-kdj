'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import AdminSystemPanel from './components/AdminSystemPanel';
import AdminMonthlyKnowledgePanel from './components/AdminMonthlyKnowledgePanel';
import AdminReferralCodesPanel from './components/AdminReferralCodesPanel';
import AdminDeparturePackageMasterPanel from './components/AdminDeparturePackageMasterPanel';
import AdminGeneralPackagePricePanel from './components/AdminGeneralPackagePricePanel';
import AdminFollowupsPanel from './components/AdminFollowupsPanel';
import AdminLeadQualificationPanel from './components/AdminLeadQualificationPanel';
import AdminLeadRetentionPanel from './components/AdminLeadRetentionPanel';
import AdminDailyReportPanel from './components/AdminDailyReportPanel';
import AdminDepartureReviewPanel from './components/AdminDepartureReviewPanel';
import AdminFinancialDocumentsPanel from './components/AdminFinancialDocumentsPanel';
import AdminDepartureFollowupPanel from './components/AdminDepartureFollowupPanel';
import AdminDepartureBatchPanel from './components/AdminDepartureBatchPanel';
import RegistrationStatusNotificationsPanel from './components/RegistrationStatusNotificationsPanel';
import AdminPasswordManager from './components/AdminPasswordManager';
import AdminAccountsPanel from './components/AdminAccountsPanel';
import AdminHandoverPanel from './components/AdminHandoverPanel';
import AdminAcademicDocumentPreview from './components/AdminAcademicDocumentPreview';
import { KDJLogoSquare } from './components/AdminBranding';
import { isCompleteCalonMahasiswa } from '@/lib/pendaftar-completeness.mjs';
import { CANONICAL_PENDAFTAR_STATUSES, getRequiredApplicantReviewDocumentTypes } from '@/lib/pendaftar-completeness.js';

import {
    canAccessPendaftarTab,
    canAccessJadwalTab,
    canAccessAdminsTab,
    canAccessLeadQualificationTab,
    canAccessHandoverTab,
    canAccessArchive,
    canViewDeparturePayments,
} from './lib/admin-access';
import {
    formatJakartaDateTime,
    getJakartaDateTimeParts,
    normalizeScheduleMethodForForm
} from './lib/admin-datetime';

function getDefaultTabForAdmin(admin) {
    const role = admin?.role;
    const permissions = Array.isArray(admin?.permissions) ? admin.permissions : [];
    const hasPermission = (permission) => role === 'Super Admin' || permissions.includes(permission);
    if (canAccessPendaftarTab(role) && (hasPermission('pendaftar.verification.read') || hasPermission('pendaftar.finance.read'))) return 'pendaftar';
    if (canAccessJadwalTab(role) && hasPermission('booking.read')) return 'jadwal';
    if (canAccessLeadQualificationTab(role) && hasPermission('lead.qualification.read')) return 'lead-qualification';
    if (canAccessHandoverTab(role) && hasPermission('handover.read')) return 'handover';
    if (['Super Admin', 'Admin Konsultan', 'Admin Viewer'].includes(role) && hasPermission('reports.daily.read')) return 'daily-report';
    return 'pendaftar';
}

const CANONICAL_STAGE_BADGE_TONES = Object.freeze({
    slate: 'bg-slate-100 text-slate-700',
    indigo: 'bg-indigo-100 text-indigo-800',
    emerald: 'bg-emerald-100 text-emerald-800',
    rose: 'bg-rose-100 text-rose-800',
    amber: 'bg-amber-100 text-amber-900'
});

const ADMIN_ICON_PATHS = {
 users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
 userSearch: <><circle cx="10.5" cy="8" r="4" /><path d="M3 21v-2a5.5 5.5 0 0 1 11 0v2M17 17l4 4M19 12.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z" /></>,
 calendar: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /><path d="m9 15 2 2 4-4" /></>,
 target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
 plane: <><path d="m22 2-7 20-4-9-9-4 20-7Z" /><path d="M22 2 11 13" /></>,
 wallet: <><rect x="2" y="5" width="20" height="15" rx="2" /><path d="M2 9h20M16 15h2M5 5V3h14v2" /></>,
 sparkles: <><path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-2-5.8L4 11l6-2.2L12 3Z" /><path d="m19 14 1 2.5 2.5 1-2.5 1L19 21l-1-2.5-2.5-1 2.5-1L19 14Z" /></>,
 tag: <><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z" /><circle cx="7.5" cy="7.5" r="1" /></>,
 send: <><path d="m22 2-7 20-4-9-9-4 20-7Z" /><path d="M22 2 11 13" /></>,
 activity: <path d="M3 12h4l3-8 4 16 3-8h4" />,
 clipboard: <><rect x="5" y="4" width="14" height="18" rx="2" /><path d="M9 4.5h6a1.5 1.5 0 0 0-3-1.5 1.5 1.5 0 0 0-3 1.5ZM9 11h6M9 15h6M9 19h3" /></>,
 archive: <><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v12h14V8M10 12h4" /></>,
 home: <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1V10Z" />,
 menu: <path d="M4 6h16M4 12h16M4 18h16" />,
 close: <path d="m18 6-12 12M6 6l12 12" />,
 logout: <><path d="M10 17l5-5-5-5M15 12H3" /><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6" /></>,
 refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.6 9A7 7 0 0 1 18 6l2 2M4 16l2 2a7 7 0 0 0 12.4-3" /></>,
 external: <><path d="M14 3h7v7M10 14 21 3" /><path d="M19 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h6" /></>
};
function AdminIcon({name,className='h-4 w-4'}) {
 return <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{ADMIN_ICON_PATHS[name] || <circle cx="12" cy="12" r="8" />}</svg>;
}

function getLatestReviewDocuments(documents, passportStatus) {
    const requiredTypes = getRequiredApplicantReviewDocumentTypes(passportStatus);
    const latestByType = new Map();
    const ordered = [...(Array.isArray(documents) ? documents : [])].sort((left, right) => (Date.parse(left.created_at || left.updated_at || '') || 0) - (Date.parse(right.created_at || right.updated_at || '') || 0));
    for (const document of ordered) {
      let type = String(document?.jenis_dokumen || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
      if (type === 'passport' || type === 'pasport') type = 'paspor';
      if (requiredTypes.includes(type)) latestByType.set(type, document);
    }
    return requiredTypes.map((type) => latestByType.get(type) || (type === 'pasfoto'
      ? { id: null, jenis_dokumen: 'pasfoto', status_dokumen: null, file_path: null, preview_url: null, is_missing_upload: true }
      : null)).filter(Boolean);
  }

  function getPortalDocumentProgress(documents, passportStatus) {
    const requiredTypes = getRequiredApplicantReviewDocumentTypes(passportStatus);
    const uploadedTypes = new Set((Array.isArray(documents) ? documents : []).map((document) => {
      const type = String(document?.jenis_dokumen || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
      return type === 'passport' || type === 'pasport' ? 'paspor' : type;
    }));
    return `${requiredTypes.filter((type) => uploadedTypes.has(type)).length} / ${requiredTypes.length}`;
  }

export default function AdminDashboard() {
    const [adminUser, setAdminUser] = useState(null);
    const adminHasPermission = (permission) => adminUser?.role === 'Super Admin' || (Array.isArray(adminUser?.permissions) && adminUser.permissions.includes(permission));
    const [identifier, setIdentifier] = useState('');
    const [password, setPassword] = useState('');
    const [mustChangePassword, setMustChangePassword] = useState(false);
    const [authMsg, setAuthMsg] = useState('');
    const [activeTab, setActiveTab] = useState('pendaftar');
    const [isSidebarOpen, setIsSidebarOpen] = useState(false);
    const [pendaftarList, setPendaftarList] = useState([]);
    const [adminList, setAdminList] = useState([]);
    const [jadwalList, setJadwalList] = useState([]); // State untuk Jadwal
    const [editingScheduleId, setEditingScheduleId] = useState(null);
    const [scheduleDraft, setScheduleDraft] = useState({
        date: '',
        time: '',
        metode: 'Zoom'
    });
    const [savingJadwalId, setSavingJadwalId] = useState(null);

    // State Tambah Jadwal Manual
    const [showAddJadwalModal, setShowAddJadwalModal] = useState(false);
    const [newJadwalForm, setNewJadwalForm] = useState({
        no_wa: '',
        nama_leads: '',
        metode: 'Zoom',
        date: '',
        time: '',
        status: 'Terjadwal'
    });
    const [manualBookingRequest, setManualBookingRequest] = useState(null);

    const [selectedUser, setSelectedUser] = useState(null);
    const [activeApplicantDetailTab, setActiveApplicantDetailTab] = useState('data-diri');
    const [showPaymentRejectModal, setShowPaymentRejectModal] = useState(false);
    const [showPendaftarDetail, setShowPendaftarDetail] = useState(false);
    const [pendaftarSearch, setPendaftarSearch] = useState('');
    const [pendaftarStatusFilter, setPendaftarStatusFilter] = useState('all');
    const [showEmailModal, setShowEmailModal] = useState(false);
    const [emailDraft, setEmailDraft] = useState('');
    const [emailChangeReason, setEmailChangeReason] = useState('');
    const [emailChangeLoading, setEmailChangeLoading] = useState(false);
    const [emailChangeFeedback, setEmailChangeFeedback] = useState(null);
    const [showManualDeleteModal, setShowManualDeleteModal] = useState(false);
    const [manualDeletePreview, setManualDeletePreview] = useState(null);
    const [manualDeletePrecheckLoading, setManualDeletePrecheckLoading] = useState(false);
    const [manualDeleteLoading, setManualDeleteLoading] = useState(false);
    const [manualDeleteReason, setManualDeleteReason] = useState('');
    const [manualDeleteConfirmation, setManualDeleteConfirmation] = useState('');
    const [includeWaSchedules, setIncludeWaSchedules] = useState(false);
    const [manualDeleteFeedback, setManualDeleteFeedback] = useState(null);
    const [showManualArchiveModal, setShowManualArchiveModal] = useState(false);
    const [manualArchiveReason, setManualArchiveReason] = useState('');
    const [manualArchiveLoading, setManualArchiveLoading] = useState(false);
    const [manualArchiveFeedback, setManualArchiveFeedback] = useState(null);
    const [pendaftarActionFeedback, setPendaftarActionFeedback] = useState(null);
    const [showEarlyDeleteModal, setShowEarlyDeleteModal] = useState(false);
    const [earlyDeletePreview, setEarlyDeletePreview] = useState(null);
    const [earlyDeletePrecheckLoading, setEarlyDeletePrecheckLoading] = useState(false);
    const [earlyDeleteLoading, setEarlyDeleteLoading] = useState(false);
    const [earlyDeleteReason, setEarlyDeleteReason] = useState('');
    const [earlyDeleteConfirmation, setEarlyDeleteConfirmation] = useState('');
    const [earlyDeleteFeedback, setEarlyDeleteFeedback] = useState(null);
    const [statusBaru, setStatusBaru] = useState('');
    const [emergencyOverrideReason, setEmergencyOverrideReason] = useState('');
    const [statusPembayaranBaru, setStatusPembayaranBaru] = useState('');
    const [paymentReview, setPaymentReview] = useState(undefined);
    const [paymentReviewReason, setPaymentReviewReason] = useState('');
    const [paymentReviewLoading, setPaymentReviewLoading] = useState(false);
    const [studentProgressInfo, setStudentProgressInfo] = useState(undefined);
    const [studentProgressLoading, setStudentProgressLoading] = useState(false);
    const [studentProgressReason, setStudentProgressReason] = useState('');
    const [uploadingProgressDocument, setUploadingProgressDocument] = useState('');
    const [uploadingAdminPassport, setUploadingAdminPassport] = useState(false);

    // State Verifikasi Cicilan Paket Keberangkatan
    const [departureReviewInfo, setDepartureReviewInfo] = useState(null);
    const [departureReviewLoading, setDepartureReviewLoading] = useState(false);
  const [activeRefundLock, setActiveRefundLock] = useState(true);
    const [financialDocumentInfo, setFinancialDocumentInfo] = useState([]);
    const [financialDocumentLoading, setFinancialDocumentLoading] = useState(false);
    const [departureReviewReason, setDepartureReviewReason] = useState('');
    const [reviewingInstallmentId, setReviewingInstallmentId] = useState(null);
    const [catatanAdmin, setCatatanAdmin] = useState('');
    const [catatanPembayaran, setCatatanPembayaran] = useState('');
    const [docUpdates, setDocUpdates] = useState([]);
    const [academicPreviewDocument, setAcademicPreviewDocument] = useState(null);
    const [loading, setLoading] = useState(false);

    const fetchPendaftar = useCallback(async () => {
        try {
            const res = await fetch('/api/admin/pendaftar');
            if (res.status === 401) {
                localStorage.removeItem('kdj_admin');
                setAdminUser(null);
                return;
            }
            const result = await res.json();
            if (result.success) setPendaftarList(result.data);
        } catch (error) {
            console.error('Gagal mengambil data pendaftar:', error);
        }
    }, []);

    const fetchAdmins = useCallback(async (roleOverride) => {
        const effectiveRole = roleOverride;
        if (!canAccessAdminsTab(effectiveRole)) {
            setAdminList([]);
            return;
        }
        try {
            const res = await fetch('/api/admin/auth');
            if (!res.ok) return;
            const result = await res.json();
            if (result.success) setAdminList(result.admins);
        } catch (error) {
            console.error('Gagal mengambil data admin:', error);
        }
    }, []);

    const fetchJadwal = useCallback(async () => {
        try {
            const res = await fetch('/api/admin/jadwal');
            if (res.status === 401) {
                localStorage.removeItem('kdj_admin');
                setAdminUser(null);
                return;
            }
            if (!res.ok) {
                console.warn('API Jadwal bermasalah atau belum tersedia.');
                return;
            }
            const result = await res.json();
            if (result.success) setJadwalList(result.data);
        } catch (error) {
            console.error('Gagal mengambil data jadwal:', error);
        }
    }, []);

    const loadRoleScopedData = useCallback((admin) => {
        const role = admin?.role;
        const permissions = Array.isArray(admin?.permissions) ? admin.permissions : [];
        const hasPermission = (permission) => role === 'Super Admin' || permissions.includes(permission);
        const canReadApplicants = canAccessPendaftarTab(role)
            && (hasPermission('pendaftar.verification.read') || hasPermission('pendaftar.finance.read'));
        if (canReadApplicants) {
            void fetchPendaftar();
        } else {
            setPendaftarList([]);
        }

        if (canAccessJadwalTab(role) && hasPermission('booking.read')) {
            void fetchJadwal();
        } else {
            setJadwalList([]);
        }

        if (canAccessAdminsTab(role)) {
            void fetchAdmins(role);
        } else {
            setAdminList([]);
        }
    }, [fetchAdmins, fetchJadwal, fetchPendaftar]);

    const handleRetryBookingNotification = async (notification) => {
        if (!notification?.id) return;

        const confirmUnknown = notification.status === 'UNKNOWN';
        if (confirmUnknown) {
            const confirmed = window.confirm(
                'Hasil pengiriman sebelumnya tidak dapat dipastikan. Periksa chat WhatsApp penerima terlebih dahulu.\n\nJika pesan ternyata sudah terkirim, jangan lanjutkan retry karena penerima dapat menerima pesan ganda.\n\nSudah diperiksa dan tetap ingin mengirim ulang?'
            );
            if (!confirmed) return;
        }

        const bookingId = notification.booking_id;
        setSavingJadwalId(bookingId);

        try {
            const res = await fetch('/api/admin/jadwal/notifications/retry', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    notification_id: notification.id,
                    confirm_unknown: confirmUnknown
                })
            });
            const result = await res.json();

            if (!res.ok || !result.success) {
                throw new Error(result.message || 'Gagal memasukkan notifikasi ke antrean retry.');
            }

            alert(result.message);
            await fetchJadwal();
        } catch (error) {
            alert(error.message || 'Terjadi kesalahan saat retry notifikasi.');
            await fetchJadwal();
        } finally {
            setSavingJadwalId(null);
        }
    };

    const handleCreateManualJadwal = async (e) => {
        e.preventDefault();
        if (!newJadwalForm.no_wa || !newJadwalForm.nama_leads || !newJadwalForm.date || !newJadwalForm.time) {
            alert('Semua field wajib diisi (Nomor WA, Nama, Tanggal, dan Jam).');
            return;
        }

        try {
            const jadwalPilihan = `${newJadwalForm.date}T${newJadwalForm.time}:00+07:00`;
            const requestFingerprint = JSON.stringify({
                no_wa: newJadwalForm.no_wa.trim(),
                nama_leads: newJadwalForm.nama_leads.trim(),
                metode: newJadwalForm.metode,
                jadwal_pilihan: jadwalPilihan,
                status: newJadwalForm.status
            });
            const bookingRequest = manualBookingRequest?.fingerprint === requestFingerprint
                ? manualBookingRequest
                : {
                    fingerprint: requestFingerprint,
                    key: `admin-manual:${window.crypto.randomUUID()}`
                };
            setManualBookingRequest(bookingRequest);

            const res = await fetch('/api/admin/jadwal', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-idempotency-key': bookingRequest.key
                },
                body: JSON.stringify({
                    action: 'CREATE',
                    no_wa: newJadwalForm.no_wa,
                    nama_leads: newJadwalForm.nama_leads,
                    metode: newJadwalForm.metode,
                    jadwal_pilihan: jadwalPilihan,
                    status: newJadwalForm.status
                })
            });
            const result = await res.json();

            if (!res.ok || !result.success) {
                throw new Error(result.message || 'Gagal menambahkan jadwal manual.');
            }

            alert(result.message || 'Jadwal konsultasi manual berhasil ditambahkan.');
            setShowAddJadwalModal(false);
            setNewJadwalForm({
                no_wa: '',
                nama_leads: '',
                metode: 'Zoom',
                date: '',
                time: '',
                status: 'Terjadwal'
            });
            setManualBookingRequest(null);
            await fetchJadwal();
        } catch (error) {
            alert(error.message || 'Terjadi kesalahan saat menyimpan jadwal.');
        }
    };

useEffect(() => {
    let cancelled = false;

    const restoreAdminSession = async () => {
        const savedAdmin = localStorage.getItem('kdj_admin');
        if (!savedAdmin) return;

        try {
            // Local storage is only a presence hint; effective permissions must
            // always come from the server's current, database-backed session.
            const response = await fetch('/api/admin/session', { cache: 'no-store' });
            const result = await response.json().catch(() => null);

            if (cancelled) return;
            if (!response.ok || result?.success !== true || !result.admin) {
                localStorage.removeItem('kdj_admin');
                setAdminUser(null);
                return;
            }

            const currentAdmin = {
                ...result.admin,
                permissions: Array.isArray(result.admin.permissions)
                    ? result.admin.permissions : []
            };
            localStorage.setItem('kdj_admin', JSON.stringify(currentAdmin));
            setAdminUser(currentAdmin);
            setActiveTab(getDefaultTabForAdmin(currentAdmin));
            loadRoleScopedData(currentAdmin);
        } catch (error) {
            if (!cancelled) {
                console.error('Gagal memvalidasi sesi Admin:', error?.message || 'SESSION_VALIDATION_FAILED');
                localStorage.removeItem('kdj_admin');
                setAdminUser(null);
            }
        }
    };

    void restoreAdminSession();
    return () => {
        cancelled = true;
    };
}, [loadRoleScopedData]);


    const handleUpdateStatusJadwal = async (id, newStatus) => {
        setSavingJadwalId(id);

        try {
            const res = await fetch('/api/admin/jadwal', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id, status: newStatus })
            });
            const result = await res.json();

            if (!res.ok || !result.success) {
                throw new Error(result.message || 'Gagal memperbarui status jadwal.');
            }

            await fetchJadwal();

            if (result.wa_notified === false) {
                alert(result.message);
            }
        } catch (error) {
            alert(error.message || 'Terjadi kesalahan server.');
            await fetchJadwal();
        } finally {
            setSavingJadwalId(null);
        }
    };

    const beginReschedule = (jadwal) => {
        const parts = getJakartaDateTimeParts(jadwal.jadwal_pilihan);

        setScheduleDraft({
            date: parts.date,
            time: parts.time,
            metode: normalizeScheduleMethodForForm(jadwal.metode)
        });
        setEditingScheduleId(jadwal.id);
    };

    const handleRescheduleJadwal = async (event, id) => {
        event.preventDefault();

        if (!scheduleDraft.date || !scheduleDraft.time) {
            alert('Tanggal dan jam jadwal baru wajib diisi.');
            return;
        }

        setSavingJadwalId(id);

        try {
            const jadwalPilihan =
                `${scheduleDraft.date}T${scheduleDraft.time}:00+07:00`;

            const res = await fetch('/api/admin/jadwal', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id,
                    jadwal_pilihan: jadwalPilihan,
                    metode: scheduleDraft.metode
                })
            });
            const result = await res.json();

            if (!res.ok || !result.success) {
                throw new Error(result.message || 'Gagal mengubah jadwal konsultasi.');
            }

            setEditingScheduleId(null);
            await fetchJadwal();

            if (result.wa_notified === false) {
                alert(result.message);
            } else {
                alert(result.message || 'Jadwal berhasil diperbarui.');
            }
        } catch (error) {
            alert(error.message || 'Terjadi kesalahan server.');
            await fetchJadwal();
        } finally {
            setSavingJadwalId(null);
        }
    };

    const handleLoginAdmin = async (e) => {
    e.preventDefault();
    setLoading(true);
    setAuthMsg('');

    try {
      const res = await fetch('/api/admin/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'login_admin',
          identifier,
          password
        })
      });
      const data = await res.json();

      if (res.ok && data.success) {
        setPassword('');
        if (data.must_change_password === true) {
          localStorage.removeItem('kdj_admin');
          setAdminUser(null);
          setMustChangePassword(true);
          return;
        }
        setAdminUser(data.admin);
        localStorage.setItem('kdj_admin', JSON.stringify(data.admin));
        setActiveTab(getDefaultTabForAdmin(data.admin));
        loadRoleScopedData(data.admin);
      } else {
        setAuthMsg('✕ ' + (data.message || 'Gagal login Admin.'));
      }
    } catch {
      setAuthMsg('✕ Terjadi kesalahan jaringan.');
    } finally {
      setLoading(false);
    }
  };

    const handleSelectUser = async (u) => {
    setSelectedUser(u);
    setActiveRefundLock(true);
    setActiveApplicantDetailTab('data-diri');
    setShowPaymentRejectModal(false);
    setShowPendaftarDetail(true);
    setStatusBaru(u.status_pendaftaran || 'Submitted');
    setEmergencyOverrideReason('');
    setStatusPembayaranBaru(u.status_pembayaran || 'Belum Bayar');
    setCatatanAdmin(u.catatan_admin || '');
    setDocUpdates(u.dokumen_pendaftar || []);
    setAcademicPreviewDocument(null);
    setPaymentReview(undefined);
    setPaymentReviewReason('');
    setStudentProgressInfo(undefined);
    setStudentProgressReason('');
    setDepartureReviewInfo(null);
    setFinancialDocumentInfo([]);
    setFinancialDocumentLoading(false);
    setDepartureReviewReason('');
    setReviewingInstallmentId(null);
    setFinancialDocumentInfo([]);
    if (adminHasPermission('dokumen.financial.read')) {
      setFinancialDocumentLoading(true);
      try {
        const response = await fetch('/api/financial-documents?pendaftar_id=' + encodeURIComponent(u.id), { cache: 'no-store' });
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.success !== true) throw new Error(result?.message || 'Gagal memuat invoice dan kwitansi.');
        setFinancialDocumentInfo(Array.isArray(result.documents) ? result.documents : []);
      } catch (documentError) {
        console.error('Gagal memuat invoice dan kwitansi:', documentError);
        setFinancialDocumentInfo([]);
      } finally {
        setFinancialDocumentLoading(false);
      }
    }


    const isApprovedApplicant = String(u.status_pendaftaran || '').toLowerCase() === 'approved';

    // Ambil data cicilan jika status Approved dan peran Super Admin / Admin Keuangan
    if (isApprovedApplicant && adminHasPermission('departure.payment.read')) {
      setDepartureReviewLoading(true);
      try {
        const depRes = await fetch(`/api/departure-payments?pendaftar_id=${encodeURIComponent(u.id)}`, { cache: 'no-store' });
        const depData = await depRes.json().catch(() => null);
        if (depData?.success) {
          setDepartureReviewInfo(depData);
        }
      } catch (depErr) {
        console.error('Gagal memuat departure review:', depErr);
      } finally {
        setDepartureReviewLoading(false);
      }
    }

    if (adminUser?.role === 'Super Admin') {
      setFinancialDocumentLoading(true);
      try {
        const documentsResponse = await fetch(
          '/api/financial-documents?pendaftar_id=' + encodeURIComponent(u.id),
          { cache: 'no-store' }
        );
        const documentsResult = await documentsResponse.json().catch(() => null);
        if (!documentsResponse.ok || documentsResult?.success !== true) {
          throw new Error(documentsResult?.message || 'Gagal memuat invoice dan kuitansi.');
        }
        setFinancialDocumentInfo(documentsResult.documents || []);
      } catch (documentError) {
        console.error('Gagal memuat invoice dan kuitansi:', documentError);
        setFinancialDocumentInfo([]);
      } finally {
        setFinancialDocumentLoading(false);
      }
    }
    if (isApprovedApplicant && adminHasPermission('departure.documents.read')) {
      setStudentProgressLoading(true);
      try {
        const progressResponse = await fetch(
          `/api/student-progress?pendaftar_id=${encodeURIComponent(u.id)}`,
          { cache: 'no-store' }
        );
        const progressResult = await progressResponse.json().catch(() => null);
        if (!progressResponse.ok || !progressResult?.success) {
          throw new Error(progressResult?.message || 'Gagal memuat progres mahasiswa.');
        }
        setStudentProgressInfo(progressResult);
      } catch (error) {
        console.error('Gagal memuat progres mahasiswa:', error);
        setStudentProgressInfo({ error: error?.message || 'Gagal memuat progres.' });
      } finally {
        setStudentProgressLoading(false);
      }
    }

    if (!adminHasPermission('pendaftar.registration_payment.review')) return;

    setPaymentReviewLoading(true);
    try {
      const response = await fetch(
        `/api/admin/pendaftar/payment-review?pendaftar_id=${encodeURIComponent(u.id)}`,
        { cache: 'no-store' }
      );
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.message || 'Gagal memuat status verifikasi pembayaran.');
      }
      setPaymentReview(result.payment ? result : null);
    } catch (error) {
      console.error('Gagal memuat payment review:', error);
      setPaymentReview('ERROR');
      setPaymentReviewReason('');
    } finally {
      setPaymentReviewLoading(false);
    }
  };

  const reloadStudentProgress = async (pendaftarId) => {
    const response = await fetch(
      `/api/student-progress?pendaftar_id=${encodeURIComponent(pendaftarId)}`,
      { cache: 'no-store' }
    );
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.success) {
      throw new Error(result?.message || 'Gagal memuat ulang progres mahasiswa.');
    }
    setStudentProgressInfo(result);
  };

  const handleUploadStudentProgressDocument = async (documentType, file) => {
    if (!selectedUser || !file) return;
    setUploadingProgressDocument(documentType);
    try {
      const body = new FormData();
      body.append('pendaftar_id', selectedUser.id);
      body.append('document_type', documentType);
      body.append('file', file);

      const response = await fetch('/api/student-progress', {
        method: 'POST',
        body
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.message || 'Gagal mengunggah dokumen progres.');
      }

      await reloadStudentProgress(selectedUser.id);
      alert(documentType + ' berhasil diunggah. Versi sebelumnya tetap tersimpan dalam histori.');
    } catch (error) {
      alert(error?.message || 'Gagal mengunggah dokumen progres.');
    } finally {
      setUploadingProgressDocument('');
    }
  };

  const handleUploadAdminPassport = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!selectedUser || !file) return;

    setUploadingAdminPassport(true);
    try {
      const body = new FormData();
      body.append('jenis_dokumen', 'paspor');
      body.append('file', file);
      const response = await fetch(
        `/api/admin/pendaftar/${encodeURIComponent(selectedUser.id)}/dokumen`,
        { method: 'POST', body }
      );
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true || !result.document) {
        throw new Error(result?.message || 'Gagal mengunggah paspor pendaftar.');
      }
      setDocUpdates((previous) => [...previous, result.document]);
      setSelectedUser((previous) => previous ? {
        ...previous,
        passport_status: result.passport_status || 'SUDAH_ADA'
      } : previous);
      alert('Dokumen paspor berhasil diunggah sebagai versi baru. Status paspor diperbarui menjadi Sudah ada.');
    } catch (error) {
      alert(error?.message || 'Gagal mengunggah paspor.');
    } finally {
      setUploadingAdminPassport(false);
    }
  };

  const handleTransitionStudentProgress = async (nextStatus) => {
    if (!selectedUser || studentProgressReason.trim().length < 3) {
      alert('Alasan perubahan status wajib diisi minimal 3 karakter.');
      return;
    }

    setStudentProgressLoading(true);
    try {
      const response = await fetch('/api/student-progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'transition',
          pendaftar_id: selectedUser.id,
          progress_status: nextStatus,
          reason: studentProgressReason.trim()
        })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.message || 'Perubahan progres gagal.');
      }

      setStudentProgressReason('');
      await reloadStudentProgress(selectedUser.id);
      alert('Status progres mahasiswa berhasil diperbarui.');
    } catch (error) {
      alert(error?.message || 'Gagal mengubah status progres mahasiswa.');
    } finally {
      setStudentProgressLoading(false);
    }
  };

  const handleReviewRegistrationPayment = async (decision) => {
    if (!selectedUser || !paymentReview?.payment?.id || !paymentReview?.proof?.id) return;
    const effectiveReason = decision === 'APPROVE'
      ? 'Pembayaran disetujui Admin'
      : paymentReviewReason.trim();
    if (effectiveReason.length < 3) {
      alert('Alasan penolakan wajib diisi minimal 3 karakter.');
      return;
    }

    setPaymentReviewLoading(true);
    try {
      const response = await fetch('/api/admin/pendaftar/payment-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payment_id: paymentReview.payment.id,
          proof_id: paymentReview.proof.id,
          decision,
          reason: effectiveReason
        })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.message || 'Verifikasi pembayaran gagal.');
      }

      setPaymentReviewReason('');
      setShowPaymentRejectModal(false);
      alert(decision === 'APPROVE'
        ? 'Pembayaran berhasil diverifikasi LUNAS. Upload berkas sekarang dapat dilakukan.'
        : 'Bukti pembayaran ditolak. Calon mahasiswa harus mengunggah bukti yang diperbaiki.');

      const currentUser = selectedUser;
      await fetchPendaftar();
      await handleSelectUser(currentUser);
    } catch (error) {
      alert(error.message || 'Terjadi kesalahan saat verifikasi pembayaran.');
    } finally {
      setPaymentReviewLoading(false);
    }
  };

  const handleReviewDepartureInstallment = async (installmentId, action, reasonOverride) => {
    if (!selectedUser || !installmentId) return;

    const effectiveReason = typeof reasonOverride === 'string'
      ? reasonOverride.trim()
      : departureReviewReason.trim();

    if (action === 'REJECT' && effectiveReason.length < 3) {
      alert('Alasan penolakan cicilan wajib diisi minimal 3 karakter.');
      return;
    }

    setReviewingInstallmentId(installmentId);
    try {
      const res = await fetch('/api/admin/departure-payments/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          installment_id: installmentId,
          action,
          reason: effectiveReason
        })
      });
      const result = await res.json().catch(() => null);
      if (!res.ok || !result?.success) {
        throw new Error(result?.message || 'Gagal memverifikasi cicilan.');
      }

      alert(action === 'APPROVE' ? '✓ Cicilan berhasil diverifikasi! Notifikasi WhatsApp telah dikirim.' : 'Bukti cicilan ditolak.');
      setDepartureReviewReason('');

      // Reload data
      const depRes = await fetch(`/api/departure-payments?pendaftar_id=${encodeURIComponent(selectedUser.id)}`, { cache: 'no-store' });
      const depData = await depRes.json().catch(() => null);
      if (depData?.success) {
        setDepartureReviewInfo(depData);
      }
      if (adminUser?.role === 'Super Admin') {
        const documentsResponse = await fetch('/api/financial-documents?pendaftar_id=' + encodeURIComponent(selectedUser.id), { cache: 'no-store' });
        const documentsResult = await documentsResponse.json().catch(() => null);
        if (documentsResponse.ok && documentsResult?.success === true) setFinancialDocumentInfo(documentsResult.documents || []);
        await reloadStudentProgress(selectedUser.id);
      }
    } catch (err) {
      alert(err.message || 'Terjadi kesalahan.');
    } finally {
      setReviewingInstallmentId(null);
    }
  };

  const handleReopenRegistrationPayment = async () => {
    if (!adminHasPermission('pendaftar.registration_payment.reopen')) return;
    if (!selectedUser || !paymentReview?.payment?.id) return;
    if (paymentReviewReason.trim().length < 3) {
      alert('Alasan pembukaan minimal 3 karakter.');
      return;
    }

    setPaymentReviewLoading(true);
    try {
      const response = await fetch('/api/admin/pendaftar/payment-review/reopen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payment_id: paymentReview.payment.id,
          reason: paymentReviewReason.trim()
        })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.message || 'Pembukaan kembali tagihan gagal.');
      }

      alert('Tagihan berhasil dibuka kembali. Deadline baru berlaku otomatis 24 jam dari sekarang.');
      const currentUser = selectedUser;
      setPaymentReviewReason('');
      await fetchPendaftar();
      await handleSelectUser(currentUser);
    } catch (error) {
      alert(error?.message || 'Gagal membuka kembali tagihan.');
    } finally {
      setPaymentReviewLoading(false);
    }
  };

    const openEmailChangeModal = () => {
        if (adminUser?.role !== 'Super Admin' || !selectedUser?.id) return;
        setEmailDraft(selectedUser.email || '');
        setEmailChangeReason('');
        setEmailChangeFeedback(null);
        setShowEmailModal(true);
    };

    const handleUpdatePendaftarEmail = async (event) => {
        event.preventDefault();
        if (adminUser?.role !== 'Super Admin' || !selectedUser?.id) return;
        if (emailDraft.trim().length < 3 || emailDraft.trim().length > 254) {
            setEmailChangeFeedback({ type: 'error', message: 'Masukkan alamat email yang valid.' });
            return;
        }
        if (emailChangeReason.trim().length < 5 || emailChangeReason.trim().length > 500) {
            setEmailChangeFeedback({ type: 'error', message: 'Alasan perubahan wajib 5–500 karakter.' });
            return;
        }

        setEmailChangeLoading(true);
        setEmailChangeFeedback(null);
        try {
            const response = await fetch(
                `/api/admin/pendaftar/${encodeURIComponent(selectedUser.id)}/email`,
                {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        email: emailDraft,
                        reason: emailChangeReason.trim()
                    })
                }
            );
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                setEmailChangeFeedback({
                    type: 'error',
                    message: result?.message || 'Email pendaftar belum dapat diperbarui.'
                });
                return;
            }

            const updatedEmail = result.email;
            setPendaftarList((current) => current.map((item) => (
                item.id === selectedUser.id ? { ...item, email: updatedEmail } : item
            )));
            setSelectedUser((current) => (
                current?.id === selectedUser.id ? { ...current, email: updatedEmail } : current
            ));
            setEmailChangeFeedback({
                type: 'success',
                message: result.status === 'NOOP'
                    ? 'Email sudah sesuai; tidak ada perubahan.'
                    : 'Email berhasil diperbarui. OTP email sebelumnya dibatalkan.'
            });
            setShowEmailModal(false);
            setEmailDraft('');
            setEmailChangeReason('');
        } catch {
            setEmailChangeFeedback({
                type: 'error',
                message: 'Gangguan jaringan saat memperbarui email.'
            });
        } finally {
            setEmailChangeLoading(false);
        }
    };

    const openManualDeleteModal = async () => {
        if (adminUser?.role !== 'Super Admin' || !selectedUser?.id) return;
        setShowManualDeleteModal(true);
        setManualDeletePreview(null);
        setManualDeleteReason('');
        setManualDeleteConfirmation('');
        setIncludeWaSchedules(false);
        setManualDeleteFeedback(null);
        setManualDeletePrecheckLoading(true);
        try {
            const response = await fetch('/api/admin/pendaftar/' + encodeURIComponent(selectedUser.id) + '/manual-delete', { cache: 'no-store' });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                setManualDeleteFeedback({ type: 'error', message: result?.message || 'Pre-check Hapus Permanen gagal dimuat.' });
                return;
            }
            setManualDeletePreview({
                eligible: result.eligible === true,
                status_pendaftaran: result.status_pendaftaran,
                age_days: Number(result.age_days || 0),
                is_strict_empty: result.is_strict_empty === true,
                blockers: Array.isArray(result.blockers) ? result.blockers : [],
                will_delete_counts: result.will_delete_counts || {},
                storage_file_count: Number(result.storage_file_count || 0)
            });
        } catch {
            setManualDeleteFeedback({ type: 'error', message: 'Gangguan jaringan saat memeriksa data.' });
        } finally {
            setManualDeletePrecheckLoading(false);
        }
    };

    const handleManualDelete = async (event) => {
        event.preventDefault();
        if (adminUser?.role !== 'Super Admin' || !selectedUser?.id || !manualDeletePreview?.eligible) return;
        if (manualDeleteReason.trim().length < 10 || manualDeleteReason.trim().length > 500) {
            setManualDeleteFeedback({ type: 'error', message: 'Alasan penghapusan wajib 10–500 karakter.' });
            return;
        }
        if (manualDeleteConfirmation !== 'HAPUS PERMANEN') {
            setManualDeleteFeedback({ type: 'error', message: 'Ketik persis HAPUS PERMANEN untuk melanjutkan.' });
            return;
        }
        setManualDeleteLoading(true);
        setManualDeleteFeedback(null);
        try {
            const response = await fetch('/api/admin/pendaftar/' + encodeURIComponent(selectedUser.id) + '/manual-delete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: manualDeleteReason.trim(), confirmation: manualDeleteConfirmation, include_wa_schedules: includeWaSchedules })
            });
            const result = await response.json().catch(() => null);
            if (response.status === 409 && result?.code === 'MANUAL_DELETE_BLOCKED') {
                setManualDeletePreview((current) => ({ ...(current || {}), eligible: false, blockers: Array.isArray(result.blockers) ? result.blockers : [] }));
                setManualDeleteFeedback({ type: 'error', message: result.message || 'Penghapusan diblokir. Gunakan Arsipkan.' });
                return;
            }
            if (!response.ok || result?.success !== true) {
                setManualDeleteFeedback({ type: 'error', message: result?.message || 'Hapus Permanen gagal diproses.' });
                return;
            }
            setShowManualDeleteModal(false);
            setManualDeleteReason('');
            setManualDeleteConfirmation('');
            setManualDeletePreview(null);
            setManualDeleteFeedback(null);
            setIncludeWaSchedules(false);
            setShowManualArchiveModal(false);
            setManualArchiveReason('');
            setSelectedUser(null);
            setShowPendaftarDetail(false);
            await fetchPendaftar();
            setPendaftarActionFeedback({
                type: 'success',
                message: result.storage_cleanup_failed_count > 0
                    ? 'Data berhasil dihapus. Ada ' + result.storage_cleanup_failed_count + ' file Storage yang belum berhasil dibersihkan.'
                    : 'Data berhasil dihapus permanen dan audit Super Admin tercatat.'
            });
        } catch {
            setManualDeleteFeedback({ type: 'error', message: 'Gangguan jaringan saat menghapus data.' });
        } finally {
            setManualDeleteLoading(false);
        }
    };

    const openManualArchiveModal = () => {
        if (adminUser?.role !== 'Super Admin' || !selectedUser?.id) return;
        setManualArchiveReason('');
        setManualArchiveFeedback(null);
        setShowManualArchiveModal(true);
    };

    const handleManualArchive = async (event) => {
        event.preventDefault();
        if (adminUser?.role !== 'Super Admin' || !selectedUser?.id) return;
        if (manualArchiveReason.trim().length < 10 || manualArchiveReason.trim().length > 500) {
            setManualArchiveFeedback({ type: 'error', message: 'Alasan arsip wajib 10–500 karakter.' });
            return;
        }
        setManualArchiveLoading(true);
        setManualArchiveFeedback(null);
        try {
            const response = await fetch('/api/admin/pendaftar/' + encodeURIComponent(selectedUser.id) + '/archive', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: manualArchiveReason.trim() })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                setManualArchiveFeedback({ type: 'error', message: result?.message || 'Arsip manual gagal diproses.' });
                return;
            }
            setShowManualArchiveModal(false);
            setManualArchiveReason('');
            setManualArchiveFeedback(null);
            setShowManualDeleteModal(false);
            setManualDeletePreview(null);
            setManualDeleteReason('');
            setManualDeleteConfirmation('');
            setIncludeWaSchedules(false);
            setSelectedUser(null);
            setShowPendaftarDetail(false);
            await fetchPendaftar();
            setPendaftarActionFeedback({ type: 'success', message: 'Akun masuk Arsip Manual. Histori finansial dan dokumen tetap utuh; pemulihan tersedia di /admin/arsip.' });
        } catch {
            setManualArchiveFeedback({ type: 'error', message: 'Gangguan jaringan saat mengarsipkan akun.' });
        } finally {
            setManualArchiveLoading(false);
        }
    };

    const openEarlyDeleteModal = async () => {
        if (adminUser?.role !== 'Super Admin' || selectedUser?.status_pendaftaran !== 'Leads Baru') return;
        setShowEarlyDeleteModal(true);
        setEarlyDeletePreview(null);
        setEarlyDeleteReason('');
        setEarlyDeleteConfirmation('');
        setEarlyDeleteFeedback(null);
        setEarlyDeletePrecheckLoading(true);
        try {
            const response = await fetch(
                `/api/admin/pendaftar/${encodeURIComponent(selectedUser.id)}/delete-empty`,
                { cache: 'no-store' }
            );
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                setEarlyDeleteFeedback({
                    type: 'error',
                    message: result?.message || 'Pre-check penghapusan gagal dimuat.'
                });
                return;
            }
            setEarlyDeletePreview({
                eligible: result.eligible === true,
                status: result.status,
                age_days: Number(result.age_days || 0),
                blockers: Array.isArray(result.blockers) ? result.blockers : [],
                archive_path: result.archive_path || '/admin/arsip'
            });
        } catch {
            setEarlyDeleteFeedback({ type: 'error', message: 'Gangguan jaringan saat memeriksa relasi lead.' });
        } finally {
            setEarlyDeletePrecheckLoading(false);
        }
    };

    const handleEarlyDeleteLead = async (event) => {
        event.preventDefault();
        if (adminUser?.role !== 'Super Admin' || !selectedUser?.id) return;
        if (!earlyDeletePreview?.eligible) return;
        if (earlyDeleteReason.trim().length < 10 || earlyDeleteReason.trim().length > 500) {
            setEarlyDeleteFeedback({ type: 'error', message: 'Alasan penghapusan wajib 10–500 karakter.' });
            return;
        }
        if (earlyDeleteConfirmation !== 'HAPUS DATA') {
            setEarlyDeleteFeedback({ type: 'error', message: 'Ketik persis HAPUS DATA untuk melanjutkan.' });
            return;
        }

        setEarlyDeleteLoading(true);
        setEarlyDeleteFeedback(null);
        try {
            const response = await fetch(
                `/api/admin/pendaftar/${encodeURIComponent(selectedUser.id)}/delete-empty`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        reason: earlyDeleteReason.trim(),
                        confirmation: earlyDeleteConfirmation
                    })
                }
            );
            const result = await response.json().catch(() => null);

            if (response.status === 409 && result?.code === 'LEAD_DELETE_BLOCKED') {
                setEarlyDeletePreview({
                    eligible: false,
                    status: 'BLOCKED',
                    blockers: Array.isArray(result.blockers) ? result.blockers : [],
                    archive_path: result.archive_path || '/admin/arsip'
                });
                setEarlyDeleteFeedback({ type: 'error', message: result.message || 'Lead memiliki relasi dan tidak dapat dihapus.' });
                return;
            }
            if (!response.ok || result?.success !== true) {
                setEarlyDeleteFeedback({ type: 'error', message: result?.message || 'Penghapusan lead gagal diproses.' });
                return;
            }

            const deletedId = selectedUser.id;
            setPendaftarList((current) => current.filter((item) => item.id !== deletedId));
            setSelectedUser(null);
            setShowPendaftarDetail(false);
            setShowEarlyDeleteModal(false);
            setEarlyDeleteReason('');
            setEarlyDeleteConfirmation('');
            setEarlyDeletePreview(null);
            setEarlyDeleteFeedback({
                type: 'success',
                message: 'Lead kosong berhasil dihapus. Audit EARLY_MANUAL_EMPTY tersimpan.'
            });
        } catch {
            setEarlyDeleteFeedback({ type: 'error', message: 'Gangguan jaringan saat menghapus lead.' });
        } finally {
            setEarlyDeleteLoading(false);
        }
    };

    const handleDocStatusChange = (docId, newStatus) => {
        setDocUpdates((prev) =>
            prev.map((d) => (d.id === docId ? { ...d, status_dokumen: newStatus } : d))
        );
    };

    const handleUpdateAndNotify = async (e) => {
    e.preventDefault();
    if (!selectedUser) return;
    setLoading(true);

    const role = adminUser?.role;
    const payload = {
      pendaftar_id: selectedUser.id
    };

    if (adminHasPermission('pendaftar.catatan_admin.write')) {
      payload.catatan_admin = typeof catatanAdmin === 'string' ? catatanAdmin : '';
    }
    if (adminHasPermission('pendaftar.verification.write')) {
      payload.doc_updates = getLatestReviewDocuments(docUpdates, selectedUser.passport_status)
        .filter((document) => ['approved', 'rejected'].includes(String(document.status_dokumen || '').toLowerCase()))
        .map((document) => ({ id: document.id, status_dokumen: String(document.status_dokumen).toLowerCase() }));
      if (role === 'Super Admin' && emergencyOverrideReason.trim().length >= 3) {
        payload.emergency_override = true;
        payload.status_pendaftaran = statusBaru;
        payload.override_reason = emergencyOverrideReason.trim();
      }
    }

    if (role === 'Super Admin' && paymentReview === null) {
      // Legacy records without the new payment ledger keep the old compatibility path.
      payload.status_pembayaran = statusPembayaranBaru;
    }

    try {
      const res = await fetch('/api/admin/pendaftar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => null);

      if (res.ok && data?.success) {
        const updatedLabel = [
          payload.emergency_override ? 'Override status darurat' : null,
          payload.doc_updates?.length ? 'Review berkas' : null,
          payload.status_pembayaran ? 'status pembayaran' : null
        ].filter(Boolean).join(' dan ') || 'Perubahan data pendaftar';

        if (data.review_incomplete) {
          alert(data.message || 'Review tersimpan; status pendaftaran belum berubah karena dokumen wajib belum lengkap diperiksa.');
        } else if (data.notification_enqueued) {
          alert(`${updatedLabel} berhasil disimpan. Notifikasi WhatsApp masuk antrean dan akan dikirim Bot saat WhatsApp siap.`);
        } else {
          alert(data.message || `${updatedLabel} berhasil disimpan. Tidak ada perubahan status yang memerlukan notifikasi WhatsApp.`);
        }
        await fetchPendaftar();
        setSelectedUser(null);
        setShowPendaftarDetail(false);
      } else {
        alert('✕ Gagal update: ' + (data?.message || 'Terjadi kesalahan pada server.'));
      }
    } catch (err) {
      console.error('Error saat update data pendaftar:', err);
      alert('✕ Terjadi kesalahan jaringan atau server tidak merespons.');
    } finally {
      setLoading(false);
    }
  };

    const handleLogoutAdmin = async () => {
    try {
      await fetch('/api/admin/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'logout' })
      });
    } catch {}
    localStorage.removeItem('kdj_admin');
    setAdminUser(null);
    setIsSidebarOpen(false);
    setAdminList([]);
    setPendaftarList([]);
    setJadwalList([]);
    setSelectedUser(null);
    setShowPendaftarDetail(false);
    setPassword('');
    setAuthMsg('');
  };

  const handleAdminPasswordChanged = (updatedAdmin) => {
    setMustChangePassword(false);
    setAdminUser(updatedAdmin);
    localStorage.setItem('kdj_admin', JSON.stringify(updatedAdmin));
    setActiveTab(getDefaultTabForAdmin(updatedAdmin));
    loadRoleScopedData(updatedAdmin);
  };

  const activeTabMeta = {
    pendaftar: { title: 'Data Pendaftar', section: 'Operasional', description: 'Kelola data pendaftaran lengkap dan akun yang sudah memiliki histori transaksi.' },
    'leads-incomplete': { title: 'Leads login & belum lengkap', section: 'Operasional', description: 'Tinjau akun login dan draft biodata yang belum lengkap serta belum memiliki histori transaksi.' },
    'departure-batches': { title: 'Gelombang Keberangkatan', section: 'Keberangkatan', description: 'Kelola perkiraan dan tanggal keberangkatan setiap gelombang.' },
    'departure-packages': { title: 'Master Paket Keberangkatan', section: 'Keberangkatan', description: 'Kelola harga dasar dan eligibility kampus/jurusan paket.' },
    'departure-followups': { title: 'Monitoring Pelunasan', section: 'Keberangkatan', description: 'Pantau progres pembayaran dan tindak lanjut keberangkatan.' },
    jadwal: { title: 'Jadwal Konsultasi', section: 'Operasional', description: 'Kelola jadwal konsultasi dan status konfirmasi.' },
    admins: { title: 'Tim Admin', section: 'Administrasi', description: 'Lihat direktori akun dan peran tim Admin.' },
    system: { title: 'Monitoring Sistem', section: 'Monitoring', description: 'Pantau kondisi layanan dan komponen sistem KDJ.' },
    'monthly-knowledge': { title: 'Promo Bulanan Minje', section: 'Knowledge', description: 'Kelola materi promo berdasarkan masa berlaku tanpa mengubah knowledge permanen.' },
    'referral-codes': { title: 'Kode Promo / Referral', section: 'Knowledge', description: 'Kelola kode GENERAL_PROMO bulanan dan nominal diskon transaksi.' },
    'lead-qualification': { title: 'Kualifikasi Lead', section: 'Operasional', description: 'Tinjau rekomendasi Bot dan keputusan klasifikasi Admin.' },
    'lead-retention': { title: 'Retensi Data Lead', section: 'Administrasi', description: 'Tinjau data kedaluwarsa, legal hold, approval, dan penghapusan sesuai masa retensi.' },
    followups: { title: 'Follow Up', section: 'Monitoring', description: 'Pantau antrean dan status proses follow up.' },
    'daily-report': { title: 'Laporan Harian Bot', section: 'Laporan', description: 'Tinjau ringkasan aktivitas Bot dan laporan harian.' },
    handover: { title: 'Handover & Percakapan', section: 'Operasional', description: 'Kelola pengambilalihan percakapan, status Bot, pengingat, dan histori pesan.' }
  }[activeTab] || { title: 'Dashboard Admin', section: 'Workspace', description: 'Pusat pengelolaan operasional Kuliah di Jordan.' };

      const refreshDeparturePackageData = async () => {
      if (!selectedUser?.id) return;
      const depRes = await fetch(
        '/api/departure-payments?pendaftar_id=' + encodeURIComponent(selectedUser.id),
        { cache: 'no-store' }
      );
      const depData = await depRes.json().catch(() => null);
      if (!depRes.ok || !depData?.success) {
        throw new Error(depData?.message || 'Perubahan berhasil, tetapi data paket gagal dimuat ulang.');
      }
      setDepartureReviewInfo(depData);

      const documentsResponse = await fetch(
        '/api/financial-documents?pendaftar_id=' + encodeURIComponent(selectedUser.id),
        { cache: 'no-store' }
      );
      const documentsResult = await documentsResponse.json().catch(() => null);
      if (!documentsResponse.ok || documentsResult?.success !== true) {
        throw new Error(documentsResult?.message || 'Perubahan berhasil, tetapi daftar invoice gagal dimuat ulang.');
      }
      setFinancialDocumentInfo(Array.isArray(documentsResult.documents) ? documentsResult.documents : []);
    };
const canReadFullBiodata = adminHasPermission('pendaftar.verification.read') || adminHasPermission('pendaftar.biodata.read');
    const canReadApplicants = canAccessPendaftarTab(adminUser?.role)
        && (adminHasPermission('pendaftar.verification.read') || adminHasPermission('pendaftar.finance.read'));
    const canReadJadwal = canAccessJadwalTab(adminUser?.role) && adminHasPermission('booking.read');
    const canReadLeadQualification = canAccessLeadQualificationTab(adminUser?.role) && adminHasPermission('lead.qualification.read');
    const canReadHandover = canAccessHandoverTab(adminUser?.role) && adminHasPermission('handover.read');
    const canReadDailyReport = ['Super Admin', 'Admin Konsultan', 'Admin Viewer'].includes(adminUser?.role) && adminHasPermission('reports.daily.read');
    const canReadDeparturePayments = canViewDeparturePayments(adminUser?.role) && adminHasPermission('departure.payment.read');

    const sidebarNavGroups = [
    {
      title: 'Operasional',
      items: [
        ...(canReadApplicants ? [
          { id: 'pendaftar', label: 'Data Pendaftar', icon: 'users', count: pendaftarList.filter((item) => isCompleteCalonMahasiswa(item, item.has_financial_record)).length },
          { id: 'leads-incomplete', label: 'Leads login & belum lengkap', icon: 'userSearch', count: pendaftarList.filter((item) => !isCompleteCalonMahasiswa(item, item.has_financial_record)).length }
        ] : []),
        ...(canReadJadwal ? [{ id: 'jadwal', label: 'Jadwal Konsultasi', icon: 'calendar', count: jadwalList.length }] : []),
        ...(canReadLeadQualification ? [{ id: 'lead-qualification', label: 'Kualifikasi Lead', icon: 'target' }] : []),
        ...(canReadHandover ? [{ id: 'handover', label: 'Handover & Percakapan', icon: 'clipboard' }] : [])
      ]
    },
    {
      title: 'Keberangkatan',
      items: [
        ...(adminUser?.role === 'Super Admin' ? [{ id: 'departure-batches', label: 'Gelombang Keberangkatan', icon: 'plane' }] : []),
        ...(adminUser?.role === 'Super Admin' ? [{ id: 'departure-packages', label: 'Master Paket', icon: 'tag' }] : []),
        ...(canReadDeparturePayments ? [{ id: 'departure-followups', label: 'Monitoring Pelunasan', icon: 'wallet' }] : [])
      ]
    },
    {
      title: 'Knowledge',
      items: [
        ...(adminUser?.role === 'Super Admin' ? [{ id: 'monthly-knowledge', label: 'Promo Bulanan', icon: 'sparkles' }] : [])
      ]
    },
    {
      title: 'Kode Promo',
      items: [
        ...(adminUser?.role === 'Super Admin' ? [{ id: 'referral-codes', label: 'Kode Promo Referral', icon: 'tag' }] : [])
      ]
    },
    {
      title: 'Monitoring & Tim',
      items: [
        ...(adminUser?.role === 'Super Admin' ? [{ id: 'followups', label: 'Follow Up', icon: 'send' }, { id: 'system', label: 'Monitoring Sistem', icon: 'activity' }] : []),
        ...(adminUser?.role === 'Super Admin' ? [{ id: 'lead-retention', label: 'Retensi Data Lead', icon: 'archive' }] : []),
        ...(canAccessAdminsTab(adminUser?.role) ? [{ id: 'admins', label: 'Tim Admin', icon: 'users', count: adminList.length }] : []),
        ...(canReadDailyReport ? [{ id: 'daily-report', label: 'Laporan Harian Bot', icon: 'clipboard' }] : [])
      ]
    }
  ].filter((group) => group.items.length > 0);

  const dataPendaftarCount = pendaftarList.filter((item) => isCompleteCalonMahasiswa(item, item.has_financial_record)).length;
  const incompleteLeadCount = pendaftarList.length - dataPendaftarCount;
  const filteredPendaftarList = pendaftarList.filter((item) => {
    const q = pendaftarSearch.trim().toLowerCase();
    const searchable = [item.nama_leads, item.nama_lengkap, item.no_wa, item.email, item.pilihan_kampus].filter(Boolean).join(' ').toLowerCase();
    const matchesSearch = !q || searchable.includes(q);
    const matchesStatus = pendaftarStatusFilter === 'all' || item.canonical_status?.code === pendaftarStatusFilter;
    const complete = isCompleteCalonMahasiswa(item, item.has_financial_record);
    const matchesTab = activeTab === 'leads-incomplete' ? !complete : complete;
    return matchesSearch && matchesStatus && matchesTab;
  });
  const pendaftarKpis = [
    { label: 'Total akun aktif', value: pendaftarList.length },
    { label: 'Data Pendaftar', value: dataPendaftarCount },
    { label: 'Leads login & belum lengkap', value: incompleteLeadCount },
    { label: 'Pengecualian \u00b7 Ada Transaksi', value: pendaftarList.filter((item) => !item.biodata_complete && item.has_financial_record).length }
  ];

  const handleNavigateTab = (tab) => {
    setActiveTab(tab);
    setIsSidebarOpen(false);
    if (tab !== activeTab) {
      setSelectedUser(null);
      setShowPendaftarDetail(false);
      setShowManualDeleteModal(false);
      setManualDeletePreview(null);
      setManualDeleteReason('');
      setManualDeleteConfirmation('');
      setIncludeWaSchedules(false);
      setManualDeleteFeedback(null);
      setShowManualArchiveModal(false);
      setManualArchiveReason('');
      setManualArchiveFeedback(null);
      setShowEmailModal(false);
      setEmailChangeFeedback(null);
      setShowEarlyDeleteModal(false);
      setPendaftarActionFeedback(null);
    }
  };

    // ================= LOGIN ADMIN (USERNAME/EMAIL + PASSWORD) =================
  if (mustChangePassword) {
    return (
      <AdminPasswordManager
        required
        onComplete={handleAdminPasswordChanged}
      />
    );
  }

  if (!adminUser) {
    return (
      <div className="min-h-screen flex flex-col bg-[#06315b]">
        <div className="bg-[#042444] text-slate-200 text-xs py-2 px-4 sm:px-6 border-b border-[#0a3f73]">
          <div className="max-w-6xl mx-auto flex flex-wrap justify-between items-center gap-2">
            <span>Telepon: 0813-6624-5544 | Email: admin@kuliahdijordan.com</span>
            <Link href="/" className="text-amber-400 hover:underline font-semibold">&larr; Ke Portal Mahasiswa</Link>
          </div>
        </div>

        <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
          <div className="w-full max-w-md bg-white text-slate-800 rounded-2xl p-6 sm:p-8 shadow-2xl border-t-8 border-amber-400">
            <div className="flex flex-col items-center text-center mb-6">
              <KDJLogoSquare size="lg" />
              <span className="mt-3 px-2.5 py-0.5 bg-[#06315b] text-amber-400 text-[10px] font-extrabold uppercase rounded">
                Internal System
              </span>
              <h1 className="text-xl font-extrabold text-[#06315b] mt-1">Login Admin Portal KDJ</h1>
              <p className="text-slate-500 text-xs mt-0.5">Masuk menggunakan Username atau Email Tim Admin</p>
            </div>

            {authMsg && (
              <div className="mb-4 p-3 rounded-lg text-xs font-semibold bg-slate-100 border border-slate-300 text-[#06315b] text-center">
                {authMsg}
              </div>
            )}

            <form onSubmit={handleLoginAdmin} className="space-y-4">
              <div>
                <label htmlFor="admin-login-identifier" className="block text-xs font-bold text-[#06315b] mb-1">
                  Username atau Email Admin
                </label>
                <input
                  id="admin-login-identifier"
                  type="text"
                  required
                  autoComplete="username"
                  placeholder="Contoh: superadmin / verifikator"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-300 rounded-xl text-sm focus:outline-none focus:border-[#06315b]"
                />
              </div>

              <div>
                <label htmlFor="admin-login-password" className="block text-xs font-bold text-[#06315b] mb-1">
                  Password
                </label>
                <input
                  id="admin-login-password"
                  type="password"
                  required
                  autoComplete="current-password"
                  placeholder="Masukkan password Admin"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-300 rounded-xl text-sm focus:outline-none focus:border-[#06315b]"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 bg-amber-400 hover:bg-amber-300 text-[#06315b] font-extrabold rounded-xl text-sm transition shadow-md"
              >
                {loading ? 'Memverifikasi Akses...' : 'Masuk Dashboard Admin'}
              </button>
            </form>
          </div>
        </main>
        <div className="h-4 bg-amber-400 w-full" />
      </div>
    );
  }

    // ================= DASHBOARD ADMIN =================
    return (
        <div className="min-h-screen bg-slate-50 text-slate-800">
            {isSidebarOpen && (
                <button
                    type="button"
                    aria-label="Tutup navigasi"
                    onClick={() => setIsSidebarOpen(false)}
                    className="fixed inset-0 z-40 bg-slate-950/55 backdrop-blur-[2px] lg:hidden"
                />
            )}

            <aside className={`fixed inset-y-0 left-0 z-50 flex h-dvh max-h-dvh w-[280px] flex-col overflow-hidden border-r border-[#123d65] bg-[#062b50] text-white shadow-2xl transition-transform duration-300 ease-out lg:translate-x-0 lg:shadow-none ${
                isSidebarOpen ? 'translate-x-0' : '-translate-x-full'
            }`}>
                <div className="flex items-center justify-between border-b border-white/10 px-5 py-5">
                    <Link href="/" className="flex min-w-0 items-center gap-3 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                        <KDJLogoSquare size="md" />
                        <span className="min-w-0">
                            <span className="block text-sm font-extrabold tracking-wide text-white">KDJ PORTAL</span>
                            <span className="mt-0.5 block text-[10px] font-semibold uppercase tracking-[0.16em] text-amber-300">Admin Workspace</span>
                        </span>
                    </Link>
                    <button
                        type="button"
                        onClick={() => setIsSidebarOpen(false)}
                        aria-label="Tutup menu"
                        className="ml-2 rounded-lg p-2 text-slate-300 transition hover:bg-white/10 hover:text-white lg:hidden"
                    >
                        <AdminIcon name="close" className="h-5 w-5" />
                    </button>
                </div>

                <div className="px-4 pt-5">
                    <div className="rounded-xl border border-white/10 bg-white/[0.06] px-3 py-3">
                        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Ruang kerja</p>
                        <p className="mt-1 text-xs font-semibold text-slate-100">Operasional Kuliah di Jordan</p>
                    </div>
                </div>

                <nav aria-label="Navigasi dashboard Admin" className="min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-4 pb-10 [scrollbar-gutter:stable]">
                    {sidebarNavGroups.map((group) => (
                        <div key={group.title}>
                            <p className="mb-2 px-3 text-[10px] font-extrabold uppercase tracking-[0.16em] text-slate-400">
                                {group.title}
                            </p>
                            <div className="space-y-1">
                                {group.items.map((item) => {
                                    const isActive = activeTab === item.id;
                                    return (
                                        <button
                                            key={item.id}
                                            type="button"
                                            onClick={() => handleNavigateTab(item.id)}
                                            aria-current={isActive ? 'page' : undefined}
                                            className={`group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] font-semibold transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 ${
                                                isActive
                                                    ? 'bg-amber-400 text-[#062b50] shadow-lg shadow-black/10'
                                                    : 'text-slate-300 hover:bg-white/[0.08] hover:text-white'
                                            }`}
                                        >
                                            <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-base transition ${
                                                isActive ? 'bg-white/45 text-[#062b50]' : 'bg-white/[0.08] text-slate-300 group-hover:bg-white/15 group-hover:text-white'
                                            }`} aria-hidden="true">
                                                <AdminIcon name={item.icon} className="h-4 w-4" />
                                            </span>
                                            <span className="min-w-0 flex-1 leading-snug">{item.label}</span>
                                            {item.count !== undefined && (
                                                <span className={`min-w-6 rounded-full px-2 py-1 text-center text-[10px] font-extrabold tabular-nums ${
                                                    isActive ? 'bg-[#062b50]/10 text-[#062b50]' : 'bg-white/10 text-slate-300'
                                                }`}>
                                                    {item.count}
                                                </span>
                                            )}
                                            {isActive && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[#062b50]" />}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                    {canAccessArchive(adminUser?.role) && (
                        <Link
                            href="/admin/arsip"
                            className="mt-2 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] font-semibold text-slate-300 transition hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
                        >
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.08] text-slate-300"><AdminIcon name="archive" /></span>
                            <span>Arsip</span>
                        </Link>
                    )}
                </nav>

                <div className="shrink-0 border-t border-white/10 p-3">
                    <div className="flex min-w-0 items-center gap-3 rounded-xl bg-white/[0.06] p-2.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-400 text-sm font-extrabold text-[#062b50]">
                            {(adminUser.nama_admin || 'A').trim().charAt(0).toUpperCase()}
                        </div>
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-bold text-white">{adminUser.nama_admin || 'Admin KDJ'}</p>
                            <p className="mt-0.5 truncate text-[10px] text-slate-400">{adminUser.role}</p>
                        </div>
                        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400 ring-4 ring-emerald-400/10" title="Sesi Admin aktif" />
                    </div>
                    <Link href="/" className="mt-3 flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-slate-400 transition hover:bg-white/[0.06] hover:text-white">
                        <AdminIcon name="home" />
                        Kembali ke Portal Mahasiswa
                    </Link>
                </div>
            </aside>

            <main className="min-h-screen lg:pl-[280px]">
                <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 shadow-sm shadow-slate-900/[0.025] backdrop-blur-xl">
                    <div className="flex min-h-[82px] items-center gap-3 px-4 py-3 sm:px-6 xl:px-8">
                        <button
                            type="button"
                            onClick={() => setIsSidebarOpen(true)}
                            aria-label="Buka navigasi"
                            aria-expanded={isSidebarOpen}
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-[#06315b] shadow-sm transition hover:bg-slate-50 lg:hidden"
                        >
                            <AdminIcon name="menu" className="h-5 w-5" />
                        </button>

                        <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.15em] text-slate-400">
                                <span>Admin Workspace</span>
                                <span className="text-slate-300">/</span>
                                <span className="truncate text-amber-600">{activeTabMeta.section}</span>
                            </div>
                            <h1 className="mt-1 truncate text-lg font-extrabold tracking-tight text-[#06315b] sm:text-xl">
                                {activeTabMeta.title}
                            </h1>
                            <p className="mt-0.5 hidden text-xs text-slate-500 sm:block">{activeTabMeta.description}</p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
                            <div className="hidden text-right md:block">
                                <p className="text-xs font-bold text-slate-800">{adminUser.nama_admin}</p>
                                <p className="mt-0.5 text-[10px] font-semibold text-slate-500">{adminUser.role}</p>
                            </div>
                            <AdminPasswordManager onComplete={handleAdminPasswordChanged} />
                            <button
                                type="button"
                                onClick={handleLogoutAdmin}
                                className="inline-flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 transition hover:border-rose-300 hover:bg-rose-100"
                            >
                                <AdminIcon name="logout" />
                                <span className="hidden sm:inline">Keluar</span>
                            </button>
                        </div>
                    </div>
                </header>

            {/* TAB PENDAFTAR */}
            {(activeTab === 'pendaftar' || activeTab === 'leads-incomplete') && canReadApplicants && (
                <div className="mx-auto max-w-[1600px] min-w-0 overflow-x-hidden p-3 sm:p-5 lg:p-6">
                    <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
                        {pendaftarKpis.map((kpi) => (
                            <div key={kpi.label} className="min-w-0 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                                <p className="truncate text-[10px] font-bold uppercase tracking-wider text-slate-500">{kpi.label}</p>
                                <p className="mt-1 text-2xl font-black tabular-nums text-[#06315b]">{kpi.value}</p>
                            </div>
                        ))}
                    </div>
                    {pendaftarActionFeedback?.type === 'success' && (
                        <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
                            <p className="min-w-0">{pendaftarActionFeedback.message}</p>
                            <button type="button" onClick={() => setPendaftarActionFeedback(null)} aria-label="Tutup notifikasi" className="shrink-0 rounded-md px-2 py-0.5 text-base leading-none text-emerald-800 transition hover:bg-emerald-100">&times;</button>
                        </div>
                    )}
                    {earlyDeleteFeedback?.type === 'success' && (
                        <div role="status" className="mb-4 flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
                            <p className="min-w-0">{earlyDeleteFeedback.message}</p>
                            <button type="button" onClick={() => setEarlyDeleteFeedback(null)} aria-label="Tutup notifikasi" className="shrink-0 rounded-md px-2 py-0.5 text-base leading-none text-emerald-800 transition hover:bg-emerald-100">&times;</button>
                        </div>
                    )}
                    <div className="grid min-w-0 grid-cols-1 items-start gap-4 overflow-x-hidden lg:grid-cols-[minmax(300px,360px)_minmax(0,1fr)] xl:gap-5">
                    <section className={(showPendaftarDetail ? 'hidden' : 'flex') + ' min-w-0 h-[calc(100dvh-280px)] min-h-[280px] flex-col overflow-hidden rounded-2xl border border-slate-200 border-t-4 border-t-[#06315b] bg-white shadow-sm lg:flex lg:h-[calc(100dvh-290px)] lg:min-h-[320px]'}>
                        <div className="sticky top-0 z-10 shrink-0 border-b border-slate-200 bg-white p-4">
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <h2 className="font-extrabold text-[#06315b]">{activeTab === 'leads-incomplete' ? 'Leads login & belum lengkap' : 'Daftar Calon Mahasiswa'}</h2>
                                    <p className="mt-0.5 text-[11px] text-slate-500">{filteredPendaftarList.length} akun dalam kategori ini · {pendaftarList.length} akun aktif total</p>
                                </div>
                                <button type="button" onClick={fetchPendaftar} className="inline-flex items-center rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-bold text-[#06315b] transition hover:border-amber-300 hover:bg-amber-50">
                                    <AdminIcon name="refresh" className="mr-1.5 inline h-3.5 w-3.5" />Refresh
                                </button>
                            </div>
                            <div className="space-y-2">
                                <label className="relative block">
                                    <AdminIcon name="users" className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                                    <input type="search" value={pendaftarSearch} onChange={(event) => setPendaftarSearch(event.target.value)} placeholder="Cari nama, WhatsApp, email, kampus..." className="w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 text-xs outline-none transition focus:border-amber-400 focus:bg-white focus:ring-2 focus:ring-amber-100" />
                                </label>
                                <select value={pendaftarStatusFilter} onChange={(event) => setPendaftarStatusFilter(event.target.value)} aria-label="Filter status pendaftaran" title="Filter tahap kanonis 1 sampai 13" disabled={!canReadFullBiodata} className="w-full min-w-0 truncate rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-semibold text-slate-700 outline-none transition focus:border-amber-400 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400">
                                    <option value="all">Semua status</option>
                                    <optgroup label="Pendaftaran & Bayar">
                                        {CANONICAL_PENDAFTAR_STATUSES.filter((status) => status.stage >= 1 && status.stage <= 4).map((status) => (
                                            <option key={status.code} value={status.code}>{status.stage}. {status.label}</option>
                                        ))}
                                    </optgroup>
                                    <optgroup label="Verifikasi Berkas">
                                        {CANONICAL_PENDAFTAR_STATUSES.filter((status) => status.stage >= 5 && status.stage <= 8).map((status) => (
                                            <option key={status.code} value={status.code}>{status.stage}. {status.label}</option>
                                        ))}
                                    </optgroup>
                                    <optgroup label="Paket & Keberangkatan">
                                        {CANONICAL_PENDAFTAR_STATUSES.filter((status) => status.stage >= 9 && status.stage <= 13).map((status) => (
                                            <option key={status.code} value={status.code}>{status.stage}. {status.label}</option>
                                        ))}
                                    </optgroup>
                                </select>
                                {!canReadFullBiodata && (
                                    <p className="text-[10px] text-slate-400">Filter tahap kanonis memerlukan akses baca Data Diri.</p>
                                )}
                            </div>
                        </div>
                        <div className="min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto overscroll-contain pb-6 scroll-pb-6">
                            {filteredPendaftarList.length ? filteredPendaftarList.map((item) => {
                                const canonicalStatus = item.canonical_status || null;
                                const badgeTone = CANONICAL_STAGE_BADGE_TONES[canonicalStatus?.tone] || CANONICAL_STAGE_BADGE_TONES.slate;
                                return (
                                    <button
                                        type="button"
                                        key={item.id}
                                        onClick={() => handleSelectUser(item)}
                                        aria-pressed={selectedUser?.id === item.id}
                                        className={"flex w-full min-w-0 flex-col items-stretch gap-2.5 border-l-4 px-4 py-3.5 text-left transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400 " + (selectedUser?.id === item.id ? "border-l-[#06315b] bg-amber-50/70 shadow-[inset_0_0_0_1px_rgba(245,158,11,0.18)]" : "border-l-transparent")}
                                    >
                                        <span className="block w-full min-w-0 whitespace-normal break-words text-sm font-extrabold leading-snug text-[#06315b] [overflow-wrap:anywhere]">
                                            {item.nama_leads || item.nama_lengkap || 'Nama belum diberikan'}
                                        </span>
                                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                            {canonicalStatus ? (
                                                <span title={canonicalStatus.label} className={"inline-flex max-w-full items-center rounded-full px-2.5 py-1 text-[10px] font-extrabold leading-tight " + badgeTone}>
                                                    {canonicalStatus.stage}/13 {canonicalStatus.shortLabel || canonicalStatus.label}
                                                </span>
                                            ) : (
                                                <span title="Status tahap kanonis tidak tersedia untuk role ini" className="inline-flex max-w-full items-center rounded-full bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-500">Status terbatas</span>
                                            )}
                                            {activeTab === 'pendaftar' && !item.biodata_complete && item.has_financial_record && (
                                                <span className="inline-flex max-w-full rounded-full bg-sky-50 px-2 py-1 text-[10px] font-extrabold text-sky-700">Pengecualian · Ada Transaksi</span>
                                            )}
                                        </div>
                                        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-[11px] text-slate-600">
                                            <span className="min-w-0 max-w-full whitespace-nowrap">WA: <span className="font-mono">{item.no_wa}</span></span>
                                            <span className="flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1">
                                                <span className="shrink-0">Kampus:</span>
                                                <span className="min-w-0 break-words font-bold text-[#06315b] [overflow-wrap:anywhere]">{item.pilihan_kampus || '-'}</span>
                                            </span>
                                        </div>
                                        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-[11px] text-slate-400">
                                            <span className="whitespace-nowrap">Berkas Portal: {adminHasPermission('pendaftar.verification.read') ? getPortalDocumentProgress(item.dokumen_pendaftar, item.passport_status) : 'Akses khusus verifikator'}</span>
                                            <span className="whitespace-nowrap">Bayar: <strong className="text-slate-600">{item.status_pembayaran || 'Belum Bayar'}</strong></span>
                                        </div>
                                    </button>
                                );
                            }) : (
                                <div className="px-5 py-12 text-center">
                                    <AdminIcon name="users" className="mx-auto h-8 w-8 text-slate-300" />
                                    <p className="mt-3 text-sm font-bold text-slate-600">Data tidak ditemukan</p>
                                    <p className="mt-1 text-xs text-slate-400">Ubah kata kunci atau filter status.</p>
                                </div>
                            )}
                        </div>
                    </section>

                    <div className={(showPendaftarDetail ? 'flex' : 'hidden') + ' min-w-0 flex-col overflow-hidden lg:flex'}>
                        <button type="button" onClick={() => setShowPendaftarDetail(false)} className="mb-3 inline-flex w-fit items-center rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-[#06315b] shadow-sm transition hover:border-amber-300 hover:bg-amber-50 lg:hidden">
                            ← Kembali ke Daftar
                        </button>
                        {selectedUser ? (
                        <form onSubmit={handleUpdateAndNotify} className="min-w-0 h-[calc(100dvh-190px)] overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 border-t-4 border-t-amber-400 bg-white p-4 shadow-sm sm:p-6 lg:h-[calc(100dvh-180px)] lg:p-7 space-y-5">
                            <nav role="tablist" aria-label="Navigasi detail pendaftar" className="flex min-w-0 gap-2 overflow-x-auto whitespace-nowrap border-b border-slate-200 pb-2">
                                {[
                                    { id: 'data-diri', label: 'Data Diri' },
                                    { id: 'kampus-jurusan', label: 'Kampus & Jurusan' },
                                    { id: 'pembayaran', label: 'Pembayaran' },
                                    { id: 'berkas', label: 'Berkas' },
                                    { id: 'paket-progres', label: 'Paket & Progres' },
                                    ...(adminHasPermission('departure.payment.read') && (
                                        adminHasPermission('departure.payment.review') || ['Super Admin', 'Admin Keuangan'].includes(adminUser?.role)
                                    ) ? [{ id: 'perubahan-paket-refund', label: 'Perubahan Paket & Refund' }] : [])
                                ].map((tab) => (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        role="tab"
                                        aria-selected={activeApplicantDetailTab === tab.id}
                                        aria-controls={'applicant-detail-panel-' + tab.id}
                                        onClick={() => setActiveApplicantDetailTab(tab.id)}
                                        className={'shrink-0 rounded-full border px-3.5 py-2 text-[11px] font-extrabold transition ' + (tab.id === 'perubahan-paket-refund'
                                            ? (activeApplicantDetailTab === tab.id
                                                ? 'border-amber-400 bg-amber-50 text-amber-950 shadow-sm ring-1 ring-amber-200'
                                                : 'border-amber-200 bg-amber-50/40 text-amber-900 hover:border-amber-400 hover:bg-amber-50')
                                            : activeApplicantDetailTab === tab.id
                                                ? 'border-[#06315b] bg-[#06315b] text-white shadow-sm'
                                                : 'border-slate-200 bg-white text-slate-600 hover:border-amber-300 hover:bg-amber-50')}
                                    >
                                        {tab.label}
                                    </button>
                                ))}
                            </nav>
                            <div id="applicant-detail-panel-data-diri" role="tabpanel" aria-label="Data Diri" className={activeApplicantDetailTab === 'data-diri' ? 'space-y-4' : 'hidden'}>
                            <div className="border-b border-slate-100 pb-3">
                            <h3 className="font-extrabold text-base text-[#06315b]">
                                {selectedUser.nama_leads || selectedUser.nama_lengkap || 'Calon Mahasiswa'}
                            </h3>
                            <p className="text-xs text-slate-500 mt-1">
                                Nama lengkap: {selectedUser.nama_lengkap || 'Belum diisi'}
                            </p>
                            <p className="text-xs text-slate-500">
                                WA: {selectedUser.no_wa} {'\u2022'} Paspor: {selectedUser.no_paspor || '-'}
                            </p>
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-[10px] font-extrabold uppercase tracking-wide text-slate-500">Email akun</span>
                                        {selectedUser.email ? (
                                            <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-[10px] font-bold text-emerald-800">Terhubung</span>
                                        ) : (
                                            <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-bold text-amber-800">Belum terhubung</span>
                                        )}
                                    </div>
                                    <p className="mt-1 break-all text-xs font-semibold text-slate-800">{selectedUser.email || 'Belum ada email yang ditautkan'}</p>
                                </div>
                                {adminUser?.role === 'Super Admin' && (
                                    <div className="flex flex-wrap items-center gap-2">
                                        <button type="button" onClick={openEmailChangeModal} className="shrink-0 rounded-lg bg-[#06315b] px-3 py-2 text-[11px] font-extrabold text-amber-300 shadow-sm transition hover:bg-[#042444]">
                                            {selectedUser.email ? 'Ubah Email' : 'Tautkan Email'}
                                        </button>
                                        <button type="button" onClick={openManualArchiveModal} className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[11px] font-extrabold text-slate-700 transition hover:border-slate-400 hover:bg-slate-100">Arsipkan</button>
                                        <button type="button" onClick={openManualDeleteModal} className="shrink-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-extrabold text-rose-700 transition hover:border-rose-300 hover:bg-rose-100">Hapus Permanen</button>
                                        {selectedUser.status_pendaftaran === 'Leads Baru' && (
                                            <button type="button" onClick={openEarlyDeleteModal} className="shrink-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-extrabold text-rose-700 transition hover:border-rose-300 hover:bg-rose-100">
                                                Hapus Lead Kosong
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                            {emailChangeFeedback && (
                                <div role={emailChangeFeedback.type === 'error' ? 'alert' : 'status'} className={`mt-3 rounded-lg border px-3 py-2 text-xs font-semibold ${
                                    emailChangeFeedback.type === 'error'
                                        ? 'border-rose-200 bg-rose-50 text-rose-700'
                                        : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                }`}>
                                    {emailChangeFeedback.message}
                                </div>
                            )}
                            </div>

                            {/* DATA LENGKAP PENDAFTAR - READ ONLY */}
                            {canReadFullBiodata && (
                                <section className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                                    <div className="border-b border-slate-200 pb-2">
                                        <h4 className="text-xs font-extrabold uppercase text-[#06315b]">Identitas, Kontak & Orang Tua/Wali</h4>
                                        <p className="mt-1 text-[10px] text-slate-500">Data diri, status minor, dan persetujuan orang tua/wali.</p>
                                    </div>
                                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                        {[
                                            { label: 'Nama Lengkap (Sesuai Paspor)', value: selectedUser.nama_lengkap },
                                            { label: 'Jenis Kelamin', value: selectedUser.jenis_kelamin },
                                            { label: 'Tempat Lahir', value: selectedUser.tempat_lahir },
                                            { label: 'Tanggal Lahir', value: selectedUser.tanggal_lahir },
                                            { label: 'Nomor WhatsApp', value: selectedUser.no_wa },
                                            { label: 'Email', value: selectedUser.email },
                                            { label: 'Nama Orang Tua/Wali', value: selectedUser.nama_orang_tua_wali },
                                            { label: 'Nomor WhatsApp Orang Tua/Wali', value: selectedUser.no_wa_orang_tua_wali },
                                            { label: 'Di bawah 18 tahun', value: selectedUser.is_minor ? 'Ya' : 'Tidak' },
                                            { label: 'Persetujuan Orang Tua/Wali', value: selectedUser.is_minor ? (selectedUser.parent_consent_granted ? 'Sudah disetujui' : 'Belum disetujui') : 'Tidak diperlukan' },
                                            { label: 'Waktu Persetujuan Wali', value: selectedUser.parent_consent_at },
                                            { label: 'Status Paspor', value: selectedUser.passport_status },
                                            { label: 'Nomor Paspor', value: selectedUser.no_paspor },
                                            { label: 'Alamat Lengkap Domisili', value: selectedUser.alamat_lengkap, fullWidth: true },
                                            { label: 'Asal Sekolah / Pesantren', value: selectedUser.asal_sekolah },
                                            { label: 'Tahun Kelulusan', value: selectedUser.tahun_lulus }
                                        ].map((field) => (
                                            <div key={field.label} className={'min-w-0 ' + (field.fullWidth ? 'sm:col-span-2' : '')}>
                                                <p className="mb-1 text-[10px] font-bold uppercase text-slate-500">{field.label}</p>
                                                <p className="whitespace-pre-wrap break-words text-xs font-semibold text-slate-800">
                                                    {field.value !== null && field.value !== undefined && String(field.value).trim() !== '' ? String(field.value) : '-'}
                                                </p>
                                            </div>
                                        ))}
                                    </div>
                                </section>
                            )}
                            </div>

                            <div id="applicant-detail-panel-kampus-jurusan" role="tabpanel" aria-label="Kampus & Jurusan" className={activeApplicantDetailTab === 'kampus-jurusan' ? 'space-y-4' : 'hidden'}>
                                {adminHasPermission('pendaftar.verification.read') && (
                                    <section className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                                        <div className="border-b border-slate-200 pb-2">
                                            <h4 className="text-xs font-extrabold uppercase text-[#06315b]">Kampus & Jurusan</h4>
                                            <p className="mt-1 text-[10px] text-slate-500">Asal pendidikan dan pilihan studi calon mahasiswa.</p>
                                        </div>
                                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                            {[
                                                { label: 'Asal Sekolah / Pesantren', value: selectedUser.asal_sekolah },
                                                { label: 'Tahun Kelulusan', value: selectedUser.tahun_lulus },
                                                { label: 'Pilihan Universitas', value: selectedUser.pilihan_kampus },
                                                { label: 'Pilihan Jurusan', value: selectedUser.pilihan_jurusan }
                                            ].map((field) => (
                                                <div key={field.label} className="min-w-0">
                                                    <p className="mb-1 text-[10px] font-bold uppercase text-slate-500">{field.label}</p>
                                                    <p className="break-words text-xs font-semibold text-slate-800">{field.value !== null && field.value !== undefined && String(field.value).trim() !== '' ? String(field.value) : '-'}</p>
                                                </div>
                                            ))}
                                        </div>
                                        {adminHasPermission('pendaftar.registration_payment.review') && (
                                            <div className="rounded-lg border border-slate-200 bg-white p-3">
                                                <p className="text-[10px] font-bold uppercase text-slate-500">Kode Referral</p>
                                                <p className="mt-1 break-all text-xs font-semibold text-slate-800">{paymentReview?.payment?.referral_code_snapshot || '-'}</p>
                                            </div>
                                        )}
                                    </section>
                                )}
                                {canReadJadwal && (
                                    <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                                        <h4 className="text-xs font-extrabold uppercase text-[#06315b]">Jadwal Konsultasi</h4>
                                        {(() => {
                                            const normalizePhone = (value) => String(value || '').replace(/\D/g, '').replace(/^62/, '0');
                                            const schedules = jadwalList.filter((schedule) => normalizePhone(schedule.no_wa) === normalizePhone(selectedUser.no_wa));
                                            return schedules.length ? schedules.map((schedule) => (
                                                <div key={schedule.id} className="rounded-lg bg-slate-50 p-3 text-xs">
                                                    <p className="font-bold text-slate-800">{formatJakartaDateTime(schedule.jadwal_pilihan)}</p>
                                                    <p className="mt-1 text-[10px] text-slate-500">{schedule.metode || 'Metode belum ditentukan'} · {schedule.status || 'Status belum tersedia'}</p>
                                                </div>
                                            )) : <p className="text-[11px] text-slate-500">Belum ada jadwal konsultasi yang tertaut.</p>;
                                        })()}
                                    </section>
                                )}
                            </div>

                            <div id="applicant-detail-panel-berkas" role="tabpanel" aria-label="Berkas" className={activeApplicantDetailTab === 'berkas' ? 'space-y-4' : 'hidden'}>
                            {adminHasPermission('dokumen.academic.review') && selectedUser.passport_status === 'BELUM_ADA' && (
                                <section className="rounded-xl border border-sky-200 bg-sky-50/60 p-4 space-y-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div>
                                            <h4 className="text-xs font-extrabold uppercase text-[#06315b]">Dokumen Paspor</h4>
                                            <p className="mt-1 text-[10px] text-slate-600">
                                                Upload paspor yang belum tersedia melalui Portal atau unggah versi terbaru untuk kebutuhan administrasi H-45.
                                            </p>
                                        </div>
                                        <label className="cursor-pointer rounded-lg bg-[#06315b] px-3 py-2 text-[11px] font-bold text-white hover:bg-[#042444]">
                                            {uploadingAdminPassport ? 'Mengunggah...' : 'Upload Paspor'}
                                            <input
                                                type="file"
                                                accept=".pdf,.jpg,.jpeg,.png"
                                                disabled={uploadingAdminPassport}
                                                className="hidden"
                                                onChange={handleUploadAdminPassport}
                                            />
                                        </label>
                                    </div>
                                    <p className="text-[10px] text-slate-500">
                                        Status pendaftar: <strong>{selectedUser.passport_status || 'BELUM_ADA'}</strong>. Upload Admin membuat versi baru dan tidak menghapus versi sebelumnya.
                                    </p>
                                </section>
                            )}

                            </div>

                            <div id="applicant-detail-panel-pembayaran" role="tabpanel" aria-label="Pembayaran" className={activeApplicantDetailTab === 'pembayaran' ? 'space-y-4' : 'hidden'}>
                            {/* PAYMENT REVIEW: NEW LEDGER + LEGACY COMPATIBILITY */}
                            {adminHasPermission('pendaftar.finance.read') && adminHasPermission('pendaftar.registration_payment.review') && (
                                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
                                    <label className="block text-xs font-extrabold text-[#06315b] uppercase">Verifikasi Pembayaran Pendaftaran</label>
                                    {['Super Admin', 'Admin Keuangan'].includes(adminUser?.role) && (
                                        <AdminGeneralPackagePricePanel key={selectedUser.id} pendaftarId={selectedUser.id} />
                                    )}

                                    {paymentReviewLoading && (
                                        <p className="text-xs text-slate-500">Memuat data pembayaran...</p>
                                    )}

                                    {paymentReview === 'ERROR' && (
                                        <p role="alert" className="text-xs text-red-700">
                                            Data ledger pembayaran belum dapat diperiksa. Status pembayaran generik dinonaktifkan sampai data berhasil dimuat ulang.
                                        </p>
                                    )}

                                    {paymentReview?.payment && (
                                        <>
                                            <div className="grid grid-cols-2 gap-2 text-xs">
                                                <div>
                                                    <p className="text-slate-500">Invoice</p>
                                                    <p className="font-bold text-slate-800 break-all">{paymentReview.payment.invoice_ref}</p>
                                                </div>
                                                <div>
                                                    <p className="text-slate-500">Nominal</p>
                                                    <p className="font-bold text-slate-800">Rp {Number(paymentReview.payment.amount_idr).toLocaleString('id-ID')}</p>
                                                </div>
                                                <div>
                                                    <p className="text-slate-500">Status</p>
                                                    <p className="font-bold text-slate-800">{paymentReview.payment.effective_status || paymentReview.payment.status}</p>
                                                </div>
                                                <div>
                                                    <p className="text-slate-500">Batas pembayaran</p>
                                                    <p className="font-bold text-slate-800">{formatJakartaDateTime(paymentReview.payment.deadline_at)}</p>
                                                </div>
                                            </div>

                                            {paymentReview.proof ? (
                                                <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                                                    <p className="text-xs font-bold text-slate-700">
                                                        Bukti pembayaran #{paymentReview.proof.attempt_no} · {paymentReview.proof.status}
                                                    </p>
                                                    <p className="text-[11px] text-slate-500 break-all">{paymentReview.proof.original_filename}</p>
                                                    {paymentReview.proof.signed_url && (
                                                        <Link href={paymentReview.proof.signed_url} target="_blank" rel="noreferrer" className="text-xs text-amber-700 font-bold underline">
                                                            Buka Bukti Transfer
                                                        </Link>
                                                    )}
                                                    {paymentReview.proof.review_reason && (
                                                        <p className="text-xs text-red-700">Catatan sebelumnya: {paymentReview.proof.review_reason}</p>
                                                    )}
                                                </div>
                                            ) : (
                                                <p className="text-xs text-slate-500">Belum ada bukti pembayaran aktif.</p>
                                            )}

                                            {paymentReview.payment.status === 'PROOF_SUBMITTED' && paymentReview.proof?.status === 'SUBMITTED' && (
                                                <div className="grid grid-cols-2 gap-2">
                                                    <button
                                                        type="button"
                                                        disabled={paymentReviewLoading}
                                                        onClick={() => handleReviewRegistrationPayment('APPROVE')}
                                                        className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
                                                    >
                                                        Setujui & Tandai Lunas
                                                    </button>
                                                    <button
                                                        type="button"
                                                        disabled={paymentReviewLoading}
                                                        onClick={() => { setPaymentReviewReason(''); setShowPaymentRejectModal(true); }}
                                                        className="rounded-lg bg-red-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
                                                    >
                                                        Tolak & Minta Revisi
                                                    </button>
                                                </div>
                                            )}
                                            {adminHasPermission('pendaftar.registration_payment.reopen') && ['PENDING_PAYMENT', 'REVISION_REQUIRED', 'EXPIRED'].includes(paymentReview.payment.effective_status || paymentReview.payment.status) && (
                                                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
                                                    <p className="text-xs font-bold text-amber-900">Buka Kembali / Perpanjang Tagihan</p>
                                                    <p className="text-[10px] text-amber-800">
                                                        Perpanjang otomatis 24 jam dari sekarang. Waktu dihitung oleh server/DB; tanggal bebas dari client tidak diterima. Tagihan hanya dapat dibuka kembali setelah kedaluwarsa.
                                                    </p>
                                                    <label className="block text-[10px] font-semibold text-slate-600">
                                                        Alasan pembukaan (wajib)
                                                        <textarea
                                                            rows={2}
                                                            value={paymentReviewReason}
                                                            onChange={(event) => setPaymentReviewReason(event.target.value)}
                                                            maxLength={1000}
                                                            placeholder="Contoh: Pemohon meminta perpanjangan karena kendala transfer."
                                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-xs"
                                                        />
                                                    </label>
                                                    <button
                                                        type="button"
                                                        disabled={paymentReviewLoading || paymentReviewReason.trim().length < 3}
                                                        onClick={handleReopenRegistrationPayment}
                                                        className="w-full rounded-lg bg-amber-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
                                                    >
                                                        Buka Kembali Tagihan
                                                    </button>
                                                </div>
                                            )}

                                            {paymentReview.payment.status === 'PAID' && (
                                                <p className="rounded-lg bg-emerald-50 border border-emerald-200 p-2 text-xs text-emerald-800">
                                                    Pembayaran sudah diverifikasi LUNAS. Akses upload berkas terbuka.
                                                </p>
                                            )}
                                        </>
                                    )}

                                    {paymentReview === null && (
                                        <>
                                            <p className="text-[11px] text-slate-500">
                                                Record legacy belum menggunakan payment ledger baru. Perubahan status lama tetap tersedia untuk kompatibilitas.
                                            </p>
                                            <div className="flex justify-between items-center text-xs">
                                                <span className="text-slate-600">Tagihan: Rp {Number(selectedUser.nominal_tagihan || 1500000).toLocaleString('id-ID')}</span>
                                                {selectedUser.bukti_bayar_url ? (
                                                    <Link href={selectedUser.bukti_bayar_url} target="_blank" rel="noreferrer" className="text-amber-600 font-bold underline">
                                                        <AdminIcon name="external" className="mr-1 inline h-3.5 w-3.5" />Lihat Bukti Transfer
                                                    </Link>
                                                ) : (
                                                    <span className="text-red-500 font-semibold">Belum ada bukti bayar</span>
                                                )}
                                            </div>
                                            {adminUser?.role === 'Super Admin' && (
                                                <select
                                                    value={statusPembayaranBaru}
                                                    onChange={(event) => setStatusPembayaranBaru(event.target.value)}
                                                    className="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white font-semibold"
                                                >
                                                    <option value="Belum Bayar">Belum Bayar</option>
                                                    <option value="Menunggu Verifikasi">Menunggu Verifikasi</option>
                                                    <option value="Lunas">Lunas (Approved)</option>
                                                    <option value="Ditolak">Ditolak</option>
                                                </select>
                                            )}
                                        </>
                                    )}
                                </div>
                            )}

                            <RegistrationStatusNotificationsPanel
                                key={selectedUser.id}
                                pendaftarId={selectedUser.id}
                                role={adminUser?.role}
                                adminPermissions={adminUser?.permissions || []}
                            />

                            {showPaymentRejectModal && (
                                <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
                                    <div role="dialog" aria-modal="true" aria-labelledby="payment-review-reject-title" className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl">
                                        <h4 id="payment-review-reject-title" className="text-sm font-black text-slate-900">Tolak & Minta Revisi</h4>
                                        <p className="mt-2 text-xs leading-relaxed text-slate-600">Tuliskan alasan singkat agar pendaftar dapat memperbaiki bukti transfer.</p>
                                        <label htmlFor="payment-review-reject-reason" className="mt-4 block text-xs font-bold text-slate-700">Alasan revisi (minimal 3 karakter)</label>
                                        <textarea
                                            id="payment-review-reject-reason"
                                            rows={3}
                                            value={paymentReviewReason}
                                            onChange={(event) => setPaymentReviewReason(event.target.value)}
                                            minLength={3}
                                            maxLength={1000}
                                            required
                                            placeholder="Jelaskan bagian bukti transfer yang perlu diperbaiki..."
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-3 text-xs"
                                        />
                                        <div className="mt-4 flex justify-end gap-2">
                                            <button type="button" onClick={() => { setShowPaymentRejectModal(false); setPaymentReviewReason(''); }} disabled={paymentReviewLoading} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700">Batal</button>
                                            <button type="button" onClick={() => handleReviewRegistrationPayment('REJECT')} disabled={paymentReviewLoading || paymentReviewReason.trim().length < 3} className="rounded-lg bg-red-700 px-3 py-2 text-xs font-extrabold text-white disabled:opacity-50">{paymentReviewLoading ? 'Memproses...' : 'Kirim Penolakan'}</button>
                                        </div>
                                    </div>
                                </div>
                            )}
                            </div>

                            <div id="applicant-detail-panel-paket-progres" role="tabpanel" aria-label="Paket & Progres" className={activeApplicantDetailTab === 'paket-progres' ? 'space-y-4' : 'hidden'}>
                            {/* PROGRES MAHASISWA DAN DOKUMEN PERJALANAN */}
                            {adminHasPermission('departure.documents.read') && String(selectedUser.status_pendaftaran || '').toLowerCase() === 'approved' && (
                                <section className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-4">
                                    <div>
                                        <h4 className="text-xs font-extrabold uppercase text-[#06315b]">Progres Mahasiswa & Dokumen Perjalanan</h4>
                                        <p className="mt-1 text-[10px] text-slate-500">Dokumen Suketmah, LOA, Visa, dan Tiket dapat diunggah secara independen, tidak harus berurutan.</p>
                                    </div>

                                    {studentProgressLoading && (
                                        <p className="text-xs text-slate-500">Memuat progres mahasiswa...</p>
                                    )}

                                    {studentProgressInfo?.error && (
                                        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700">
                                            {studentProgressInfo.error}
                                        </p>
                                    )}

                                    {studentProgressInfo && !studentProgressInfo.error && (
                                        <>
                                            <div className="rounded-lg border border-emerald-200 bg-white p-3">
                                                <p className="text-[10px] font-bold uppercase text-slate-500">Tahap utama</p>
                                                <p className="mt-1 text-sm font-extrabold text-[#06315b]">
                                                    {({
                                                        TRANSLATION_AND_CAMPUS_REGISTRATION: 'Proses Penerjemahan & Pendaftaran ke Kampus Tujuan',
                                                        WAITING_DEPARTURE: 'Menunggu Keberangkatan',
                                                        DEPARTED: 'Berangkat'
                                                    })[studentProgressInfo.progress?.progress_status || 'TRANSLATION_AND_CAMPUS_REGISTRATION']}
                                                </p>
                                            </div>

                                            <div className="space-y-3">
                                                {[
                                                    { type: 'SUKETMAH', label: 'Suketmah' },
                                                    { type: 'LOA', label: 'LOA' },
                                                    { type: 'VISA', label: 'Visa' },
                                                    { type: 'TICKET', label: 'Tiket' }
                                                ].map((document) => {
                                                    const currentDocument = (studentProgressInfo.documents || []).find((item) => item.document_type === document.type);
                                                    return (
                                                        <div key={document.type} className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                                                            <div className="flex items-center justify-between gap-2">
                                                                <div className="min-w-0">
                                                                    <p className="text-xs font-bold text-slate-800">{document.label}</p>
                                                                    <p className="text-[10px] text-slate-500">
                                                                        {currentDocument
                                                                            ? `Tersedia · versi ${currentDocument.version_no} · ${currentDocument.original_filename}`
                                                                            : 'Belum tersedia'}
                                                                    </p>
                                                                </div>
                                                                {currentDocument?.download_url && (
                                                                    <Link
                                                                        href={currentDocument.download_url}
                                                                        target="_blank"
                                                                        rel="noreferrer"
                                                                        className="shrink-0 text-[11px] font-bold text-amber-700 underline"
                                                                    >
                                                                        Lihat
                                                                    </Link>
                                                                )}
                                                            </div>
                                                            <label className="block">
                                                                <span className="mb-1 block text-[10px] font-semibold text-slate-500">
                                                                    {currentDocument ? 'Ganti / unggah versi terbaru (PDF maks. 5 MB)' : 'Unggah PDF (maks. 5 MB)'}
                                                                </span>
                                                                <input
                                                                    type="file"
                                                                    accept="application/pdf,.pdf"
                                                                    disabled={!adminHasPermission('departure.documents.manage') || studentProgressLoading || uploadingProgressDocument === document.type}
                                                                    onChange={(event) => {
                                                                        const selectedFile = event.target.files?.[0];
                                                                        if (selectedFile) void handleUploadStudentProgressDocument(document.type, selectedFile);
                                                                        event.target.value = '';
                                                                    }}
                                                                    className="w-full text-[11px] file:mr-2 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-[11px] file:font-bold"
                                                                />
                                                            </label>
                                                            {uploadingProgressDocument === document.type && (
                                                                <p className="text-[10px] text-amber-700">Mengunggah {document.label}...</p>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>

                                            {adminUser?.role === 'Super Admin' && (
                                            <div className="border-t border-emerald-200 pt-3 space-y-2">
                                                <label className="block text-[10px] font-bold text-slate-600">
                                                    Alasan / catatan perubahan tahap (wajib)
                                                </label>
                                                <textarea
                                                    rows={2}
                                                    value={studentProgressReason}
                                                    onChange={(event) => setStudentProgressReason(event.target.value)}
                                                    maxLength={1000}
                                                    placeholder="Contoh: Proses penerjemahan selesai dan seluruh dokumen perjalanan sudah terbit."
                                                    className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs"
                                                />

                                                {(!studentProgressInfo?.is_package_paid || !studentProgressInfo?.all_required_documents_published) && (
                                                    <p className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-[10px] text-amber-900">Tandai Menunggu Keberangkatan aktif setelah paket lunas 100% dan LOA, Suketmah, Visa, serta Tiket berstatus PUBLISHED.</p>
                                                )}
                                                {(!studentProgressInfo.progress?.progress_status
                                                    || studentProgressInfo.progress?.progress_status === 'TRANSLATION_AND_CAMPUS_REGISTRATION') && (
                                                    <button
                                                        type="button"
                                                        disabled={studentProgressLoading || studentProgressReason.trim().length < 3 || !studentProgressInfo?.is_package_paid || !studentProgressInfo?.all_required_documents_published}
                                                        onClick={() => handleTransitionStudentProgress('WAITING_DEPARTURE')}
                                                        className="w-full rounded-lg bg-[#06315b] px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
                                                    >
                                                        Tandai Menunggu Keberangkatan
                                                    </button>
                                                )}

                                                {studentProgressInfo.progress?.progress_status === 'WAITING_DEPARTURE' && (
                                                    <button
                                                        type="button"
                                                        disabled={studentProgressLoading || studentProgressReason.trim().length < 3}
                                                        onClick={() => handleTransitionStudentProgress('DEPARTED')}
                                                        className="w-full rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
                                                    >
                                                        Konfirmasi Sudah Berangkat
                                                    </button>
                                                )}

                                                {studentProgressInfo.progress?.progress_status === 'DEPARTED' && (
                                                    <p className="rounded-lg bg-emerald-100 p-2 text-xs font-bold text-emerald-800">
                                                        Status akhir: calon mahasiswa sudah berangkat.
                                                    </p>
                                                )}
                                                <p className="text-[10px] text-slate-500">
                                                    Perubahan tahap memerlukan alasan Admin dan tercatat di riwayat. Persyaratan dokumen untuk tahap keberangkatan masih menunggu keputusan kebijakan Owner.
                                                </p>
                                            </div>
                                            )}
                                        </>
                                    )}
                                </section>
                            )}

                            {/* VERIFIKASI CICILAN PAKET KEBERANGKATAN — hanya role keuangan */}
                            {adminHasPermission('departure.payment.read') && (
                                <AdminDepartureReviewPanel
                                key={selectedUser.id}
                                statusPendaftaran={selectedUser.status_pendaftaran}
                                adminRole={adminUser?.role}
                                adminPermissions={adminUser?.permissions || []}
                                pendaftarId={selectedUser.id}
                                info={departureReviewInfo}
                                loading={departureReviewLoading}
                                reviewingInstallmentId={reviewingInstallmentId}
                                onReview={handleReviewDepartureInstallment}
                                activeRefundLock={activeRefundLock}
                                viewMode="progress"
                                onPackageChanged={refreshDeparturePackageData}
                            />
                            )}

                            </div>

                            <div id="applicant-detail-panel-perubahan-paket-refund" role="tabpanel" aria-label="Perubahan Paket & Refund" className={activeApplicantDetailTab === 'perubahan-paket-refund' ? 'min-w-0 space-y-5' : 'hidden'}>
                                <section className="min-w-0 rounded-xl border border-amber-200 bg-amber-50/30 p-3 sm:p-4 space-y-3">
                                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <h3 className="text-sm font-extrabold text-[#06315b]">Perubahan Paket &amp; Refund</h3>
                                            <p className="mt-1 text-[11px] text-slate-600">Tindakan khusus perubahan order dan pengecualian keuangan; seluruh keputusan tercatat di log audit.</p>
                                        </div>
                                        <nav aria-label="Lompat ke tindakan" className="flex min-w-0 flex-wrap gap-2">
                                            {adminHasPermission('departure.payment.review') && (
                                                <button type="button" onClick={() => document.getElementById('admin-manual-package-change')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-[10px] font-bold text-amber-950 hover:bg-amber-100">Ubah Paket Manual</button>
                                            )}
                                            <button type="button" onClick={() => document.getElementById('admin-refund-exception')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-[10px] font-bold text-amber-950 hover:bg-amber-100">Refund Pengecualian</button>
                                        </nav>
                                    </div>
                                </section>
                                {adminHasPermission('departure.payment.read') && (
                                    <div className="min-w-0">
                                        <AdminDepartureReviewPanel
                                            key={selectedUser.id + '-package-refund'}
                                            statusPendaftaran={selectedUser.status_pendaftaran}
                                            adminRole={adminUser?.role}
                                            adminPermissions={adminUser?.permissions || []}
                                            pendaftarId={selectedUser.id}
                                            info={departureReviewInfo}
                                            loading={departureReviewLoading}
                                            reviewingInstallmentId={reviewingInstallmentId}
                                            onReview={handleReviewDepartureInstallment}
                                            viewMode="actions"
                                            activeRefundLock={activeRefundLock}
                                            onActiveRefundChange={setActiveRefundLock}
                                            onPackageChanged={refreshDeparturePackageData}
                                        />
                                    </div>
                                )}
                            </div>

                            <div className={activeApplicantDetailTab === 'pembayaran' ? 'space-y-4' : 'hidden'}>
                            {adminHasPermission('dokumen.financial.read') && (
                                <AdminFinancialDocumentsPanel
                                    key={selectedUser.id}
                                    pendaftarId={selectedUser.id}
                                    adminRole={adminUser?.role}
                                    adminPermissions={adminUser?.permissions || []}
                                    documents={financialDocumentInfo}
                                    loading={financialDocumentLoading}
                                />
                            )}
                            </div>

                            <div className={activeApplicantDetailTab === 'berkas' ? 'space-y-4' : 'hidden'}>
                            {/* PEMERIKSAAN DOKUMEN PERSYARATAN */}
                            {adminHasPermission('dokumen.academic.read') && (
                            <div className="space-y-2.5">
                                <label className="block text-xs font-extrabold text-[#06315b] uppercase">Dokumen Akademik</label>
                                {getLatestReviewDocuments(docUpdates, selectedUser?.passport_status).length === 0 ? (
                                <p className="text-xs text-slate-400 italic">Belum ada dokumen wajib yang diunggah.</p>
                                ) : (
                                getLatestReviewDocuments(docUpdates, selectedUser?.passport_status).map((doc) => (
                                    <div key={doc.id || doc.jenis_dokumen} className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between">
                                    <div>
                                        <div className="text-xs font-bold uppercase text-[#06315b]">{({ pasfoto: 'PAS FOTO', paspor: 'PASPOR', ijazah: 'IJAZAH', transkrip: 'TRANSKRIP', akta_kelahiran: 'AKTA KELAHIRAN' })[doc.jenis_dokumen] || doc.jenis_dokumen}</div>
                                        {adminUser?.role === 'Admin Viewer' ? (
                                        doc.preview_url ? (
                                        <button
                                            type="button"
                                            onClick={() => setAcademicPreviewDocument(doc)}
                                            className="text-xs text-amber-600 font-semibold underline"
                                        >
                                            Preview Dokumen
                                        </button>
                                        ) : (
                                            <span className="text-xs text-slate-400">Belum diunggah</span>
                                        )
                                        ) : (
                                        doc.file_path ? (
                                        <Link href={doc.file_path} target="_blank" rel="noreferrer" className="text-xs text-amber-600 font-semibold underline">
                                            Buka Berkas
                                        </Link>
                                        ) : (
                                            <span className="text-xs text-slate-400">{doc.is_missing_upload ? 'Belum diunggah' : 'Berkas tidak tersedia'}</span>
                                        )
                                        )}
                                    </div>
                                    {adminHasPermission('pendaftar.verification.write') && (
                                    <select
                                        disabled={!doc.id}
                                        value={['approved', 'rejected'].includes(String(doc.status_dokumen || '').toLowerCase()) ? String(doc.status_dokumen).toLowerCase() : '__unreviewed'}
                                        onChange={(e) => handleDocStatusChange(doc.id, e.target.value)}
                                        className="text-xs border border-slate-300 rounded-lg px-2 py-1 bg-white font-semibold disabled:bg-slate-100 disabled:text-slate-400"
                                    >
                                        <option value="__unreviewed" disabled>Belum diperiksa</option>
                                        <option value="approved">Approved</option>
                                        <option value="rejected">Rejected</option>
                                    </select>
                                    )}
                                    </div>
                                ))
                                )}
                            </div>
                            )}
                            <AdminAcademicDocumentPreview
                                key={academicPreviewDocument?.id || 'closed'}
                                document={academicPreviewDocument}
                                onClose={() => setAcademicPreviewDocument(null)}
                            />

                            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                                <label className="block text-xs font-extrabold text-[#06315b] uppercase mb-1">Status Pendaftaran Otomatis</label>
                                <p className="text-sm font-bold text-slate-800">{selectedUser.canonical_status?.label || selectedUser.status_pendaftaran || 'Belum tersedia'}</p>
                                <p className="mt-1 text-[10px] text-slate-500">Status berubah otomatis setelah keputusan review berkas disimpan.</p>
                            </div>
                            {adminUser?.role === 'Super Admin' && (
                                <details className="rounded-xl border border-amber-300 bg-amber-50 p-3">
                                    <summary className="cursor-pointer text-xs font-extrabold text-amber-950">Override Status Darurat (Super Admin)</summary>
                                    <div className="mt-3 space-y-2">
                                        <label className="block text-[11px] font-bold text-slate-700">Status override</label>
                                        <select value={statusBaru} onChange={(event) => setStatusBaru(event.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold">
                                            <option value="Draft">Draft</option>
                                            <option value="draft_berkas">Draft Berkas</option>
                                            <option value="Submitted">Submitted</option>
                                            <option value="Revisi Diajukan">Revisi Diajukan</option>
                                            <option value="Approved">Approved</option>
                                            <option value="Rejected">Rejected</option>
                                        </select>
                                        <label className="block text-[11px] font-bold text-slate-700">Alasan wajib (minimal 3 karakter)</label>
                                        <textarea rows={2} maxLength={1000} minLength={3} value={emergencyOverrideReason} onChange={(event) => setEmergencyOverrideReason(event.target.value)} placeholder="Jelaskan alasan override darurat..." className="w-full rounded-lg border border-slate-300 bg-white p-2 text-xs" />
                                        <p className="text-[10px] text-amber-900">Override dicatat melalui jalur audit status/notifikasi yang sudah ada.</p>
                                    </div>
                                </details>
                            )}

                            {/* CATATAN BERKAS (VERIFIKATOR & SUPER ADMIN) */}
                            {adminHasPermission('pendaftar.catatan_admin.write') && (
                                <div>
                                <label className="block text-xs font-extrabold text-[#06315b] uppercase mb-1.5">
                                    Catatan Berkas ke WA Pendaftar (Alasan Revisi / Catatan Khusus)
                                </label>
                                <textarea
                                    rows={3}
                                    value={catatanAdmin}
                                    onChange={(e) => setCatatanAdmin(e.target.value)}
                                    placeholder="Tulis pesan perbaikan berkas untuk dikirim ke WA calon mahasiswa..."
                                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white font-normal"
                                />
                                </div>
                            )}

                            {(adminHasPermission('pendaftar.verification.write') || adminHasPermission('pendaftar.catatan_admin.write')) && (
                                <button type="submit" disabled={loading} className="w-full py-3 bg-[#06315b] hover:bg-[#042444] text-amber-400 font-extrabold text-sm rounded-xl transition shadow">
                                {loading ? 'Menyimpan...' : 'Simpan'}
                                </button>
                            )}
                            {adminUser?.role === 'Admin Viewer' && (
                                <div className="p-3 bg-slate-100 rounded-xl text-center text-xs font-semibold text-slate-500">
                                    Mode Read-Only: Akun Admin Viewer tidak memiliki izin mengubah data atau status.
                                </div>
                            )}
                            </div>
                        </form>
                        ) : (
                        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-8 text-center text-slate-400 text-sm">
                            Pilih salah satu pendaftar di sebelah kiri untuk melihat detail atau melakukan verifikasi.
                        </div>
                        )}
                    </div>
                    </div>
                </div>
            )}

            {/* TAB JADWAL KONSULTASI */}
            {activeTab === 'jadwal' && canReadJadwal && (
                <div className="max-w-7xl mx-auto p-4 sm:p-6 space-y-6">
                    <div className="bg-white rounded-2xl shadow-sm border-t-4 border-amber-400 p-4 sm:p-6">
                        <div className="flex flex-wrap justify-between items-start gap-3 mb-6">
                            <div>
                                <h2 className="font-extrabold text-[#06315b] text-lg">Daftar Jadwal Konsultasi Leads</h2>
                                <p className="text-xs text-slate-500">Kelola reservasi dan penjadwalan konsultasi calon mahasiswa.</p>
                            </div>
                            <div className="flex flex-wrap items-center gap-3">
                                {adminHasPermission('booking.create') && (
                                    <button
                                        onClick={() => setShowAddJadwalModal(true)}
                                        className="px-4 py-2 bg-[#06315b] hover:bg-[#042444] text-amber-400 font-bold text-xs rounded-lg shadow transition"
                                    >
                                        + Tambah Jadwal Manual
                                    </button>
                                )}
                                <button onClick={fetchJadwal} className="text-xs font-bold text-blue-600 hover:underline">
                                    <AdminIcon name="refresh" className="mr-1 inline h-3.5 w-3.5" />Refresh Jadwal
                                </button>
                            </div>
                        </div>

                        {jadwalList.length === 0 ? (
                            <p className="text-center text-slate-400 py-10 text-sm">Belum ada jadwal konsultasi yang terdaftar.</p>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                {jadwalList.map((j) => {
                                    const status = j.status || 'Terjadwal';
                                    const isEditing = editingScheduleId === j.id;
                                    const isSaving = savingJadwalId === j.id;

                                    return (
                                        <div
                                            key={j.id}
                                            className="border border-slate-200 rounded-xl p-4 shadow-sm flex flex-col justify-between hover:shadow-md transition bg-slate-50"
                                        >
                                            <div>
                                                <div className="flex justify-between items-start mb-2">
                                                    <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase ${
                                                        status === 'Selesai' ? 'bg-emerald-100 text-emerald-700' :
                                                        status === 'Batal' ? 'bg-red-100 text-red-700' :
                                                        'bg-amber-100 text-amber-800'
                                                    }`}>
                                                        {status}
                                                    </span>
                                                    <span className="text-[10px] font-bold text-slate-500 bg-white px-2 py-0.5 border rounded">
                                                        {j.metode === 'Datang ke Kantor' ? 'Offline' : j.metode}
                                                    </span>
                                                </div>

                                                <h3 className="font-extrabold text-[#06315b] text-base mb-1">
                                                    {j.nama_leads || 'Leads Tanpa Nama'}
                                                </h3>
                                                <p className="text-xs font-mono text-slate-500 mb-3">
                                                    WA: {j.no_wa}
                                                </p>

                                                <div className="bg-white border rounded-lg p-3 mb-4">
                                                    <p className="text-[10px] font-bold text-slate-400 uppercase">
                                                        Waktu Konsultasi:
                                                    </p>
                                                    <p className="text-xs font-semibold text-[#06315b]">
                                                        {formatJakartaDateTime(j.jadwal_pilihan)}
                                                    </p>
                                                    <p className="text-[10px] text-slate-500 mt-2">
                                                        Durasi sesi: 120 menit · Kalender diblokir: 150 menit termasuk buffer.
                                                    </p>

                                                    {(() => {
                                                        const notification = j.latest_notification;

                                                        const notificationStatus =
                                                            j.notification_status_source === 'OUTBOX'
                                                                ? notification?.status || null
                                                                : j.notification_status_source === 'LEGACY_SUMMARY'
                                                                    ? j.notification_status || null
                                                                    : null;

                                                        const notificationAlerts = j.notification_alerts || [];

                                                        if (
                                                            !notificationStatus &&
                                                            !j.notification_integrity &&
                                                            notificationAlerts.length === 0
                                                        ) {
                                                            return null;
                                                        }

                                                        return (
                                                            <div className="mt-2 space-y-2">
                                                                {j.notification_integrity && (
                                                                    <p
                                                                        role="alert"
                                                                        className="rounded-md border border-red-200 bg-red-50 p-2 text-[10px] font-semibold text-red-700"
                                                                    >
                                                                        Status notifikasi tidak dapat diverifikasi:{' '}
                                                                        {j.notification_integrity.message || j.notification_integrity.code}
                                                                        {' '}Periksa integritas Outbox sebelum melakukan retry.
                                                                    </p>
                                                                )}

                                                                {notificationStatus && (
                                                                    <>
                                                                        <p className={`text-[10px] font-bold ${
                                                                            notificationStatus === 'SENT'
                                                                                ? 'text-emerald-700'
                                                                                : ['FAILED', 'UNKNOWN'].includes(notificationStatus)
                                                                                    ? 'text-red-600'
                                                                                    : 'text-amber-700'
                                                                        }`}>
                                                                            Notifikasi WA: {notificationStatus}
                                                                        </p>

                                                                        {j.notification_status_source === 'LEGACY_SUMMARY' && (
                                                                            <p className="text-[10px] text-slate-500">
                                                                                Ringkasan kompatibilitas lama. Tidak tersedia event Outbox untuk verifikasi detail pengiriman.
                                                                            </p>
                                                                        )}

                                                                        {notification?.last_error && (
                                                                            <p className="text-[10px] text-slate-500 break-words">
                                                                                {notification.last_error}
                                                                            </p>
                                                                        )}
                                                                    </>
                                                                )}

                                                                {notificationAlerts.length > 0 && (
                                                                    <div className="mt-2 border-t border-slate-200 pt-2 space-y-2">
                                                                        <p className="text-[10px] font-bold text-red-700">
                                                                            Notifikasi yang perlu ditindaklanjuti
                                                                        </p>

                                                                        {notificationAlerts.map((alertEvent) => (
                                                                            <div
                                                                                key={alertEvent.id}
                                                                                className="rounded-md bg-amber-50 border border-amber-200 p-2"
                                                                            >
                                                                                <p className="text-[10px] font-bold text-slate-800">
                                                                                    {alertEvent.event_type} · {alertEvent.status}
                                                                                </p>

                                                                                {alertEvent.last_error && (
                                                                                    <p className="text-[10px] text-slate-600 break-words mt-1">
                                                                                        {alertEvent.last_error}
                                                                                    </p>
                                                                                )}

                                                                                {alertEvent.is_latest && ((alertEvent.status === 'FAILED' && adminHasPermission('booking.outbox.retry_failed')) || (alertEvent.status === 'UNKNOWN' && adminHasPermission('booking.outbox.resolve_unknown'))) ? (
                                                                                     <button
                                                                                        type="button"
                                                                                        disabled={isSaving}
                                                                                        onClick={() => handleRetryBookingNotification(alertEvent)}
                                                                                        className="w-full mt-2 rounded-lg border border-amber-500 bg-white px-2 py-1.5 text-[10px] font-bold text-amber-900 disabled:opacity-60"
                                                                                    >
                                                                                        {alertEvent.status === 'UNKNOWN'
                                                                                            ? 'Periksa WhatsApp & konfirmasi retry'
                                                                                            : 'Coba ulang notifikasi'}
                                                                                    </button>
                                                                                ) : (
                                                                                    <p className="mt-2 text-[10px] text-slate-600">
                                                                                        {alertEvent.is_latest ? 'Role/permission akun ini tidak mengizinkan retry untuk status notifikasi tersebut.' : 'Event lama telah digantikan perubahan terbaru. Jangan kirim ulang isi notifikasi lama.'}
                                                                                    </p>
                                                                                )}
                                                                            </div>
                                                                        ))}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        );
                                                    })()}
                                                </div>
                                            </div>

                                            {adminHasPermission('booking.manage') && (
                                                <div className="space-y-3">
                                                    <div>
                                                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                                                            Update Status:
                                                        </label>
                                                        <select
                                                            value={status}
                                                            disabled={isSaving || isEditing}
                                                            onChange={(event) => handleUpdateStatusJadwal(j.id, event.target.value)}
                                                            className="w-full text-xs font-semibold px-2 py-1.5 border border-slate-300 rounded-lg bg-white focus:outline-none disabled:opacity-60"
                                                        >
                                                            <option value="Terjadwal">Terjadwal</option>
                                                            <option value="Selesai">✓ Selesai</option>
                                                            <option value="Batal">✕ Batal</option>
                                                        </select>
                                                    </div>

                                                    {!isEditing ? (
                                                        status === 'Terjadwal' ? (
                                                            <button
                                                                type="button"
                                                                disabled={isSaving}
                                                                onClick={() => beginReschedule(j)}
                                                                className="w-full px-3 py-2 text-xs font-bold rounded-lg border border-[#06315b] text-[#06315b] hover:bg-blue-50 disabled:opacity-60"
                                                            >
                                                                Ubah Jadwal / Metode
                                                            </button>
                                                        ) : (
                                                            <p className="text-[10px] text-slate-500">
                                                                Reschedule hanya tersedia untuk booking berstatus Terjadwal.
                                                            </p>
                                                        )
                                                    ) : (
                                                        <form
                                                            onSubmit={(event) => handleRescheduleJadwal(event, j.id)}
                                                            className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3"
                                                        >
                                                            <p className="text-xs font-extrabold text-[#06315b]">
                                                                Jadwal Baru (WIB)
                                                            </p>

                                                            <div>
                                                                <label className="block text-[10px] font-bold text-slate-600 mb-1">
                                                                    Tanggal
                                                                </label>
                                                                <input
                                                                    type="date"
                                                                    required
                                                                    value={scheduleDraft.date}
                                                                    onChange={(event) => setScheduleDraft((current) => ({
                                                                        ...current,
                                                                        date: event.target.value
                                                                    }))}
                                                                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                                                                />
                                                            </div>

                                                            <div>
                                                                <label className="block text-[10px] font-bold text-slate-600 mb-1">
                                                                    Jam Mulai
                                                                </label>
                                                                <input
                                                                    type="time"
                                                                    required
                                                                    step="60"
                                                                    value={scheduleDraft.time}
                                                                    onChange={(event) => setScheduleDraft((current) => ({
                                                                        ...current,
                                                                        time: event.target.value
                                                                    }))}
                                                                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                                                                />
                                                                <p className="mt-1 text-[10px] text-slate-500">
                                                                    Senin–Jumat, 09.00–15.00 WIB. Sistem memeriksa ketersediaan kalender.
                                                                </p>
                                                            </div>

                                                            <div>
                                                                <label className="block text-[10px] font-bold text-slate-600 mb-1">
                                                                    Metode Konsultasi
                                                                </label>
                                                                <select
                                                                    value={scheduleDraft.metode}
                                                                    onChange={(event) => setScheduleDraft((current) => ({
                                                                        ...current,
                                                                        metode: event.target.value
                                                                    }))}
                                                                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                                                                >
                                                                    <option value="Zoom">Zoom</option>
                                                                    <option value="Offline">Offline</option>
                                                                </select>
                                                            </div>

                                                            <div className="flex gap-2">
                                                                <button
                                                                    type="submit"
                                                                    disabled={isSaving}
                                                                    className="flex-1 rounded-lg bg-[#06315b] px-3 py-2 text-xs font-bold text-amber-400 disabled:opacity-60"
                                                                >
                                                                    {isSaving ? 'Menyimpan...' : 'Simpan Perubahan'}
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    disabled={isSaving}
                                                                    onClick={() => setEditingScheduleId(null)}
                                                                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-600 disabled:opacity-60"
                                                                >
                                                                    Batal
                                                                </button>
                                                            </div>
                                                        </form>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {/* MODAL TAMBAH JADWAL MANUAL */}
                    {showAddJadwalModal && (
                        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-50 p-4 overflow-y-auto">
                            <div className="bg-white rounded-2xl p-5 sm:p-6 max-w-md w-full shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
                                <h3 className="text-base font-bold text-[#06315b]">Tambah Jadwal Konsultasi Manual</h3>
                                <form onSubmit={handleCreateManualJadwal} className="space-y-3">
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 mb-1">Nama Calon Mahasiswa / Leads</label>
                                        <input
                                            type="text"
                                            required
                                            value={newJadwalForm.nama_leads}
                                            onChange={(e) => setNewJadwalForm({ ...newJadwalForm, nama_leads: e.target.value })}
                                            className="w-full text-xs border border-slate-300 rounded-lg p-2"
                                            placeholder="cth: Ahmad Fauzi"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 mb-1">Nomor WhatsApp</label>
                                        <input
                                            type="text"
                                            required
                                            value={newJadwalForm.no_wa}
                                            onChange={(e) => setNewJadwalForm({ ...newJadwalForm, no_wa: e.target.value })}
                                            className="w-full text-xs border border-slate-300 rounded-lg p-2"
                                            placeholder="cth: 081234567890"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 mb-1">Metode Konsultasi</label>
                                        <select
                                            value={newJadwalForm.metode}
                                            onChange={(e) => setNewJadwalForm({ ...newJadwalForm, metode: e.target.value })}
                                            className="w-full text-xs border border-slate-300 rounded-lg p-2 bg-white"
                                        >
                                            <option value="Zoom">Zoom</option>
                                            <option value="Offline">Offline (Datang ke Kantor)</option>
                                        </select>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <div>
                                            <label className="block text-xs font-bold text-slate-600 mb-1">Tanggal</label>
                                            <input
                                                type="date"
                                                required
                                                value={newJadwalForm.date}
                                                onChange={(e) => setNewJadwalForm({ ...newJadwalForm, date: e.target.value })}
                                                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-xs font-bold text-slate-600 mb-1">Jam Mulai (WIB)</label>
                                            <input
                                                type="time"
                                                required
                                                step="60"
                                                value={newJadwalForm.time}
                                                onChange={(e) => setNewJadwalForm({ ...newJadwalForm, time: e.target.value })}
                                                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                                            />
                                        </div>
                                    </div>
                                    <div className="flex justify-end gap-2 pt-3">
                                        <button
                                            type="button"
                                            onClick={() => setShowAddJadwalModal(false)}
                                            className="px-4 py-2 border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50"
                                        >
                                            Batal
                                        </button>
                                        <button
                                            type="submit"
                                            className="px-4 py-2 bg-[#06315b] hover:bg-[#042444] text-amber-400 text-xs font-bold rounded-lg shadow"
                                        >
                                            Simpan & Tambah Jadwal
                                        </button>
                                    </div>
                                </form>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {activeTab === 'system' && adminUser.role === 'Super Admin' && <AdminSystemPanel />}
            {activeTab === 'monthly-knowledge' && adminUser.role === 'Super Admin' && <AdminMonthlyKnowledgePanel />}
            {activeTab === 'referral-codes' && adminUser.role === 'Super Admin' && <AdminReferralCodesPanel />}
            {activeTab === 'followups' && adminUser.role === 'Super Admin' && <AdminFollowupsPanel />}
            {activeTab === 'lead-qualification' && canReadLeadQualification && <AdminLeadQualificationPanel isReadOnly={!adminHasPermission('lead.qualification.manage')} />}
            {activeTab === 'lead-retention' && adminUser.role === 'Super Admin' && <AdminLeadRetentionPanel />}
            {activeTab === 'handover' && canReadHandover && <AdminHandoverPanel adminUser={adminUser} />}
            {activeTab === 'daily-report' && canReadDailyReport && <AdminDailyReportPanel isSuperAdmin={adminUser.role === 'Super Admin'} />}
            {activeTab === 'departure-followups' && canReadDeparturePayments && <AdminDepartureFollowupPanel />}
            {activeTab === 'departure-batches' && adminUser.role === 'Super Admin' && <AdminDepartureBatchPanel />}
            {activeTab === 'departure-packages' && adminUser.role === 'Super Admin' && <AdminDeparturePackageMasterPanel />}

            {/* TAB TIM ADMIN (READ-ONLY KHUSUS SUPER ADMIN) */}
      {activeTab === 'admins' && canAccessAdminsTab(adminUser.role) && (
        <div className="max-w-7xl mx-auto p-4 sm:p-6">
          <div className="bg-white rounded-2xl shadow-sm border-t-4 border-[#06315b] p-4 sm:p-6">
            <div className="flex flex-wrap justify-between items-center gap-2 mb-4 border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-extrabold text-[#06315b]">Direktori Tim Admin (Read-Only)</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Penambahan, penggantian, dan penonaktifan akun Admin dikelola sepenuhnya melalui Supabase.
                </p>
              </div>
              <button
                type="button"
                onClick={() => fetchAdmins(adminUser.role)}
                className="text-xs font-bold text-[#06315b] hover:underline"
              >
                <AdminIcon name="refresh" className="mr-1 inline h-3.5 w-3.5" />Refresh Direktori
              </button>
            </div>
            <div className="max-h-[60vh] divide-y divide-slate-100 overflow-y-auto overscroll-contain lg:max-h-none lg:min-h-0 lg:flex-1">
              {adminList.length === 0 ? (
                <p className="text-sm text-slate-500 py-4">
                  Belum ada data Admin.
                </p>
              ) : (
                adminList.map((adm) => (
                  <div
                    key={adm.id}
                    className="py-4 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-[#06315b]">
                        {adm.nama_admin}{' '}
                        {adm.username && (
                          <span className="text-xs font-mono text-slate-500">
                            (@{adm.username})
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 font-mono mt-0.5">
                        Email: {adm.email || 'Belum diisi'} {'\u2022'} WA: {adm.no_wa || 'Belum diisi'}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-3 py-1 rounded-full text-xs font-bold ${
                          adm.is_active
                            ? 'bg-green-100 text-green-700'
                            : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {adm.is_active ? 'Aktif' : 'Nonaktif'}
                      </span>

                      <span className="px-3 py-1 bg-amber-400/20 text-[#06315b] rounded-full text-xs font-extrabold">
                        {adm.role}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

            {showEmailModal && adminUser?.role === 'Super Admin' && selectedUser && (
                <div className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto bg-slate-950/60 p-4 backdrop-blur-[2px]">
                    <form onSubmit={handleUpdatePendaftarEmail} className="my-auto w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
                        <div className="border-b border-slate-100 bg-[#06315b] px-5 py-4 text-white">
                            <p className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-amber-300">Administrasi Akun</p>
                            <h3 className="mt-1 text-lg font-extrabold">{selectedUser.email ? 'Ubah Email Pendaftar' : 'Tautkan Email Pendaftar'}</h3>
                            <p className="mt-1 text-xs text-slate-200">Perubahan dicatat pada audit Admin.</p>
                        </div>
                        <div className="space-y-4 p-5">
                            <div>
                                <label htmlFor="admin-new-applicant-email" className="mb-1.5 block text-xs font-bold text-slate-700">Email Baru</label>
                                <input
                                    id="admin-new-applicant-email"
                                    type="email"
                                    required
                                    maxLength={254}
                                    autoComplete="email"
                                    value={emailDraft}
                                    onChange={(event) => setEmailDraft(event.target.value)}
                                    placeholder="nama@domain.com"
                                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none transition focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                                />
                            </div>
                            <div>
                                <label htmlFor="admin-email-change-reason" className="mb-1.5 block text-xs font-bold text-slate-700">Alasan Perubahan</label>
                                <textarea
                                    id="admin-email-change-reason"
                                    required
                                    minLength={5}
                                    maxLength={500}
                                    rows={3}
                                    value={emailChangeReason}
                                    onChange={(event) => setEmailChangeReason(event.target.value)}
                                    placeholder="Jelaskan dasar penautan atau perubahan email..."
                                    className="w-full resize-y rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none transition focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                                />
                                <p className="mt-1 text-right text-[10px] text-slate-400">{emailChangeReason.trim().length}/500 karakter</p>
                            </div>
                            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                                <strong>Perhatian:</strong> Email ini langsung dapat digunakan untuk login melalui Email OTP. Jika email sebelumnya diganti, seluruh OTP aktif yang dikirim ke email lama akan dibatalkan.
                            </div>
                            {emailChangeFeedback?.type === 'error' && (
                                <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{emailChangeFeedback.message}</p>
                            )}
                        </div>
                        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-4">
                            <button type="button" disabled={emailChangeLoading} onClick={() => setShowEmailModal(false)} className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-600 transition hover:bg-slate-100 disabled:opacity-50">
                                Batal
                            </button>
                            <button type="submit" disabled={emailChangeLoading || emailDraft.trim().length < 3 || emailChangeReason.trim().length < 5} className="rounded-xl bg-[#06315b] px-4 py-2.5 text-xs font-extrabold text-amber-300 shadow-sm transition hover:bg-[#042444] disabled:cursor-not-allowed disabled:opacity-50">
                                {emailChangeLoading ? 'Menyimpan...' : 'Simpan Email'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {showEarlyDeleteModal && adminUser?.role === 'Super Admin' && selectedUser?.status_pendaftaran === 'Leads Baru' && (
                <div className="fixed inset-0 z-[80] flex items-center justify-center overflow-y-auto bg-slate-950/60 p-4 backdrop-blur-[2px]">
                    <form onSubmit={handleEarlyDeleteLead} className="my-auto w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
                        <div className="border-b border-rose-100 bg-rose-700 px-5 py-4 text-white">
                            <p className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-rose-100">Tindakan Khusus Super Admin</p>
                            <h3 className="mt-1 text-lg font-extrabold">Hapus Lead Kosong</h3>
                            <p className="mt-1 text-xs text-rose-100">Khusus data uji coba, spam, atau salah input berumur kurang dari 12 bulan.</p>
                        </div>
                        <div className="space-y-4 p-5">
                            {earlyDeletePrecheckLoading ? (
                                <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-center">
                                    <p className="text-sm font-bold text-slate-700">Memeriksa relasi data...</p>
                                    <p className="mt-1 text-xs text-slate-500">Seluruh relasi FK dan legal hold sedang diperiksa.</p>
                                </div>
                            ) : earlyDeletePreview?.eligible ? (
                                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                                    <p className="text-xs font-extrabold text-emerald-800">Pre-check: memenuhi syarat awal</p>
                                    <p className="mt-1 text-xs text-emerald-700">Umur lead: {earlyDeletePreview.age_days} hari. Tidak ditemukan relasi FK maupun legal hold pada saat pre-check.</p>
                                    <p className="mt-2 text-[11px] text-emerald-800">Validasi atomik akan diulang oleh database tepat sebelum penghapusan.</p>
                                </div>
                            ) : earlyDeletePreview ? (
                                <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
                                    <p className="text-xs font-extrabold text-rose-800">BLOCKED — data tidak boleh dihapus langsung</p>
                                    <p className="mt-1 text-xs leading-5 text-rose-700">Satu atau lebih relasi masih tercatat. Gunakan Arsip (#17) untuk meninjau dan mengelola status data ini.</p>
                                    <ul className="mt-3 space-y-1.5">
                                        {(earlyDeletePreview.blockers || []).map((blocker) => (
                                            <li key={blocker} className="break-all rounded-md border border-rose-100 bg-white/80 px-2.5 py-1.5 font-mono text-[10px] font-bold text-rose-800">{blocker}</li>
                                        ))}
                                    </ul>
                                    <Link href={earlyDeletePreview.archive_path || '/admin/arsip'} className="mt-4 inline-flex rounded-lg bg-[#06315b] px-3 py-2 text-xs font-extrabold text-amber-300 transition hover:bg-[#042444]">
                                        Buka Arsip (#17)
                                    </Link>
                                </div>
                            ) : (
                                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                                    {earlyDeleteFeedback?.message || 'Pre-check belum tersedia. Tutup modal dan coba periksa kembali.'}
                                </div>
                            )}

                            {earlyDeleteFeedback?.type === 'error' && (
                                <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{earlyDeleteFeedback.message}</p>
                            )}

                            {earlyDeletePreview?.eligible && !earlyDeletePrecheckLoading && (
                                <>
                                    <div>
                                        <label htmlFor="early-lead-delete-reason" className="mb-1.5 block text-xs font-bold text-slate-700">Alasan Penghapusan (10–500 karakter)</label>
                                        <textarea
                                            id="early-lead-delete-reason"
                                            required
                                            minLength={10}
                                            maxLength={500}
                                            rows={3}
                                            value={earlyDeleteReason}
                                            onChange={(event) => setEarlyDeleteReason(event.target.value)}
                                            placeholder="Jelaskan alasan data uji coba/spam/salah input perlu dihapus..."
                                            className="w-full resize-y rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none transition focus:border-rose-400 focus:ring-2 focus:ring-rose-100"
                                        />
                                    </div>
                                    <div>
                                        <label htmlFor="early-lead-delete-confirmation" className="mb-1.5 block text-xs font-bold text-slate-700">Ketik frasa konfirmasi: HAPUS DATA</label>
                                        <input
                                            id="early-lead-delete-confirmation"
                                            type="text"
                                            required
                                            autoComplete="off"
                                            value={earlyDeleteConfirmation}
                                            onChange={(event) => setEarlyDeleteConfirmation(event.target.value)}
                                            placeholder="HAPUS DATA"
                                            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-extrabold tracking-wider outline-none transition focus:border-rose-400 focus:ring-2 focus:ring-rose-100"
                                        />
                                    </div>
                                    <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs leading-5 text-rose-900">
                                        <strong>Penghapusan permanen:</strong> tindakan ini hanya diizinkan jika seluruh relasi FK tetap nol dan tidak ada legal hold. Database mengulang semua pemeriksaan dalam transaksi yang sama sebelum menghapus.
                                    </div>
                                </>
                            )}
                        </div>
                        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-4">
                            <button type="button" disabled={earlyDeleteLoading} onClick={() => setShowEarlyDeleteModal(false)} className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-600 transition hover:bg-slate-100 disabled:opacity-50">
                                Tutup
                            </button>
                            {earlyDeletePreview?.eligible && !earlyDeletePrecheckLoading && (
                                <button type="submit" disabled={earlyDeleteLoading || earlyDeleteReason.trim().length < 10 || earlyDeleteConfirmation !== 'HAPUS DATA'} className="rounded-xl bg-rose-700 px-4 py-2.5 text-xs font-extrabold text-white shadow-sm transition hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50">
                                    {earlyDeleteLoading ? 'Memproses...' : 'Hapus Lead Kosong'}
                                </button>
                            )}
                        </div>
                    </form>
                </div>
            )}
            {showManualDeleteModal && adminUser?.role === 'Super Admin' && selectedUser && (
                <div className="fixed inset-0 z-[85] flex items-center justify-center overflow-y-auto bg-slate-950/60 p-4 backdrop-blur-[2px]">
                    <form onSubmit={handleManualDelete} className="my-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
                        <div className="border-b border-rose-100 bg-rose-700 px-5 py-4 text-white">
                            <p className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-rose-100">Tindakan Khusus Super Admin — Semua status dan umur</p>
                            <h3 className="mt-1 text-lg font-extrabold">Hapus Permanen</h3>
                        </div>
                        <div className="space-y-4 p-5">
                            {manualDeletePrecheckLoading ? (
                                <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-center text-sm font-bold text-slate-700">Memeriksa legal hold, histori finansial, relasi dan dokumen...</div>
                            ) : manualDeletePreview ? (
                                <>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className={"rounded-full px-3 py-1 text-[11px] font-extrabold " + (manualDeletePreview.eligible ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800')}>{manualDeletePreview.eligible ? 'PRE-CHECK · LAYAK' : 'PRE-CHECK · BLOCKED'}</span>
                                        <span className="rounded-full bg-slate-100 px-3 py-1 text-[11px] font-extrabold text-slate-700">{manualDeletePreview.is_strict_empty ? 'Lead Kosong' : 'Hapus Manual Super Admin'}</span>
                                        <span className="rounded-full bg-slate-100 px-3 py-1 text-[11px] font-bold text-slate-700">Umur {manualDeletePreview.age_days} hari</span>
                                        <span className="rounded-full bg-slate-100 px-3 py-1 text-[11px] font-bold text-slate-700">Status {manualDeletePreview.status_pendaftaran || '-'}</span>
                                    </div>
                                    {manualDeletePreview.eligible ? (
                                        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">Relasi non-finansial akan dihapus. Legal hold dan seluruh histori finansial adalah blocker mutlak.</div>
                                    ) : (
                                        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
                                            <p className="text-xs font-extrabold text-rose-800">BLOCKED - tidak dapat dihapus permanen</p>
                                            <p className="mt-1 text-xs leading-5 text-rose-700">LEGAL_HOLD atau HAS_FINANCIAL_RECORDS mengharuskan akun dipindahkan ke Arsipkan. Histori finansial dan dokumen tidak boleh dihapus.</p>
                                            <ul className="mt-2 space-y-1">{(manualDeletePreview.blockers || []).map((blocker) => <li key={blocker} className="rounded bg-white px-2 py-1 font-mono text-[10px] font-bold text-rose-800">{blocker}</li>)}</ul>
                                            <button type="button" onClick={() => { setShowManualDeleteModal(false); openManualArchiveModal(); }} className="mt-3 rounded-lg bg-[#06315b] px-3 py-2 text-xs font-extrabold text-amber-300">Pindah ke Arsipkan</button>
                                        </div>
                                    )}
                                    {manualDeletePreview.eligible && (
                                        <>
                                            <div className="overflow-hidden rounded-xl border border-slate-200">
                                                <div className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-extrabold text-slate-700">Tabel ringkas data yang ikut dihapus</div>
                                                <div className="max-h-48 overflow-y-auto">
                                                    <table className="w-full text-left text-[11px]">
                                                        <thead className="sticky top-0 bg-white text-[10px] font-extrabold uppercase tracking-wide text-slate-500">
                                                            <tr><th scope="col" className="px-3 py-2">Relasi / data</th><th scope="col" className="px-3 py-2 text-right">Jumlah</th></tr>
                                                        </thead>
                                                        <tbody>
                                                            {Object.entries(manualDeletePreview.will_delete_counts || {}).map(([tableName, count]) => (
                                                                <tr key={tableName} className="border-t border-slate-100">
                                                                    <th scope="row" className="break-all px-3 py-2 font-mono font-medium text-slate-600">{tableName}</th>
                                                                    <td className="px-3 py-2 text-right font-extrabold tabular-nums text-slate-900">{Number(count || 0)}</td>
                                                                </tr>
                                                            ))}
                                                            <tr className="border-t border-slate-200 bg-slate-50">
                                                                <th scope="row" className="px-3 py-2 font-bold text-slate-700">File Storage</th>
                                                                <td className="px-3 py-2 text-right font-extrabold tabular-nums text-slate-900">{manualDeletePreview.storage_file_count}</td>
                                                            </tr>
                                                        </tbody>
                                                    </table>
                                                </div>
                                            </div>
                                            <label className="flex items-start gap-2 rounded-xl border border-slate-200 p-3 text-xs leading-5 text-slate-700">
                                                <input type="checkbox" checked={includeWaSchedules} onChange={(event) => setIncludeWaSchedules(event.target.checked)} className="mt-1" />
                                                <span>Ikut hapus jadwal konsultasi WhatsApp dan booking notification outbox yang cocok dengan alias nomor WA. Default tidak dicentang; bila tidak dicentang, histori jadwal tetap utuh.</span>
                                            </label>
                                        </>
                                    )}
                                </>
                            ) : (
                                <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">{manualDeleteFeedback?.message || 'Pre-check belum tersedia.'}</p>
                            )}
                            {manualDeleteFeedback?.type === 'error' && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{manualDeleteFeedback.message}</p>}
                            {manualDeletePreview?.eligible && !manualDeletePrecheckLoading && (
                                <>
                                    <div><label htmlFor="manual-delete-reason" className="mb-1 block text-xs font-bold text-slate-700">Alasan (10–500 karakter)</label><textarea id="manual-delete-reason" rows={3} required minLength={10} maxLength={500} value={manualDeleteReason} onChange={(event) => setManualDeleteReason(event.target.value)} placeholder="Jangan tuliskan email, nomor WhatsApp, atau identitas pribadi." className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></div>
                                    <div><label htmlFor="manual-delete-confirmation" className="mb-1 block text-xs font-bold text-slate-700">Ketik tepat: HAPUS PERMANEN</label><input id="manual-delete-confirmation" value={manualDeleteConfirmation} onChange={(event) => setManualDeleteConfirmation(event.target.value)} autoComplete="off" required className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-extrabold tracking-wide" /></div>
                                </>
                            )}
                        </div>
                        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-4">
                            <button type="button" disabled={manualDeleteLoading} onClick={() => setShowManualDeleteModal(false)} className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-600">Tutup</button>
                            {manualDeletePreview?.eligible && !manualDeletePrecheckLoading && <button type="submit" disabled={manualDeleteLoading || manualDeleteReason.trim().length < 10 || manualDeleteConfirmation !== 'HAPUS PERMANEN'} className="rounded-xl bg-rose-700 px-4 py-2.5 text-xs font-extrabold text-white disabled:cursor-not-allowed disabled:opacity-50">{manualDeleteLoading ? 'Memproses...' : 'Hapus Permanen'}</button>}
                        </div>
                    </form>
                </div>
            )}

            {showManualArchiveModal && adminUser?.role === 'Super Admin' && selectedUser && (
                <div className="fixed inset-0 z-[85] flex items-center justify-center overflow-y-auto bg-slate-950/60 p-4 backdrop-blur-[2px]">
                    <form onSubmit={handleManualArchive} className="my-auto w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
                        <div className="border-b border-slate-100 bg-[#06315b] px-5 py-4 text-white"><p className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-amber-300">Tindakan Khusus Super Admin</p><h3 className="mt-1 text-lg font-extrabold">Arsipkan Akun</h3></div>
                        <div className="space-y-4 p-5">
                            <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs leading-5 text-emerald-900">Akun disembunyikan dari daftar aktif. Histori finansial, invoice, kuitansi, dokumen, email, dan histori WA tetap utuh. Akun dapat dipulihkan melalui <strong>/admin/arsip</strong>.</p>
                            <div><label htmlFor="manual-archive-reason" className="mb-1 block text-xs font-bold text-slate-700">Alasan pengarsipan (10–500 karakter)</label><textarea id="manual-archive-reason" rows={4} minLength={10} maxLength={500} required value={manualArchiveReason} onChange={(event) => setManualArchiveReason(event.target.value)} placeholder="Tuliskan alasan administratif pengarsipan..." className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" /></div>
                            {manualArchiveFeedback?.type === 'error' && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{manualArchiveFeedback.message}</p>}
                        </div>
                        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-4">
                            <button type="button" disabled={manualArchiveLoading} onClick={() => setShowManualArchiveModal(false)} className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-600">Batal</button>
                            <button type="submit" disabled={manualArchiveLoading || manualArchiveReason.trim().length < 10 || manualArchiveReason.trim().length > 500} className="rounded-xl bg-[#06315b] px-4 py-2.5 text-xs font-extrabold text-amber-300 disabled:cursor-not-allowed disabled:opacity-50">{manualArchiveLoading ? 'Memproses...' : 'Arsipkan'}</button>
                        </div>
                    </form>
                </div>
            )}


            </main>
        </div>
  );
}
