'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import BusinessEventNotificationStatus from './BusinessEventNotificationStatus';

const ALLOWED_ROLES = new Set(['Super Admin', 'Admin Keuangan']);
const ACTIVE_STATUSES = new Set(['REQUESTED', 'APPROVED']);
const STATUS_LABELS = {
    REQUESTED: 'DIAJUKAN',
    APPROVED: 'DISETUJUI',
    TRANSFERRED: 'TRANSFER SELESAI',
    REJECTED: 'DITOLAK',
    CANCELLED: 'DIBATALKAN'
};

function formatRupiah(value) {
    return new Intl.NumberFormat('id-ID', {
        style: 'currency', currency: 'IDR', maximumFractionDigits: 0
    }).format(Number(value) || 0);
}

function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short'
    }).format(date) + ' WIB';
}

function evidenceKey(refundId, type) {
    return refundId + ':' + type;
}

export default function AdminRefundManagementPanel({
    adminRole, pendaftarId, order, packages = [], onActiveRefundChange, onPackageChanged, canManageRefund = false
}) {
    const [refunds, setRefunds] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadFailed, setLoadFailed] = useState(false);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [refundType, setRefundType] = useState('FULL_PACKAGE');
    const [exceptionCategory, setExceptionCategory] = useState('KDJ_ERROR');
    const [targetPackageId, setTargetPackageId] = useState('');
    const [requestReason, setRequestReason] = useState('');
    const [deductionAmount, setDeductionAmount] = useState('0');
    const [deductionReason, setDeductionReason] = useState('');
    const [decisionRefundId, setDecisionRefundId] = useState('');
    const [decisionReason, setDecisionReason] = useState('');
    const [evidenceFiles, setEvidenceFiles] = useState({});
    const [preview, setPreview] = useState(null);
    const canManage = adminRole === 'Super Admin' || (ALLOWED_ROLES.has(adminRole) && canManageRefund === true);

    const refresh = useCallback(async () => {
        if (!pendaftarId) return;
        try {
            const response = await fetch(
                '/api/admin/refunds?pendaftar_id=' + encodeURIComponent(pendaftarId),
                { cache: 'no-store' }
            );
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || 'Daftar refund gagal dimuat.');
            }
            const rows = Array.isArray(result.refunds) ? result.refunds : [];
            setError('');
            setRefunds(rows);
            setLoadFailed(false);
            onActiveRefundChange?.(rows.some((item) => ACTIVE_STATUSES.has(item.status)));
        } catch (loadError) {
            setLoadFailed(true);
            onActiveRefundChange?.(true);
            setError(loadError?.message || 'Daftar refund gagal dimuat.');
        } finally {
            setLoading(false);
        }
    }, [pendaftarId, onActiveRefundChange]);

    useEffect(() => {
        let active = true;
        fetch('/api/admin/refunds?pendaftar_id=' + encodeURIComponent(pendaftarId || ''), { cache: 'no-store' })
            .then(async (response) => {
                const result = await response.json().catch(() => null);
                if (!response.ok || result?.success !== true) {
                    throw new Error(result?.message || 'Daftar refund gagal dimuat.');
                }
                return result;
            })
            .then((result) => {
                if (!active) return;
                const rows = Array.isArray(result.refunds) ? result.refunds : [];
                setRefunds(rows);
                setLoadFailed(false);
                setError('');
                onActiveRefundChange?.(rows.some((item) => ACTIVE_STATUSES.has(item.status)));
            })
            .catch((loadError) => {
                if (!active) return;
                setLoadFailed(true);
                onActiveRefundChange?.(true);
                setError(loadError?.message || 'Daftar refund gagal dimuat.');
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => {
            active = false;
        };
    }, [pendaftarId, onActiveRefundChange]);

    const paidAmount = Number(order?.paid_amount_idr) || 0;
    const eligibleTargets = useMemo(() => (Array.isArray(packages) ? packages : [])
        .map((item) => ({
            ...item,
            netAmount: Number(item.estimated_net_amount_idr ?? item.base_price_idr) || 0
        }))
        .filter((item) => item.id !== order?.package_id && item.netAmount > 0 && item.netAmount < paidAmount),
    [packages, order?.package_id, paidAmount]);
    const selectedTarget = eligibleTargets.find((item) => item.id === targetPackageId) || null;
    const grossAmount = refundType === 'FULL_PACKAGE'
        ? paidAmount
        : selectedTarget ? paidAmount - selectedTarget.netAmount : 0;
    const deduction = Number(deductionAmount || 0);
    const netAmount = grossAmount - deduction;
    const hasActiveRefund = refunds.some((item) => ACTIVE_STATUSES.has(item.status));
    const activeRefund = refunds.find((item) => ACTIVE_STATUSES.has(item.status)) || null;

    const createRefund = async (event) => {
        event.preventDefault();
        setError('');
        setNotice('');
        if (order?.order_lifecycle_status !== 'ACTIVE' || !order?.id) {
            setError('Hanya order ACTIVE yang dapat diajukan refund.');
            return;
        }
        if (loading || loadFailed || hasActiveRefund) {
            setError('Status refund belum dapat diverifikasi atau masih ada refund REQUESTED/APPROVED. Pengajuan baru dikunci.');
            return;
        }
        if (!['KDJ_ERROR', 'APPROVED_EXCEPTION'].includes(exceptionCategory) || requestReason.trim().length < 3) {
            setError('Kategori pengecualian wajib dipilih dan alasan minimal 3 karakter.');
            return;
        }
        if (!Number.isSafeInteger(deduction) || deduction < 0 || (deduction > 0 && deductionReason.trim().length < 3)) {
            setError('Nominal potongan harus valid; alasan potongan wajib minimal 3 karakter bila potongan di atas Rp0.');
            return;
        }
        if (grossAmount <= 0 || netAmount <= 0) {
            setError('Nominal bersih refund harus lebih dari Rp0. Periksa paket tujuan dan potongan.');
            return;
        }
        setBusy('create');
        try {
            const response = await fetch('/api/admin/refunds', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    order_id: order.id,
                    refund_type: refundType,
                    exception_category: exceptionCategory,
                    target_package_id: refundType === 'PACKAGE_PRICE_DIFFERENCE' ? targetPackageId : null,
                    deduction_amount_idr: deduction,
                    deduction_reason: deduction > 0 ? deductionReason.trim() : null,
                    request_reason: requestReason.trim(),
                    idempotency_key: globalThis.crypto?.randomUUID?.() || ('refund-' + Date.now() + '-' + Math.random().toString(16).slice(2))
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || result?.code || 'Pengajuan refund ditolak oleh server.');
            }
            setNotice('Refund pengecualian berhasil dicatat.');
            setRequestReason('');
            setDeductionAmount('0');
            setDeductionReason('');
            setTargetPackageId('');
            await refresh();
        } catch (requestError) {
            setError(requestError?.message || 'Pengajuan refund gagal.');
        } finally {
            setBusy('');
        }
    };

    const decideRefund = async (refund, action) => {
        if (!canManage) return;
        const reason = decisionReason.trim();
        if (reason.length < 3) {
            setDecisionRefundId(refund.id);
            setError('Alasan keputusan wajib diisi minimal 3 karakter untuk Approve, Reject, maupun Cancel.');
            return;
        }
        if (action === 'APPROVE' && Number(refund.deduction_amount_idr) > 0 && !refund.deduction_evidence_available) {
            setError('Bukti potongan wajib diunggah sebelum refund dapat disetujui.');
            return;
        }
        setBusy('decision:' + refund.id);
        setError('');
        setNotice('');
        try {
            const response = await fetch('/api/admin/refunds/' + refund.id + '/decision', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, decision_reason: reason })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || result?.code || 'Keputusan refund ditolak server.');
            }
            setNotice('Keputusan ' + action + ' berhasil disimpan.');
            setDecisionReason('');
            setDecisionRefundId('');
            await refresh();
        } catch (decisionError) {
            setError(decisionError?.message || 'Keputusan refund gagal.');
        } finally {
            setBusy('');
        }
    };

    const uploadEvidence = async (refund, type) => {
        if (!canManage) return;
        const key = evidenceKey(refund.id, type);
        const file = evidenceFiles[key];
        if (!file) {
            setError('Pilih file bukti ' + (type === 'DEDUCTION' ? 'potongan' : 'transfer') + ' terlebih dahulu.');
            return;
        }
        const form = new FormData();
        form.append('type', type);
        form.append('file', file);
        setBusy('upload:' + key);
        setError('');
        setNotice('');
        try {
            const response = await fetch('/api/admin/refunds/' + refund.id + '/evidence', {
                method: 'POST', body: form
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || result?.code || 'Bukti refund gagal diunggah.');
            }
            setEvidenceFiles((current) => {
                const next = { ...current };
                delete next[key];
                return next;
            });
            setNotice('Bukti ' + (type === 'DEDUCTION' ? 'potongan' : 'transfer') + ' berhasil diunggah.');
            await refresh();
        } catch (uploadError) {
            setError(uploadError?.message || 'Bukti refund gagal diunggah.');
        } finally {
            setBusy('');
        }
    };

    const openEvidence = async (refund, type) => {
        if (!canManage) return;
        setBusy('preview:' + refund.id + ':' + type);
        setError('');
        try {
            const response = await fetch(
                '/api/admin/refunds/' + refund.id + '/evidence?type=' + encodeURIComponent(type),
                { cache: 'no-store' }
            );
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true || !result?.evidence?.signed_url) {
                throw new Error(result?.message || result?.code || 'Bukti refund tidak dapat dibuka.');
            }
            const deductionEvidence = type === 'DEDUCTION';
            setPreview({
                url: result.evidence.signed_url,
                mime: deductionEvidence ? refund.deduction_evidence_mime : refund.transfer_proof_mime,
                filename: deductionEvidence ? refund.deduction_evidence_filename : refund.transfer_proof_filename,
                title: deductionEvidence ? 'Bukti potongan' : 'Bukti transfer refund'
            });
        } catch (previewError) {
            setError(previewError?.message || 'Bukti refund tidak dapat dibuka.');
        } finally {
            setBusy('');
        }
    };

    const completeTransfer = async (refund) => {
        if (!canManage) return;
        if (!refund.transfer_proof_available) {
            setError('Bukti transfer wajib diunggah sebelum transfer diselesaikan.');
            return;
        }
        setBusy('transfer:' + refund.id);
        setError('');
        setNotice('');
        try {
            const response = await fetch('/api/admin/refunds/' + refund.id + '/transfer', { method: 'POST' });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || result?.code || 'Penyelesaian transfer ditolak server.');
            }
            setNotice('Transfer refund berhasil diselesaikan dan histori dokumen diperbarui.');
            await refresh();
            try {
                await onPackageChanged?.();
            } catch (refreshError) {
                setError('Transfer berhasil, tetapi tampilan order/dokumen belum berhasil diperbarui: ' + (refreshError?.message || 'silakan muat ulang data.'));
            }
        } catch (transferError) {
            setError(transferError?.message || 'Transfer refund gagal diselesaikan.');
        } finally {
            setBusy('');
        }
    };

    if (!ALLOWED_ROLES.has(adminRole)) return null;

    const lifecycleStatus = order?.order_lifecycle_status
        || (refunds.some((item) => item.order_lifecycle_status === 'CANCELLED') ? 'CANCELLED' : '—');

    return (
        <>
            <section className="min-w-0 rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm sm:p-5 space-y-4">
                <header className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                        <h3 className="text-sm font-extrabold text-[#06315b]">Pengelolaan Refund Pengecualian</h3>
                        <p className="mt-1 text-[11px] text-slate-600">
                            Keputusan tunggal oleh Super Admin atau Admin Keuangan; seluruh bukti disimpan pada arsip privat.
                        </p>
                    </div>
                    <span className={'rounded-full px-3 py-1 text-[10px] font-black ' + (
                        lifecycleStatus === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800'
                            : lifecycleStatus === 'CANCELLED' ? 'bg-slate-200 text-slate-700' : 'bg-slate-100 text-slate-600'
                    )}>
                        Order: {lifecycleStatus}
                    </span>
                </header>

                <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-[11px] font-bold leading-relaxed text-amber-950">
                    Biaya pendaftaran Rp2.000.000 dan nilai net pembayaran pendaftaran bersifat NON_REFUNDABLE. Refund hanya untuk pengecualian tertentu; keputusan dan transfer dikelola Admin.
                </p>

                {hasActiveRefund && (
                    <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-800">
                        <p className="font-extrabold">REFUND AKTIF — CICILAN &amp; GANTI PAKET TERKUNCI</p>
                        <p className="mt-1">
                            Refund {activeRefund.status} sedang diproses. Pengajuan cicilan dan perubahan paket harus menunggu refund selesai atau dibatalkan.
                        </p>
                    </div>
                )}

                {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">{error}</p>}
                {notice && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">{notice}</p>}

                <section className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                        <h4 className="text-xs font-extrabold text-[#06315b]">Riwayat Refund pendaftar / order</h4>
                        <button type="button" onClick={() => {
                            setLoading(true);
                            void refresh();
                        }} disabled={loading || Boolean(busy)}
                            className="rounded-lg border border-slate-300 px-3 py-1.5 text-[10px] font-bold text-slate-700 disabled:opacity-50">
                            {loading ? 'Memuat…' : 'Perbarui'}
                        </button>
                    </div>
                    {loading && refunds.length === 0 ? (
                        <p className="text-xs text-slate-500">Memuat riwayat refund…</p>
                    ) : refunds.length === 0 ? (
                        <p className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3 text-xs text-slate-500">Belum ada riwayat refund.</p>
                    ) : (
                        <div className="space-y-3">
                            {refunds.map((refund) => {
                                const deductionKey = evidenceKey(refund.id, 'DEDUCTION');
                                const transferKey = evidenceKey(refund.id, 'TRANSFER');
                                const currentDecisionReason = decisionRefundId === refund.id ? decisionReason : '';
                                return (
                                    <article key={refund.id} className="rounded-xl border border-slate-200 p-3 space-y-3">
                                        <div className="flex flex-wrap items-start justify-between gap-2">
                                            <div>
                                                <p className="text-xs font-extrabold text-[#06315b]">
                                                    {refund.refund_type === 'FULL_PACKAGE' ? 'FULL PACKAGE' : 'PACKAGE PRICE DIFFERENCE'}
                                                    {' · '}{refund.exception_category}
                                                </p>
                                                <p className="mt-1 text-[10px] text-slate-500">
                                                    Order {refund.order_lifecycle_status || '—'} · {formatDate(refund.requested_at)}
                                                </p>
                                            </div>
                                            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-[9px] font-black text-slate-700">
                                                {STATUS_LABELS[refund.status] || refund.status}
                                            </span>
                                        </div>
                                        <div className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-3">
                                            <p>Gross: <strong>{formatRupiah(refund.gross_amount_idr)}</strong></p>
                                            <p>Potongan: <strong>{formatRupiah(refund.deduction_amount_idr)}</strong></p>
                                            <p>Bersih: <strong className="text-emerald-700">{formatRupiah(refund.net_amount_idr)}</strong></p>
                                        </div>
                                        <p className="text-[11px] text-slate-700">Alasan pengajuan: {refund.request_reason}</p>
                                        {refund.deduction_reason && <p className="text-[11px] text-slate-700">Alasan potongan: {refund.deduction_reason}</p>}
                                        {refund.decision_reason && <p className="text-[11px] text-slate-700">Alasan keputusan: {refund.decision_reason}</p>}
                                        {refund.target_package_name && <p className="text-[11px] text-slate-700">Paket tujuan: {refund.target_package_name}</p>}
                                        <div className="grid gap-2 sm:grid-cols-2">
                                            {Number(refund.deduction_amount_idr) > 0 && (
                                                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 space-y-2">
                                                    <p className="text-[10px] font-bold text-slate-700">Bukti potongan {refund.deduction_evidence_available ? 'tersedia' : 'belum diunggah'}</p>
                                                    {canManage && refund.deduction_evidence_available ? (
                                                        <button type="button" onClick={() => void openEvidence(refund, 'DEDUCTION')}
                                                            disabled={Boolean(busy)}
                                                            className="text-[10px] font-bold text-blue-700 underline disabled:opacity-50">
                                                            Lihat / Preview bukti potongan
                                                        </button>
                                                    ) : canManage && refund.status === 'REQUESTED' ? (
                                                        <>
                                                            <input type="file" accept="application/pdf,image/jpeg,image/png"
                                                                onChange={(event) => setEvidenceFiles((current) => ({ ...current, [deductionKey]: event.target.files?.[0] || null }))}
                                                                className="block w-full text-[10px]" />
                                                            <button type="button" onClick={() => void uploadEvidence(refund, 'DEDUCTION')}
                                                                disabled={!evidenceFiles[deductionKey] || Boolean(busy)}
                                                                className="rounded-lg bg-indigo-700 px-3 py-1.5 text-[10px] font-bold text-white disabled:opacity-50">
                                                                {busy === 'upload:' + deductionKey ? 'Mengunggah…' : 'Unggah Bukti Potongan'}
                                                            </button>
                                                        </>
                                                    ) : null}
                                                </div>
                                            )}
                                            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 space-y-2">
                                                <p className="text-[10px] font-bold text-slate-700">Bukti transfer {refund.transfer_proof_available ? 'tersedia' : 'belum diunggah'}</p>
                                                {canManage && refund.transfer_proof_available ? (
                                                    <button type="button" onClick={() => void openEvidence(refund, 'TRANSFER')}
                                                        disabled={Boolean(busy)}
                                                        className="text-[10px] font-bold text-blue-700 underline disabled:opacity-50">
                                                        Lihat / Preview bukti transfer
                                                    </button>
                                                ) : canManage && refund.status === 'APPROVED' ? (
                                                    <>
                                                        <input type="file" accept="application/pdf,image/jpeg,image/png"
                                                            onChange={(event) => setEvidenceFiles((current) => ({ ...current, [transferKey]: event.target.files?.[0] || null }))}
                                                            className="block w-full text-[10px]" />
                                                        <button type="button" onClick={() => void uploadEvidence(refund, 'TRANSFER')}
                                                            disabled={!evidenceFiles[transferKey] || Boolean(busy)}
                                                            className="rounded-lg bg-indigo-700 px-3 py-1.5 text-[10px] font-bold text-white disabled:opacity-50">
                                                            {busy === 'upload:' + transferKey ? 'Mengunggah…' : 'Unggah Bukti Transfer'}
                                                        </button>
                                                    </>
                                                ) : null}
                                            </div>
                                        </div>

                                        {canManage && ['REQUESTED', 'APPROVED'].includes(refund.status) && (
                                            <div className="space-y-2 border-t border-slate-100 pt-3">
                                                <label className="block text-[10px] font-semibold text-slate-700">
                                                    Alasan keputusan (wajib minimal 3 karakter)
                                                    <textarea value={currentDecisionReason}
                                                        onFocus={() => setDecisionRefundId(refund.id)}
                                                        onChange={(event) => {
                                                            setDecisionRefundId(refund.id);
                                                            setDecisionReason(event.target.value);
                                                        }}
                                                        minLength={3} maxLength={1000} rows={2}
                                                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-xs"
                                                        placeholder="Tuliskan alasan keputusan atau pembatalan." />
                                                </label>
                                                <div className="flex flex-wrap gap-2">
                                                    {refund.status === 'REQUESTED' && (
                                                        <>
                                                            <button type="button" onClick={() => void decideRefund(refund, 'APPROVE')}
                                                                disabled={Boolean(busy) || currentDecisionReason.trim().length < 3
                                                                    || (Number(refund.deduction_amount_idr) > 0 && !refund.deduction_evidence_available)}
                                                                className="rounded-lg bg-emerald-700 px-3 py-2 text-[10px] font-bold text-white disabled:opacity-50">
                                                                {busy === 'decision:' + refund.id ? 'Memproses…' : 'Approve'}
                                                            </button>
                                                            <button type="button" onClick={() => void decideRefund(refund, 'REJECT')}
                                                                disabled={Boolean(busy) || currentDecisionReason.trim().length < 3}
                                                                className="rounded-lg border border-red-200 bg-white px-3 py-2 text-[10px] font-bold text-red-700 disabled:opacity-50">
                                                                Reject
                                                            </button>
                                                        </>
                                                    )}
                                                    <button type="button" onClick={() => void decideRefund(refund, 'CANCEL')}
                                                        disabled={Boolean(busy) || currentDecisionReason.trim().length < 3}
                                                        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-[10px] font-bold text-slate-700 disabled:opacity-50">
                                                        Cancel
                                                    </button>
                                                    {refund.status === 'APPROVED' && (
                                                        <button type="button" onClick={() => void completeTransfer(refund)}
                                                            disabled={Boolean(busy) || !refund.transfer_proof_available}
                                                            className="rounded-lg bg-[#06315b] px-3 py-2 text-[10px] font-bold text-white disabled:opacity-50">
                                                            {busy === 'transfer:' + refund.id ? 'Menyelesaikan…' : 'Selesaikan Transfer'}
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </article>
                                );
                            })}
                        </div>
                    )}
                </section>

                {order?.order_lifecycle_status === 'ACTIVE' ? (
                    <form onSubmit={createRefund} className="space-y-3 border-t border-slate-200 pt-4">
                        <h4 className="text-xs font-extrabold text-[#06315b]">Input Refund Pengecualian</h4>
                        {loading || loadFailed ? (
                            <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                                Status refund belum dapat diverifikasi. Form pengajuan refund tetap dikunci sampai data berhasil dimuat.
                            </p>
                        ) : hasActiveRefund ? (
                            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                                Form pengajuan baru dikunci selama refund berstatus REQUESTED atau APPROVED.
                            </p>
                        ) : (
                            <>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <label className="block text-[11px] font-semibold text-slate-700">
                                        Jenis refund
                                        <select value={refundType} onChange={(event) => {
                                            setRefundType(event.target.value);
                                            setTargetPackageId('');
                                            setError('');
                                        }} className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-xs">
                                            <option value="FULL_PACKAGE">FULL_PACKAGE</option>
                                            <option value="PACKAGE_PRICE_DIFFERENCE">PACKAGE_PRICE_DIFFERENCE</option>
                                        </select>
                                    </label>
                                    <label className="block text-[11px] font-semibold text-slate-700">
                                        Kategori pengecualian (wajib)
                                        <select value={exceptionCategory} onChange={(event) => setExceptionCategory(event.target.value)}
                                            required className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-xs">
                                            <option value="KDJ_ERROR">KDJ_ERROR</option>
                                            <option value="APPROVED_EXCEPTION">APPROVED_EXCEPTION</option>
                                        </select>
                                    </label>
                                </div>
                                {refundType === 'PACKAGE_PRICE_DIFFERENCE' && (
                                    <label className="block text-[11px] font-semibold text-slate-700">
                                        Paket tujuan eligible dan lebih murah daripada pembayaran terverifikasi
                                        <select value={targetPackageId} onChange={(event) => setTargetPackageId(event.target.value)}
                                            required className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-xs">
                                            <option value="">Pilih paket tujuan</option>
                                            {eligibleTargets.map((item) => (
                                                <option key={item.id} value={item.id}>{item.name} — {formatRupiah(item.netAmount)}</option>
                                            ))}
                                        </select>
                                        {eligibleTargets.length === 0 && (
                                            <span className="mt-1 block font-normal text-amber-800">Tidak ada paket eligible yang lebih murah dari total pembayaran terverifikasi.</span>
                                        )}
                                    </label>
                                )}
                                <label className="block text-[11px] font-semibold text-slate-700">
                                    Alasan pengajuan (wajib, minimal 3 karakter)
                                    <textarea value={requestReason} onChange={(event) => setRequestReason(event.target.value)}
                                        minLength={3} maxLength={1000} required rows={2}
                                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-xs"
                                        placeholder="Tuliskan alasan pengecualian refund." />
                                </label>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <label className="block text-[11px] font-semibold text-slate-700">
                                        Potongan (opsional, Rp)
                                        <input type="number" min={0} step={1} value={deductionAmount}
                                            onChange={(event) => setDeductionAmount(event.target.value)}
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-xs" />
                                    </label>
                                    {deduction > 0 && (
                                        <label className="block text-[11px] font-semibold text-slate-700">
                                            Alasan potongan (wajib, minimal 3 karakter)
                                            <textarea value={deductionReason} onChange={(event) => setDeductionReason(event.target.value)}
                                                minLength={3} maxLength={1000} required rows={2}
                                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-xs" />
                                        </label>
                                    )}
                                </div>
                                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                                    <p className="font-bold text-slate-700">Preview nominal</p>
                                    <div className="mt-2 grid gap-1 sm:grid-cols-3">
                                        <p>Gross: <strong>{formatRupiah(grossAmount)}</strong></p>
                                        <p>Potongan: <strong>{formatRupiah(deduction)}</strong></p>
                                        <p>Bersih: <strong className={netAmount > 0 ? 'text-emerald-700' : 'text-red-700'}>{formatRupiah(netAmount)}</strong></p>
                                    </div>
                                    <p className="mt-1 font-extrabold text-[#06315b]">{formatRupiah(grossAmount)} − {formatRupiah(deduction)} = {formatRupiah(netAmount)}</p>
                                    {netAmount <= 0 && <p role="alert" className="mt-1 font-semibold text-red-700">Nominal bersih harus lebih dari Rp0. Pengajuan tidak dapat dikirim.</p>}
                                </div>
                                <button type="submit" disabled={Boolean(busy) || requestReason.trim().length < 3
                                    || !['KDJ_ERROR', 'APPROVED_EXCEPTION'].includes(exceptionCategory)
                                    || (refundType === 'PACKAGE_PRICE_DIFFERENCE' && !selectedTarget)
                                    || !Number.isSafeInteger(deduction) || deduction < 0
                                    || (deduction > 0 && deductionReason.trim().length < 3)
                                    || grossAmount <= 0 || netAmount <= 0}
                                    className="rounded-lg bg-indigo-700 px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50">
                                    {busy === 'create' ? 'Menyimpan…' : 'Catat Pengajuan Refund'}
                                </button>
                            </>
                        )}
                    </form>
                ) : (
                    <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                        Order tidak berstatus ACTIVE. Form refund baru tidak tersedia; riwayat order dan refund tetap dapat ditinjau.
                    </p>
                )}
            </section>

            {ALLOWED_ROLES.has(adminRole) && (
                <BusinessEventNotificationStatus pendaftarId={pendaftarId} eventDomain="REFUND" />
            )}

            {preview && (
                <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/70 p-3 sm:p-6"
                    role="presentation" onMouseDown={(event) => {
                        if (event.target === event.currentTarget) setPreview(null);
                    }}>
                    <section role="dialog" aria-modal="true" aria-labelledby="refund-evidence-title"
                        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
                        <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
                            <div>
                                <h3 id="refund-evidence-title" className="text-sm font-extrabold text-[#06315b]">{preview.title}</h3>
                                <p className="text-[10px] text-slate-500">{preview.filename || 'Dokumen bukti refund'}</p>
                            </div>
                            <div className="flex gap-2">
                                <a href={preview.url} target="_blank" rel="noreferrer"
                                    className="rounded-lg border border-slate-300 px-3 py-2 text-[10px] font-bold text-[#06315b]">Buka tab baru</a>
                                <button type="button" onClick={() => setPreview(null)}
                                    className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700">Tutup</button>
                            </div>
                        </header>
                        <div className="min-h-[300px] flex-1 overflow-auto bg-slate-100 p-3">
                            {String(preview.mime || '').startsWith('image/') ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={preview.url} alt={preview.title} className="mx-auto max-h-[75vh] max-w-full object-contain" />
                            ) : (
                                <iframe title={preview.title} src={preview.url} className="h-[75vh] w-full rounded-lg border bg-white" />
                            )}
                        </div>
                    </section>
                </div>
            )}
        </>
    );
}
