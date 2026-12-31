'use client';

import { useEffect, useState } from 'react';
import AdminRefundManagementPanel from './AdminRefundManagementPanel';

function formatRupiah(value) {
    return new Intl.NumberFormat('id-ID', {
        style: 'currency',
        currency: 'IDR',
        maximumFractionDigits: 0
    }).format(Number(value) || 0);
}

function formatDate(value) {
    if (!value) return 'Tanggal tidak tersedia';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Tanggal tidak valid';
    return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        dateStyle: 'medium',
        timeStyle: 'short'
    }).format(date) + ' WIB';
}

const STATUS_META = {
    PENDING_VERIFICATION: {
        label: 'Menunggu verifikasi',
        style: 'bg-amber-100 text-amber-900'
    },
    VERIFIED: {
        label: 'Diverifikasi',
        style: 'bg-emerald-100 text-emerald-800'
    },
    REJECTED: {
        label: 'Perlu revisi',
        style: 'bg-red-100 text-red-800'
    }
};

function getFileKind(filename) {
    const extension = String(filename || '').split('.').pop()?.toLowerCase();
    if (extension === 'pdf') return 'pdf';
    if (['jpg', 'jpeg', 'png'].includes(extension)) return 'image';
    return 'unknown';
}

/**
 * Panel verifikasi cicilan paket keberangkatan pada detail pendaftar.
 * Komponen hanya mengatur presentasi; keputusan tetap ditangani oleh onReview.
 */
export default function AdminDepartureReviewPanel({
    statusPendaftaran,
    adminRole,
    adminPermissions = [],
    pendaftarId,
    info,
    loading,
    reviewingInstallmentId,
    onReview,
    onPackageChanged,
    viewMode = 'progress',
    activeRefundLock = true,
    onActiveRefundChange
}) {
    const [previewInstallment, setPreviewInstallment] = useState(null);
    const [rejectingInstallmentId, setRejectingInstallmentId] = useState(null);
    const [rejectionReason, setRejectionReason] = useState('');
    const [actionError, setActionError] = useState('');
    const [h45ExceptionData, setH45ExceptionData] = useState(null);
    const [h45ExceptionLoading, setH45ExceptionLoading] = useState(false);
    const [h45ExceptionDueDate, setH45ExceptionDueDate] = useState('');
    const [h45ExceptionReason, setH45ExceptionReason] = useState('');
    const [h45ExceptionBusy, setH45ExceptionBusy] = useState(false);
    const [h45ExceptionError, setH45ExceptionError] = useState('');
    const [h45ExceptionMessage, setH45ExceptionMessage] = useState('');
    const [manualPackageId, setManualPackageId] = useState('');
    const [manualPackageReason, setManualPackageReason] = useState('');
    const [manualPackageBusy, setManualPackageBusy] = useState(false);
    const [manualPackageError, setManualPackageError] = useState('');
    const [manualPackageMessage, setManualPackageMessage] = useState('');
    const effectivePermissions = Array.isArray(adminPermissions) ? adminPermissions : [];
    const canRead = adminRole === 'Super Admin' || effectivePermissions.includes('departure.payment.read');
    const canReview = adminRole === 'Super Admin' || effectivePermissions.includes('departure.payment.review');
    const canApproveH45Exception = adminRole === 'Super Admin' || effectivePermissions.includes('pendaftar.finance.h45_exception.approve');

    useEffect(() => {
        if (!previewInstallment) return undefined;
        const handleKeyDown = (event) => {
            if (event.key === 'Escape') setPreviewInstallment(null);
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [previewInstallment]);

    useEffect(() => {
        let active = true;
        const orderId = info?.order?.id;
        if (!orderId || !canRead || viewMode !== 'progress') {
            return () => {
                active = false;
            };
        }

        fetch(`/api/admin/departure-payments/h45-exception?order_id=${encodeURIComponent(orderId)}`, { cache: 'no-store' })
            .then(async (response) => {
                const result = await response.json().catch(() => null);
                if (!response.ok || !result?.success) {
                    throw new Error(result?.message || 'Gagal memuat exception H-45.');
                }
                if (active) {
                    setH45ExceptionData(result);
                    if (result.exception?.exception_due_date) {
                        setH45ExceptionDueDate(result.exception.exception_due_date);
                    }
                }
            })
            .catch((error) => {
                if (active) setH45ExceptionError(error.message || 'Gagal memuat exception H-45.');
            })
            .finally(() => {
                if (active) setH45ExceptionLoading(false);
            });

        return () => {
            active = false;
        };
    }, [info?.order?.id, canRead, viewMode]);

    if (statusPendaftaran !== 'Approved' || !canRead) {
        return null;
    }

    const order = info?.order || null;
    const installments = Array.isArray(info?.installments) ? info.installments : [];
    const pendingInstallments = installments.filter((item) => item.status === 'PENDING_VERIFICATION');
    const historyInstallments = installments.filter((item) => item.status !== 'PENDING_VERIFICATION');
    const totalAmount = Number(order?.total_amount_idr) || 0;
    const paidAmount = Number(order?.paid_amount_idr) || 0;
    const remainingAmount = Number(order?.remaining_amount_idr) || 0;
    const paidPercent = totalAmount > 0
        ? Math.min(100, Math.max(0, Math.round((paidAmount / totalAmount) * 100)))
        : 0;
    const isPaid = order?.payment_status === 'PAID';
    const h45DataMatchesCurrentOrder = h45ExceptionData?.order?.id === order?.id;
    const h45Exception = h45DataMatchesCurrentOrder ? h45ExceptionData?.exception || null : null;
    const h45Batch = h45DataMatchesCurrentOrder ? h45ExceptionData?.order || null : null;
    const activePackages = (Array.isArray(info?.packages) ? info.packages : []).filter((item) => {
        const applicant = info?.applicant;
        if (!applicant) return true;
        const major = typeof applicant.pilihan_jurusan === 'string' && applicant.pilihan_jurusan.trim()
            ? applicant.pilihan_jurusan.trim() : null;
        if (!applicant.pilihan_kampus || (!major && applicant.pilihan_kampus !== 'Markaz Lughah (WISE University)') || major?.toLowerCase() === 'umum') return false;
        return (item.eligibility || []).some((rule) => rule.campus === applicant.pilihan_kampus
            && (rule.all_majors === true || (rule.all_majors !== true && (rule.major || null) === major)));
    });
    const manualTargetPackage = activePackages.find((item) => item.id === manualPackageId) || null;
    const manualTargetTotal = Number(manualTargetPackage?.estimated_net_amount_idr ?? manualTargetPackage?.base_price_idr) || 0;
    const manualTargetRemaining = manualTargetTotal - paidAmount;
    const manualPackageBlocked = !order?.id
        || activeRefundLock
        || pendingInstallments.length > 0
        || !manualTargetPackage
        || manualTargetPackage.id === order?.package_id
        || manualTargetTotal <= paidAmount;

    const refreshH45Exception = async () => {
        if (!order?.id) return;
        const response = await fetch(`/api/admin/departure-payments/h45-exception?order_id=${encodeURIComponent(order.id)}`, { cache: 'no-store' });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result?.success) {
            throw new Error(result?.message || 'Gagal memuat exception H-45.');
        }
        setH45ExceptionData(result);
        if (result.exception?.exception_due_date) {
            setH45ExceptionDueDate(result.exception.exception_due_date);
        }
    };

    const submitH45Exception = async (action) => {
        const reason = h45ExceptionReason.trim();
        if (reason.length < 3) {
            setH45ExceptionError('Alasan exception/revoke wajib diisi minimal 3 karakter.');
            return;
        }
        if (action === 'APPROVE' && !h45ExceptionDueDate) {
            setH45ExceptionError('Tanggal akhir exception wajib dipilih.');
            return;
        }
        if (action === 'REVOKE' && !window.confirm('Cabut exception H-45 aktif untuk order ini?')) return;

        setH45ExceptionBusy(true);
        setH45ExceptionError('');
        setH45ExceptionMessage('');
        try {
            const response = await fetch('/api/admin/departure-payments/h45-exception', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action,
                    order_id: order.id,
                    exception_due_date: action === 'APPROVE' ? h45ExceptionDueDate : undefined,
                    reason
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) {
                throw new Error(result?.message || 'Perubahan exception H-45 gagal.');
            }
            await refreshH45Exception();
            setH45ExceptionReason('');
            setH45ExceptionMessage(action === 'APPROVE'
                ? 'Exception H-45 berhasil disetujui/diperbarui.'
                : 'Exception H-45 berhasil dicabut.');
        } catch (error) {
            setH45ExceptionError(error.message || 'Perubahan exception H-45 gagal.');
        } finally {
            setH45ExceptionBusy(false);
        }
    };

    const submitManualPackageChange = async (event) => {
        event.preventDefault();
        const reason = manualPackageReason.trim();
        if (!order?.id || !manualTargetPackage) return;
        if (reason.length < 3) {
            setManualPackageError('Alasan perubahan paket wajib diisi minimal 3 karakter.');
            return;
        }
        if (pendingInstallments.length > 0) {
            setManualPackageError('Review atau tolak seluruh bukti cicilan yang masih pending sebelum mengubah paket.');
            return;
        }
        if (manualTargetTotal < paidAmount) {
            setManualPackageError('Harga baru di bawah pembayaran terverifikasi. Selesaikan kelebihan bayar melalui Refund D-04.');
            return;
        }
        if (manualTargetTotal === paidAmount) {
            setManualPackageError('Harga baru tepat sama dengan pembayaran terverifikasi. Selesaikan secara manual tanpa invoice Rp0.');
            return;
        }
        if (manualTargetPackage.id === order.package_id) {
            setManualPackageError('Pilih paket yang berbeda dari paket saat ini.');
            return;
        }

        setManualPackageBusy(true);
        setManualPackageError('');
        setManualPackageMessage('');
        try {
            const response = await fetch('/api/admin/departure-payments/change-package', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    order_id: order.id,
                    package_id: manualTargetPackage.id,
                    expected_package_id: order.package_id,
                    expected_total_amount_idr: totalAmount,
                    reason
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || 'Perubahan paket manual gagal.');
            }
            setManualPackageReason('');
            setManualPackageId('');
            setManualPackageMessage(
                'Paket berhasil diubah. Invoice ' + (result.result?.invoice_id || '') +
                ' diterbitkan sebesar ' + formatRupiah(result.result?.remaining_amount_idr) + '.'
            );
            if (typeof onPackageChanged === 'function') {
                await onPackageChanged();
            }
        } catch (error) {
            setManualPackageError(error?.message || 'Perubahan paket manual gagal.');
        } finally {
            setManualPackageBusy(false);
        }
    };

    const handleApprove = (installment) => {
        const confirmed = window.confirm(
            'Setujui pembayaran ' + formatRupiah(installment.amount_idr) +
            ' untuk cicilan ke-' + installment.installment_no + '?'
        );
        if (!confirmed) return;
        setActionError('');
        onReview(installment.id, 'APPROVE');
    };

    const openRejectForm = (installment) => {
        setActionError('');
        setRejectingInstallmentId(installment.id);
        setRejectionReason('');
    };

    const submitRejection = (event) => {
        event.preventDefault();
        const reason = rejectionReason.trim();
        if (reason.length < 3) {
            setActionError('Alasan revisi wajib diisi minimal 3 karakter.');
            return;
        }
        const installmentId = rejectingInstallmentId;
        setActionError('');
        setRejectingInstallmentId(null);
        setRejectionReason('');
        onReview(installmentId, 'REJECT', reason);
    };

    const renderInstallment = (installment, isPending) => {
        const status = STATUS_META[installment.status] || {
            label: 'Status tidak dikenal',
            style: 'bg-slate-100 text-slate-700'
        };
        return (
            <article
                key={installment.id}
                className={'rounded-xl border p-3 sm:p-4 space-y-3 ' + (
                    isPending ? 'border-amber-200 bg-white' : 'border-slate-200 bg-slate-50/70'
                )}
            >
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                        <p className="text-xs font-bold text-[#06315b]">
                            Cicilan ke-{installment.installment_no}
                        </p>
                        <p className="mt-1 text-xl font-black tracking-tight text-slate-900">
                            {formatRupiah(installment.amount_idr)}
                        </p>
                        <p className="mt-1 text-[11px] text-slate-500">
                            Diajukan {formatDate(installment.submitted_at)}
                        </p>
                    </div>
                    <span className={'rounded-full px-2.5 py-1 text-[10px] font-bold ' + status.style}>
                        {status.label}
                    </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                    <div className="min-w-0">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            Bukti pembayaran
                        </p>
                        <p className="mt-0.5 max-w-[260px] truncate text-xs font-medium text-slate-700">
                            {installment.original_filename || 'Nama file tidak tersedia'}
                        </p>
                    </div>
                    {installment.receipt_url ? (
                        <button
                            type="button"
                            onClick={() => setPreviewInstallment(installment)}
                            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-[#06315b] hover:bg-slate-50"
                        >
                            Tinjau bukti
                        </button>
                    ) : (
                        <span className="text-[11px] text-red-600">Bukti tidak tersedia</span>
                    )}
                </div>

                {installment.rejection_reason && (
                    <div className="rounded-lg border border-red-100 bg-red-50 p-3">
                        <p className="text-[10px] font-bold uppercase text-red-700">Catatan revisi sebelumnya</p>
                        <p className="mt-1 whitespace-pre-wrap text-xs text-red-800">{installment.rejection_reason}</p>
                    </div>
                )}

                {isPending && canReview && !activeRefundLock && (
                    <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-3 sm:flex-row sm:justify-end">
                        <button
                            type="button"
                            disabled={reviewingInstallmentId === installment.id}
                            onClick={() => openRejectForm(installment)}
                            className="rounded-lg border border-red-200 bg-white px-4 py-2.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                            Minta Revisi
                        </button>
                        <button
                            type="button"
                            disabled={reviewingInstallmentId === installment.id}
                            onClick={() => handleApprove(installment)}
                            className="rounded-lg bg-emerald-700 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
                        >
                            {reviewingInstallmentId === installment.id ? 'Memproses...' : 'Setujui Pembayaran'}
                        </button>
                    </div>
                )}

                {reviewingInstallmentId === installment.id && (
                    <p className="text-[11px] font-medium text-blue-700">Permintaan sedang diproses...</p>
                )}

                {rejectingInstallmentId === installment.id && (
                    <form onSubmit={submitRejection} className="rounded-lg border border-red-200 bg-red-50/70 p-3 space-y-2">
                        <label className="block text-xs font-bold text-red-900" htmlFor={'departure-reject-' + installment.id}>
                            Alasan meminta revisi
                        </label>
                        <textarea
                            id={'departure-reject-' + installment.id}
                            value={rejectionReason}
                            onChange={(event) => setRejectionReason(event.target.value)}
                            minLength={3}
                            maxLength={500}
                            rows={3}
                            required
                            placeholder="Jelaskan bagian bukti transfer yang perlu diperbaiki..."
                            className="w-full rounded-lg border border-red-200 bg-white p-2.5 text-xs text-slate-800 outline-none focus:border-red-400 focus:ring-2 focus:ring-red-100"
                        />
                        {actionError && (
                            <p role="alert" className="text-xs font-semibold text-red-700">{actionError}</p>
                        )}
                        <div className="flex flex-wrap justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => {
                                    setRejectingInstallmentId(null);
                                    setRejectionReason('');
                                    setActionError('');
                                }}
                                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                            >
                                Batal
                            </button>
                            <button
                                type="submit"
                                disabled={rejectionReason.trim().length < 3 || reviewingInstallmentId === installment.id}
                                className="rounded-lg bg-red-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
                            >
                                Kirim permintaan revisi
                            </button>
                        </div>
                    </form>
                )}
            </article>
        );
    };

    if (viewMode === 'actions') {
        return (
            <div className="min-w-0 space-y-5">
                        {canReview && (
                            <section id="admin-manual-package-change" className="min-w-0 scroll-mt-5 rounded-xl border border-amber-200 bg-amber-50/60 p-3 sm:p-4 space-y-3">
                                <div>
                                    <h4 className="text-xs font-extrabold text-[#06315b]">Ubah Paket Manual</h4>
                                    <p className="mt-1 text-[10px] text-slate-600">
                                        Hanya Super Admin dan Admin Keuangan. Perubahan ini mengganti invoice aktif dan menerbitkan satu invoice sebesar seluruh sisa tagihan.
                                    </p>
                                    <p className="mt-1 text-[10px] text-slate-600">Daftar tujuan dibatasi pada paket aktif yang eligible untuk kampus dan jurusan pendaftar.</p>
                                </div>
                                <form onSubmit={submitManualPackageChange} className="grid min-w-0 gap-3 sm:grid-cols-2">
                                    <label className="block text-xs font-semibold text-slate-700">
                                        Paket aktif tujuan
                                        <select
                                            value={manualPackageId}
                                            onChange={(event) => {
                                                setManualPackageId(event.target.value);
                                                setManualPackageError('');
                                            }}
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
                                            required
                                        >
                                            <option value="">Pilih paket tujuan</option>
                                            {activePackages.map((item) => (
                                                <option key={item.id} value={item.id}>{item.name} — {formatRupiah(item.estimated_net_amount_idr ?? item.base_price_idr)}</option>
                                            ))}
                                        </select>
                                    </label>
                                    <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs">
                                        <p className="font-bold text-slate-600">Preview saldo setelah perubahan</p>
                                        <p className="mt-1 text-slate-600">Sudah diverifikasi: <strong>{formatRupiah(paidAmount)}</strong></p>
                                        <p className="mt-1 text-slate-600">Harga paket baru: <strong>{formatRupiah(manualTargetTotal)}</strong></p>
                                        <p className="mt-1 font-extrabold text-[#06315b]">
                                            Sisa invoice baru: {formatRupiah(Math.max(0, manualTargetRemaining))}
                                        </p>
                                    </div>
                                    {pendingInstallments.length > 0 && (
                                        <p className="rounded-lg border border-amber-300 bg-white p-2 text-[11px] font-semibold text-amber-900 sm:col-span-2">
                                            Masih ada {pendingInstallments.length} cicilan pending. Review atau tolak seluruhnya sebelum mengubah paket.
                                        </p>
                                    )}
                                    {manualTargetPackage && manualTargetTotal < paidAmount && (
                                        <p className="rounded-lg border border-red-200 bg-red-50 p-2 text-[11px] font-semibold text-red-800 sm:col-span-2">
                                            Harga baru lebih rendah dari pembayaran. Kelebihan bayar harus ditangani melalui Refund D-04; invoice baru tidak akan diterbitkan.
                                        </p>
                                    )}
                                    {manualTargetPackage && manualTargetTotal === paidAmount && (
                                        <p className="rounded-lg border border-amber-300 bg-white p-2 text-[11px] font-semibold text-amber-900 sm:col-span-2">
                                            Harga baru tepat sama dengan pembayaran. Penyelesaian harus dilakukan manual tanpa menerbitkan invoice Rp0.
                                        </p>
                                    )}
                                    <label className="block text-xs font-semibold text-slate-700 sm:col-span-2">
                                        Alasan perubahan (wajib, minimal 3 karakter)
                                        <textarea
                                            value={manualPackageReason}
                                            onChange={(event) => setManualPackageReason(event.target.value)}
                                            minLength={3}
                                            maxLength={1000}
                                            required
                                            rows={2}
                                            placeholder="Tuliskan alasan perubahan paket dan persetujuan operasional."
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-xs"
                                        />
                                    </label>
                                    <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                                        <button
                                            type="submit"
                                            disabled={manualPackageBusy || manualPackageBlocked || manualPackageReason.trim().length < 3}
                                            className="rounded-lg bg-[#06315b] px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
                                        >
                                            {manualPackageBusy ? 'Mengubah paket...' : 'Ubah Paket & Terbitkan Invoice Sisa'}
                                        </button>
                                        {manualPackageError && <p role="alert" className="text-xs font-semibold text-red-700">{manualPackageError}</p>}
                                        {manualPackageMessage && <p role="status" className="text-xs font-semibold text-emerald-700">{manualPackageMessage}</p>}
                                    </div>
                                </form>
                            </section>
                        )}
                <div id="admin-refund-exception" className="min-w-0 scroll-mt-5">
                    <AdminRefundManagementPanel
                        adminRole={adminRole}
                        canManageRefund={canReview}
                        pendaftarId={pendaftarId}
                        order={order}
                        packages={activePackages}
                        onActiveRefundChange={onActiveRefundChange}
                        onPackageChanged={onPackageChanged}
                    />
                </div>
            </div>
        );
    }
    return (
        <>
            <section
                aria-label="Status & Verifikasi Cicilan Paket Keberangkatan"
                className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 space-y-4"
            >
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 className="text-sm font-extrabold text-[#06315b]">
                            Status &amp; Verifikasi Cicilan Paket Keberangkatan
                        </h3>
                        <p className="mt-1 text-[11px] text-slate-500">
                            Periksa bukti transfer sebelum mengambil keputusan.
                        </p>
                    </div>
                    {order && (
                        <span className={'rounded-full px-3 py-1 text-[10px] font-bold ' + (
                            isPaid ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                        )}>
                            {isPaid ? 'Lunas 100%' : 'Belum lunas'}
                        </span>
                    )}
                </div>

                {loading ? (
                    <div className="rounded-lg bg-slate-50 p-4 text-xs text-slate-500">
                        Memuat data pembayaran paket...
                    </div>
                ) : !order ? (
                    <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-xs text-slate-600">
                        Pendaftar belum memilih paket keberangkatan di Portal.
                    </div>
                ) : (
                    <>
                        <div className="rounded-xl bg-slate-50 p-3 sm:p-4">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div>
                                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Paket terpilih</p>
                                    <p className="mt-1 text-sm font-extrabold text-[#06315b]">{order.package_name}</p>
                                </div>
                                <div className="sm:text-right">
                                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Total biaya</p>
                                    <p className="mt-1 text-base font-black text-slate-900">{formatRupiah(totalAmount)}</p>
                                </div>
                            </div>

                            <div className="mt-4 grid grid-cols-2 gap-3">
                                <div className="rounded-lg border border-emerald-100 bg-white p-3">
                                    <p className="text-[10px] font-semibold text-slate-500">Sudah diverifikasi</p>
                                    <p className="mt-1 text-sm font-extrabold text-emerald-700">{formatRupiah(paidAmount)}</p>
                                </div>
                                <div className="rounded-lg border border-amber-100 bg-white p-3">
                                    <p className="text-[10px] font-semibold text-slate-500">Sisa pembayaran</p>
                                    <p className="mt-1 text-sm font-extrabold text-amber-800">{formatRupiah(remainingAmount)}</p>
                                </div>
                            </div>

                            <div className="mt-4">
                                <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px]">
                                    <span className="font-semibold text-slate-600">Progres pelunasan</span>
                                    <span className="font-extrabold text-[#06315b]">{paidPercent}%</span>
                                </div>
                                <div
                                    className="h-2.5 overflow-hidden rounded-full bg-slate-200"
                                    role="progressbar"
                                    aria-label="Progres pembayaran paket"
                                    aria-valuemin={0}
                                    aria-valuemax={100}
                                    aria-valuenow={paidPercent}
                                >
                                    <div
                                        className="h-full rounded-full bg-emerald-600 transition-all"
                                        style={{ width: paidPercent + '%' }}
                                    />
                                </div>
                            </div>
                        </div>



                        {canRead && (
                            <section className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 sm:p-4 space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <h4 className="text-xs font-extrabold text-[#06315b]">Exception batas pelunasan H-45</h4>
                                        <p className="mt-1 text-[10px] text-slate-600">
                                            Persetujuan hanya berlaku untuk tanggal keberangkatan final yang sedang terkonfirmasi.
                                        </p>
                                    </div>
                                    {h45ExceptionLoading && <span className="text-[10px] text-slate-500">Memuat status…</span>}
                                </div>

                                {h45Batch?.confirmed_departure_date ? (
                                    <p className="text-[11px] text-slate-700">
                                        Tanggal final batch: <strong>{h45Batch.confirmed_departure_date}</strong>
                                    </p>
                                ) : (
                                    <p className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
                                        Exception belum dapat diberikan karena order belum berada pada batch dengan tanggal final CONFIRMED.
                                    </p>
                                )}

                                {h45Exception && (
                                    <div className="rounded-lg border border-slate-200 bg-white p-3 text-[11px] text-slate-700 space-y-1">
                                        <p>
                                            Status: <strong>{h45Exception.status}</strong>
                                            {h45Exception.status === 'INVALIDATED_BY_DATE_CHANGE' && (
                                                <span className="ml-2 font-bold text-amber-700">Perlu tinjauan ulang — tanggal final berubah.</span>
                                            )}
                                        </p>
                                        <p>Terikat pada tanggal final: {h45Exception.bound_confirmed_departure_date}</p>
                                        <p>Berlaku sampai: {h45Exception.exception_due_date}</p>
                                        <p>Disetujui oleh: {h45Exception.approved_by_role || 'Role tidak tersedia'}</p>
                                        <p>Alasan: {h45Exception.reason}</p>
                                    </div>
                                )}

                                {canApproveH45Exception ? (
                                <form onSubmit={(event) => { event.preventDefault(); void submitH45Exception('APPROVE'); }} className="grid gap-3 sm:grid-cols-2">
                                    <label className="block text-xs font-semibold text-slate-700">
                                        Tanggal akhir exception (WIB)
                                        <input
                                            type="date"
                                            value={h45ExceptionDueDate}
                                            onChange={(event) => setH45ExceptionDueDate(event.target.value)}
                                            required
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
                                        />
                                    </label>
                                    <label className="block text-xs font-semibold text-slate-700 sm:col-span-2">
                                        Alasan persetujuan / pembaruan
                                        <textarea
                                            value={h45ExceptionReason}
                                            onChange={(event) => setH45ExceptionReason(event.target.value)}
                                            minLength={3}
                                            maxLength={1000}
                                            required
                                            rows={2}
                                            placeholder="Tuliskan alasan operasional dan tenggat penyesuaian pembayaran."
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-xs"
                                        />
                                    </label>
                                    <div className="flex flex-wrap gap-2 sm:col-span-2">
                                        <button
                                            type="submit"
                                            disabled={h45ExceptionBusy || h45ExceptionLoading || !h45Batch?.confirmed_departure_date}
                                            className="rounded-lg bg-indigo-700 px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
                                        >
                                            {h45ExceptionBusy ? 'Menyimpan…' : h45Exception ? 'Setujui / Perbarui Exception' : 'Setujui Exception'}
                                        </button>
                                        {h45Exception?.stored_status === 'ACTIVE' && (
                                            <button
                                                type="button"
                                                onClick={() => void submitH45Exception('REVOKE')}
                                                disabled={h45ExceptionBusy}
                                                className="rounded-lg border border-red-200 bg-white px-4 py-2 text-xs font-bold text-red-700 disabled:opacity-50"
                                            >
                                                Cabut Exception
                                            </button>
                                        )}
                                    </div>
                                </form>
                                ) : (
                                    <p className="text-[10px] text-slate-500">Akun ini tidak memiliki permission persetujuan exception H-45.</p>
                                )}
                                {h45ExceptionError && <p role="alert" className="text-xs font-semibold text-red-700">{h45ExceptionError}</p>}
                                {h45ExceptionMessage && <p role="status" className="text-xs font-semibold text-emerald-700">{h45ExceptionMessage}</p>}
                            </section>
                        )}

                        <div className="space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <h4 className="text-xs font-extrabold text-[#06315b]">
                                    Menunggu verifikasi
                                </h4>
                                <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-bold text-amber-900">
                                    {pendingInstallments.length} bukti
                                </span>
                            </div>

                            {pendingInstallments.length > 0 ? (
                                <div className="space-y-3">
                                    {pendingInstallments.map((installment) => renderInstallment(installment, true))}
                                </div>
                            ) : (
                                <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-xs text-slate-500">
                                    Tidak ada bukti pembayaran yang menunggu verifikasi.
                                </div>
                            )}
                        </div>

                        <details className="rounded-xl border border-slate-200">
                            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3 py-3 text-xs font-bold text-[#06315b]">
                                <span>Riwayat pembayaran</span>
                                <span className="text-[10px] font-semibold text-slate-500">
                                    {historyInstallments.length} transaksi · buka detail
                                </span>
                            </summary>
                            <div className="space-y-3 border-t border-slate-100 p-3">
                                {historyInstallments.length > 0 ? (
                                    historyInstallments.map((installment) => renderInstallment(installment, false))
                                ) : (
                                    <p className="text-xs text-slate-500">Belum ada pembayaran yang selesai diverifikasi atau ditolak.</p>
                                )}
                            </div>
                        </details>

                        {!canReview && (
                            <p className="text-[10px] text-slate-500">
                                Akun Anda hanya memiliki akses melihat. Keputusan pembayaran dilakukan oleh Super Admin atau Admin Keuangan.
                            </p>
                        )}
                    </>
                )}
            </section>

            {previewInstallment && (
                <div
                    className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/70 p-3 sm:p-6"
                    role="presentation"
                    onMouseDown={(event) => {
                        if (event.target === event.currentTarget) setPreviewInstallment(null);
                    }}
                >
                    <section
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="departure-receipt-preview-title"
                        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
                    >
                        <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
                            <div className="min-w-0">
                                <h3 id="departure-receipt-preview-title" className="text-sm font-extrabold text-[#06315b]">
                                    Bukti pembayaran · Cicilan ke-{previewInstallment.installment_no}
                                </h3>
                                <p className="mt-0.5 truncate text-[11px] text-slate-500">
                                    {previewInstallment.original_filename || 'Bukti transfer'}
                                </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                                {previewInstallment.receipt_url && (
                                    <a
                                        href={previewInstallment.receipt_url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="rounded-lg border border-slate-300 px-3 py-2 text-[11px] font-bold text-[#06315b] hover:bg-slate-50"
                                    >
                                        Buka tab baru
                                    </a>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setPreviewInstallment(null)}
                                    aria-label="Tutup preview bukti"
                                    className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-200"
                                >
                                    Tutup
                                </button>
                            </div>
                        </header>

                        <div className="min-h-[300px] flex-1 overflow-auto bg-slate-100 p-2 sm:p-4">
                            {getFileKind(previewInstallment.original_filename) === 'pdf' ? (
                                <iframe
                                    title="Preview bukti transfer PDF"
                                    src={previewInstallment.receipt_url}
                                    className="h-[70vh] min-h-[420px] w-full rounded-lg border border-slate-300 bg-white"
                                />
                            ) : getFileKind(previewInstallment.original_filename) === 'image' ? (
                                <div className="flex min-h-[300px] items-center justify-center">
                                    {/* Signed private Storage URLs are previewed directly; no public image host is configured. */}
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img
                                        src={previewInstallment.receipt_url}
                                        alt={'Bukti pembayaran cicilan ke-' + previewInstallment.installment_no}
                                        className="max-h-[70vh] max-w-full rounded-lg object-contain shadow"
                                    />
                                </div>
                            ) : (
                                <div className="flex min-h-[300px] flex-col items-center justify-center gap-2 rounded-lg bg-white p-6 text-center">
                                    <p className="text-sm font-bold text-slate-700">Preview tidak tersedia untuk format file ini.</p>
                                    <a
                                        href={previewInstallment.receipt_url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="text-xs font-bold text-blue-700 underline"
                                    >
                                        Buka bukti di tab baru
                                    </a>
                                </div>
                            )}
                        </div>
                    </section>
                </div>
            )}
        </>
    );
}
