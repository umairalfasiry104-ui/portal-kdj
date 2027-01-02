'use client';

import { useCallback, useEffect, useState } from 'react';

function formatRupiah(value) {
    return new Intl.NumberFormat('id-ID', {
        style: 'currency',
        currency: 'IDR',
        maximumFractionDigits: 0
    }).format(Number(value) || 0);
}

function formatDate(value) {
    if (!value) return '?';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '?';
    return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        dateStyle: 'medium',
        timeStyle: 'short'
    }).format(date) + ' WIB';
}

const DELIVERY_LABEL = {
    PENDING: 'MENUNGGU ANTREAN',
    PROCESSING: 'SEDANG DIKIRIM',
    SENT: 'TERKIRIM',
    FAILED: 'GAGAL',
    UNKNOWN: 'PERLU PEMERIKSAAN'
};

const PROCESSING_REASON_LABELS = Object.freeze({
    ARTIFACT_CHECKSUM_MISMATCH: 'PDF tidak lolos pemeriksaan integritas.',
    DOCUMENT_NOT_DELIVERABLE: 'Dokumen belum memenuhi syarat pengiriman.',
    SUPERSEDED_DOCUMENT: 'Dokumen ini sudah digantikan dokumen yang lebih baru.',
    OUTBOX_FAILED: 'Antrean pengiriman mengalami kendala.',
    SMTP_SEND_FAILED: 'Pengiriman email mengalami kendala.',
    DELIVERY_OUTCOME_UNKNOWN: 'Status akhir pengiriman belum dapat dipastikan.',
    FINANCIAL_DOCUMENT_NOT_FOUND: 'Dokumen keuangan tidak ditemukan.',
    DOCUMENT_NOT_RENDERABLE: 'Dokumen belum memenuhi syarat untuk disiapkan.',
    RECIPIENT_EMAIL_MISSING: 'Email pendaftar belum ditautkan.',
    DRY_RUN_ONLY: 'Pratinjau selesai; email belum dikirim.'
});

function processingReasonLabel(value) {
    const code = String(value || '').trim().toUpperCase();
    return PROCESSING_REASON_LABELS[code] || 'Belum dapat diproses. Periksa Detail Teknis & Aturan.';
}

export default function AdminFinancialDocumentsPanel({
    pendaftarId,
    documents = [],
    loading = false,
    adminRole = '',
    adminPermissions = []
}) {
    const [refreshedItems, setRefreshedItems] = useState(null);
    const items = refreshedItems ?? documents;
    const canResendDelivery = adminRole === 'Super Admin' || adminPermissions.includes('dokumen.financial.resend');
    const [busyOutboxId, setBusyOutboxId] = useState('');
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');
    const [preRenderOverview, setPreRenderOverview] = useState(null);
    const [preRenderLoading, setPreRenderLoading] = useState(adminRole === 'Super Admin');
    const [preRenderBusy, setPreRenderBusy] = useState(false);
    const [preRenderError, setPreRenderError] = useState('');
    const [preRenderResults, setPreRenderResults] = useState([]);
    const [emailDispatchOverview, setEmailDispatchOverview] = useState(null);
    const [emailDispatchLoading, setEmailDispatchLoading] = useState(adminRole === 'Super Admin');
    const [emailDispatchBusy, setEmailDispatchBusy] = useState('');
    const [emailDispatchError, setEmailDispatchError] = useState('');
    const [emailDispatchResults, setEmailDispatchResults] = useState([]);
    const [emailConfirmMode, setEmailConfirmMode] = useState('');

    const refreshPreRenderOverview = async () => {
        const response = await fetch('/api/admin/financial-documents/prerender', {
            cache: 'no-store'
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.success !== true) {
            throw new Error(result?.message || 'Ringkasan pre-render PDF gagal dimuat.');
        }
        setPreRenderOverview(result);
        return result;
    };

    useEffect(() => {
        if (adminRole !== 'Super Admin') return undefined;
        let active = true;
        fetch('/api/admin/financial-documents/prerender', { cache: 'no-store' })
            .then(async (response) => {
                const result = await response.json().catch(() => null);
                if (!response.ok || result?.success !== true) {
                    throw new Error(result?.message || 'Ringkasan pre-render PDF gagal dimuat.');
                }
                if (active) setPreRenderOverview(result);
            })
            .catch((loadError) => {
                if (active) setPreRenderError(loadError?.message || 'Ringkasan pre-render PDF gagal dimuat.');
            })
            .finally(() => {
                if (active) setPreRenderLoading(false);
            });
        return () => {
            active = false;
        };
    }, [adminRole]);

    const runPreRenderBatch = async () => {
        setPreRenderBusy(true);
        setPreRenderError('');
        setPreRenderResults([]);
        try {
            const response = await fetch('/api/admin/financial-documents/prerender', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ limit: 5 })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || 'Batch pre-render PDF gagal diproses.');
            }
            setPreRenderResults(Array.isArray(result.results) ? result.results : []);
            await refreshPreRenderOverview();
        } catch (renderError) {
            setPreRenderError(renderError?.message || 'Batch pre-render PDF gagal diproses.');
        } finally {
            setPreRenderBusy(false);
        }
    };

    const refreshEmailDispatchOverview = async () => {
        const response = await fetch('/api/admin/financial-documents/dispatch-email', { cache: 'no-store' });
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.success !== true) {
            throw new Error(result?.message || 'Ringkasan dispatcher email gagal dimuat.');
        }
        setEmailDispatchOverview(result);
        return result;
    };

    useEffect(() => {
        if (adminRole !== 'Super Admin') return undefined;
        let active = true;
        fetch('/api/admin/financial-documents/dispatch-email', { cache: 'no-store' })
            .then(async (response) => {
                const result = await response.json().catch(() => null);
                if (!response.ok || result?.success !== true) {
                    throw new Error(result?.message || 'Ringkasan dispatcher email gagal dimuat.');
                }
                if (active) setEmailDispatchOverview(result);
            })
            .catch((loadError) => {
                if (active) setEmailDispatchError(loadError?.message || 'Ringkasan dispatcher email gagal dimuat.');
            })
            .finally(() => {
                if (active) setEmailDispatchLoading(false);
            });
        return () => { active = false; };
    }, [adminRole]);

    const runEmailDryRun = async () => {
        setEmailDispatchBusy('dry-run');
        setEmailDispatchError('');
        setEmailDispatchResults([]);
        try {
            const response = await fetch('/api/admin/financial-documents/dispatch-email', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ limit: 5, dry_run: true })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || 'Pratinjau email gagal diproses.');
            }
            setEmailDispatchResults(Array.isArray(result.results) ? result.results : []);
            await refreshEmailDispatchOverview();
        } catch (previewError) {
            setEmailDispatchError(previewError?.message || 'Pratinjau email gagal diproses.');
        } finally {
            setEmailDispatchBusy('');
        }
    };

    const sendConfirmedEmailBatch = async () => {
        const limit = emailConfirmMode === 'single' ? 1 : 5;
        setEmailDispatchBusy('send');
        setEmailDispatchError('');
        setEmailDispatchResults([]);
        setEmailConfirmMode('');
        try {
            const response = await fetch('/api/admin/financial-documents/dispatch-email', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ limit })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || 'Pengiriman email dokumen gagal diproses.');
            }
            setEmailDispatchResults(Array.isArray(result.results) ? result.results : []);
            await refreshEmailDispatchOverview();
        } catch (sendError) {
            setEmailDispatchError(sendError?.message || 'Pengiriman email dokumen gagal diproses.');
        } finally {
            setEmailDispatchBusy('');
        }
    };

    const refresh = useCallback(async () => {
        if (!pendaftarId) return;
        const response = await fetch(
            '/api/financial-documents?pendaftar_id=' + encodeURIComponent(pendaftarId),
            { cache: 'no-store' }
        );
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.success !== true) {
            throw new Error(result?.message || 'Gagal memuat ulang dokumen keuangan.');
        }
        setRefreshedItems(result.documents || []);
    }, [pendaftarId]);

    useEffect(() => {
        const handleFinancialDocumentsUpdated = (event) => {
            const updatedPendaftarId = event?.detail?.pendaftarId;
            if (updatedPendaftarId && String(updatedPendaftarId) !== String(pendaftarId)) return;
            refresh().catch((refreshError) => {
                setError(refreshError?.message || 'Gagal memuat ulang dokumen keuangan.');
            });
        };
        window.addEventListener('kdj:financial-documents-updated', handleFinancialDocumentsUpdated);
        return () => window.removeEventListener('kdj:financial-documents-updated', handleFinancialDocumentsUpdated);
    }, [pendaftarId, refresh]);

    const runDeliveryAction = async (document, delivery, action) => {
        let reason = '';
        let providerMessageId = null;

        if (action === 'RESEND') {
            reason = window.prompt(
                'Alasan pengiriman ulang dokumen yang sama:',
                'Customer meminta dokumen dikirim ulang.'
            ) || '';
        } else if (action === 'RECONCILE_SENT') {
            providerMessageId = window.prompt(
                'Masukkan provider message ID sebagai bukti pesan sudah terkirim:',
                delivery.provider_message_id || ''
            ) || '';
            if (!providerMessageId.trim()) return;
            reason = window.prompt('Alasan konfirmasi bahwa dokumen sudah terkirim:') || '';
        } else if (action === 'RECONCILE_NOT_SENT') {
            reason = window.prompt(
                'Jelaskan hasil pengecekan provider bahwa dokumen belum terkirim:'
            ) || '';
        }

        if (reason.trim().length < 3) {
            setError('Alasan wajib diisi minimal 3 karakter.');
            return;
        }

        setBusyOutboxId(delivery.id);
        setError('');
        setSuccess('');
        try {
            const response = await fetch(
                '/api/admin/financial-documents/' + document.id + '/delivery',
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        action,
                        outbox_id: delivery.id,
                        reason: reason.trim(),
                        provider_message_id: providerMessageId
                    })
                }
            );
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || 'Tindakan pengiriman dokumen gagal.');
            }
            setSuccess(
                action === 'RESEND'
                    ? 'Dokumen dimasukkan kembali ke antrean menggunakan nomor dokumen dan PDF yang sama.'
                    : action === 'RECONCILE_SENT'
                        ? 'Status pengiriman direkonsiliasi sebagai TERKIRIM.'
                        : 'Status direkonsiliasi sebagai BELUM TERKIRIM dan dimasukkan ke antrean.'
            );
            await refresh();
        } catch (actionError) {
            setError(actionError?.message || 'Gagal memproses pengiriman dokumen.');
        } finally {
            setBusyOutboxId('');
        }
    };

    return (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4">
            <div>
                <h3 className="text-xs font-black uppercase text-[#06315b]">Invoice &amp; Kuitansi Keuangan</h3>
                <p className="mt-1 text-[11px] text-slate-500">
                    Arsip dokumen resmi, status pembayaran, dan pengiriman WhatsApp
                </p>
            </div>

            {adminRole === 'Super Admin' && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
                    {[
                        { label: 'Siap Kirim', value: emailDispatchOverview?.summary?.ready_to_send ?? '?' },
                        { label: 'Belum Ada Email', value: emailDispatchOverview?.summary?.email_missing ?? '?' },
                        { label: 'Siap Disiapkan', value: preRenderOverview?.summary?.ready_to_render ?? '?' },
                        { label: 'Terkirim', value: emailDispatchOverview?.summary?.sent ?? '?' },
                        { label: 'Dilewati', value: emailDispatchOverview?.summary?.excluded ?? '?' }
                    ].map((item) => (
                        <div key={item.label} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                            <p className="text-[9px] font-bold uppercase leading-tight text-slate-500">{item.label}</p>
                            <p className="mt-1 text-lg font-black tabular-nums text-slate-900">{preRenderLoading || emailDispatchLoading ? '?' : item.value}</p>
                        </div>
                    ))}
                </div>
            )}

            {adminRole === 'Super Admin' && (
                <section className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 sm:p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                            <h4 className="text-xs font-extrabold uppercase tracking-wide text-emerald-950">
                                Persiapan PDF Invoice &amp; Kuitansi
                            </h4>
                            <p className="mt-1 text-[11px] text-slate-600">
                                Siapkan PDF invoice/kuitansi yang belum tersedia. Proses ini tidak mengirim pesan atau mengubah status pembayaran.
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={runPreRenderBatch}
                            disabled={preRenderBusy || preRenderLoading || Number(preRenderOverview?.summary?.ready_to_render || 0) < 1}
                            className="rounded-lg bg-emerald-800 px-3 py-2 text-[11px] font-extrabold text-white transition hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {preRenderBusy ? 'Merender...' : 'Siapkan PDF (maks 5)'}
                        </button>
                    </div>

                    {preRenderError && (
                        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] font-semibold text-red-700">
                            {preRenderError}
                        </p>
                    )}

                    {preRenderResults.length > 0 && (
                        <div role="status" className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5">
                            <p className="text-[10px] font-extrabold uppercase text-slate-600">
                                Hasil: {preRenderResults.filter((item) => item.ok).length} berhasil · {preRenderResults.filter((item) => !item.ok).length} gagal/dilewati
                            </p>
                            {preRenderResults.map((item, index) => (
                                <div key={item.document_id || index} className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                                    <span className="font-semibold text-slate-700">
                                        {item.document_type || 'Dokumen'}
                                    </span>
                                    <span className={item.ok ? 'font-bold text-emerald-700' : 'font-bold text-rose-700'}>
                                        {item.ok ? 'PDF berhasil disiapkan' : processingReasonLabel(item.error_code)}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {adminRole === 'Super Admin' && (
                <section className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/40 p-3 sm:p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                            <h4 className="text-xs font-extrabold uppercase tracking-wide text-sky-950">
                                Pengiriman Invoice &amp; Kuitansi via Email
                            </h4>
                            <p className="mt-1 text-[11px] text-slate-600">
                                Kirim PDF ke email pendaftar yang telah tertaut. Pratinjau hanya memeriksa kesiapan; pengiriman nyata selalu meminta konfirmasi.
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={() => refreshEmailDispatchOverview().catch((loadError) => setEmailDispatchError(loadError?.message || 'Ringkasan dispatcher email gagal dimuat.'))}
                            disabled={emailDispatchLoading || emailDispatchBusy !== ''}
                            className="rounded-lg border border-sky-300 bg-white px-3 py-2 text-[11px] font-bold text-sky-900 disabled:opacity-50"
                        >
                            Perbarui Ringkasan
                        </button>
                    </div>

                    <div className="flex flex-wrap gap-2">
                        <button
                            type="button"
                            onClick={runEmailDryRun}
                            disabled={emailDispatchBusy !== '' || emailDispatchLoading}
                            className="rounded-lg border border-sky-300 bg-white px-3 py-2 text-[11px] font-extrabold text-sky-900 disabled:opacity-50"
                        >
                            {emailDispatchBusy === 'dry-run' ? 'Memeriksa...' : 'Pratinjau Pengiriman'}
                        </button>
                        <button
                            type="button"
                            onClick={() => setEmailConfirmMode('single')}
                            disabled={emailDispatchBusy !== '' || emailDispatchLoading || Number(emailDispatchOverview?.summary?.ready_to_send || 0) < 1}
                            className="rounded-lg bg-sky-800 px-3 py-2 text-[11px] font-extrabold text-white hover:bg-sky-900 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            Kirim 1 Uji Coba
                        </button>
                        <button
                            type="button"
                            onClick={() => setEmailConfirmMode('batch')}
                            disabled={emailDispatchBusy !== '' || emailDispatchLoading || Number(emailDispatchOverview?.summary?.ready_to_send || 0) < 1}
                            className="rounded-lg bg-[#06315b] px-3 py-2 text-[11px] font-extrabold text-white hover:bg-[#042444] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            Kirim Batch (maks 5)
                        </button>
                    </div>

                    <p className="text-[10px] leading-relaxed text-slate-600">
                        Pendaftar yang belum memiliki email tidak akan dikirimi dokumen. Buka detail pendaftar lalu gunakan tombol <strong>Tautkan Email</strong> untuk menautkan alamat email terlebih dahulu.
                    </p>

                    {emailDispatchError && (
                        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-[11px] font-semibold text-red-700">{emailDispatchError}</p>
                    )}

                    {emailDispatchResults.length > 0 && (
                        <div role="status" className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5">
                            <p className="text-[10px] font-extrabold uppercase text-slate-600">Hasil pratinjau/pengiriman</p>
                            {emailDispatchResults.map((item, index) => (
                                <div key={item.document_id || index} className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                                    <span className="font-semibold text-slate-700">{item.document_type || 'Dokumen'} · {item.document_number || item.document_id || '—'}</span>
                                    <span className={item.ok ? 'font-bold text-emerald-700' : 'font-bold text-rose-700'}>
                                        {item.ok ? (item.status === 'DRY_RUN_READY' ? 'Siap dikirim setelah konfirmasi' : 'Terkirim') : processingReasonLabel(item.error_code || item.skipped_reason)}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}

                    {emailConfirmMode !== '' && (
                        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
                            <div role="dialog" aria-modal="true" aria-labelledby="financial-email-confirm-title" className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl">
                                <h5 id="financial-email-confirm-title" className="text-sm font-black text-slate-900">Konfirmasi Pengiriman Email</h5>
                                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                                    Anda akan mengirim lampiran PDF invoice/kuitansi ke alamat email mahasiswa yang telah tertaut. Tindakan ini mengirim email sungguhan dan tidak dapat ditarik kembali.
                                </p>
                                <p className="mt-2 rounded-lg bg-amber-50 p-3 text-[11px] font-semibold text-amber-900">
                                    {emailConfirmMode === 'single' ? 'Kirim maksimal 1 dokumen.' : 'Kirim maksimal 5 dokumen dalam batch ini.'}
                                </p>
                                <div className="mt-4 flex justify-end gap-2">
                                    <button type="button" onClick={() => setEmailConfirmMode('')} disabled={emailDispatchBusy !== ''} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700">Batal</button>
                                    <button type="button" onClick={sendConfirmedEmailBatch} disabled={emailDispatchBusy !== ''} className="rounded-lg bg-sky-800 px-3 py-2 text-xs font-extrabold text-white disabled:opacity-50">{emailDispatchBusy === 'send' ? 'Mengirim...' : 'Ya, Kirim Email'}</button>
                                </div>
                            </div>
                        </div>
                    )}
                </section>
            )}

            {adminRole === 'Super Admin' && (
                <details className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <summary className="cursor-pointer text-xs font-extrabold text-[#06315b]">Detail Teknis &amp; Aturan</summary>
                    <div className="mt-3 space-y-2 text-[11px] leading-relaxed text-slate-600">
                        <p>PDF hanya disiapkan untuk dokumen dengan status ISSUED atau PAID. Dokumen berstatus SUPERSEDED, VOID, status lain, antrean email FAILED, serta dokumen yang belum lolos pemeriksaan integritas akan dilewati.</p>
                        <p>Pratinjau Pengiriman menggunakan dry-run: hanya memeriksa kesiapan, tidak mengirim email, tidak mengambil antrean untuk dikirim, dan tidak mengubah status pengiriman.</p>
                        <p>Pengiriman nyata menggunakan SMTP dan hanya tersedia untuk Super Admin. Uji coba dibatasi maksimal 1 dokumen; pengiriman batch dibatasi maksimal 5 dokumen.</p>
                        <p>Email yang belum tertaut tidak akan menerima dokumen. Pemeriksaan integritas PDF dilakukan sebelum email dikirim. Bila hasil pengiriman belum dapat dipastikan, status harus diperiksa sebelum mencoba ulang.</p>
                    </div>
                </details>
            )}
            {error && (
                <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
                    {error}
                </p>
            )}
            {success && (
                <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">
                    {success}
                </p>
            )}

            {loading ? (
                <p className="text-xs text-slate-500">Memuat invoice dan kuitansi...</p>
            ) : items.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3 text-xs text-slate-500">
                    Belum ada invoice atau kuitansi yang diterbitkan untuk pendaftar ini.
                </p>
            ) : (
                <div className="space-y-3">
                    {items.map((document) => {
                        const downloadBlocked = document.status === 'VOID' || document.status === 'SUPERSEDED' || Boolean(document.replacement_document_id);
                        return (
                        <article key={document.id} className="rounded-xl border border-slate-200 p-3 sm:p-4 space-y-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-xs font-extrabold text-[#06315b]">
                                            {document.document_type === 'INVOICE' ? 'INVOICE' : 'KUITANSI PEMBAYARAN'}
                                        </span>
                                        <span className="font-mono text-[10px] text-slate-500">{document.document_number}</span>
                                    </div>
                                    <p className="mt-1 text-base font-black text-slate-900">{formatRupiah(document.amount_idr)}</p>
                                    <p className="mt-1 text-[10px] text-slate-500">
                                        Terbit {formatDate(document.issued_at)}
                                        {document.due_at ? ' · Jatuh tempo ' + formatDate(document.due_at) : ''}
                                        {document.paid_at ? ' · Lunas ' + formatDate(document.paid_at) : ''}
                                    </p>
                                </div>
                                <span className={
                                    'rounded px-2.5 py-1 text-[9px] font-bold ' +
                                    (document.status === 'PAID'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : document.status === 'SUPERSEDED'
                                            ? 'bg-slate-100 text-slate-600'
                                            : document.status === 'VOID'
                                                ? 'bg-red-100 text-red-700'
                                                : 'bg-amber-100 text-amber-900')
                                }>
                                    {document.status === 'ISSUED' ? 'DITERBITKAN'
                                        : document.status === 'PAID' ? 'LUNAS'
                                            : document.status === 'SUPERSEDED' ? 'DIGANTIKAN'
                                                : 'DIBATALKAN'}
                                </span>
                            </div>
                            {document.status === 'VOID' && <p className="text-[10px] font-bold text-rose-700">ARSIP — VOID / TIDAK BERLAKU</p>}
                            {document.status === 'SUPERSEDED' && <p className="text-[10px] font-bold text-slate-600">ARSIP — SUPERSEDED / TIDAK BERLAKU</p>}
                            {document.refund_archive?.refund_request_id && (
                                <p className="text-[10px] text-slate-600">Arsip — VOID / Tidak Berlaku · Refund request: <span className="font-mono">{document.refund_archive.refund_request_id}</span></p>
                            )}

                            <div className="flex flex-wrap items-center gap-2">
                                {downloadBlocked ? (
                                    <div className="flex flex-col gap-1 rounded-lg bg-slate-100 px-3 py-2 text-[10px] font-bold text-slate-500">
                                        <span>PDF tidak tersedia — Tidak Berlaku</span>
                                        {document.replacement_document_number && <span className="font-medium">Pengganti: {document.replacement_document_number}</span>}
                                    </div>
                                ) : (
                                    <a
                                        href={'/api/financial-documents/' + document.id + '/download'}
                                        className="rounded-lg bg-[#06315b] px-3 py-2 text-[11px] font-bold text-white hover:bg-[#042444]"
                                    >
                                        Unduh PDF
                                    </a>
                                )}
                                {document.supersedes_document_id && (
                                    <span className="text-[10px] text-slate-500">
                                        Invoice pengganti; arsip sebelumnya tetap dipertahankan
                                    </span>
                                )}
                            </div>

                            {document.delivery?.length > 0 && (
                                <div className="space-y-2 border-t border-slate-100 pt-3">
                                    <p className="text-[10px] font-bold uppercase text-slate-500">Pengiriman WhatsApp</p>
                                    {document.delivery.map((delivery) => (
                                        <div key={delivery.id} className="flex flex-col gap-2 rounded-lg bg-slate-50 p-2.5 sm:flex-row sm:items-center sm:justify-between">
                                            <div>
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="font-mono text-[10px] text-slate-600">
                                                        {delivery.recipient_phone_masked || 'Nomor terdaftar'}
                                                    </span>
                                                    <span className={
                                                        'rounded px-2 py-0.5 text-[9px] font-bold ' +
                                                        (delivery.status === 'SENT' ? 'bg-emerald-100 text-emerald-800'
                                                            : delivery.status === 'FAILED' || delivery.status === 'UNKNOWN'
                                                                ? 'bg-red-100 text-red-800'
                                                                : 'bg-blue-100 text-blue-800')
                                                    }>
                                                        {DELIVERY_LABEL[delivery.status] || delivery.status}
                                                    </span>
                                                    <span className="text-[9px] text-slate-500">Percobaan: {delivery.attempts}</span>
                                                </div>
                                                {delivery.last_error_code && (
                                                    <p className="mt-1 text-[10px] text-red-700">
                                                        {processingReasonLabel(delivery.last_error_code)}
                                                    </p>
                                                )}
                                            </div>
                                            <div className="flex flex-wrap gap-1.5">
                                                {canResendDelivery && ['FAILED', 'SENT'].includes(delivery.status) && (
                                                    <button
                                                        type="button"
                                                        disabled={busyOutboxId === delivery.id}
                                                        onClick={() => runDeliveryAction(document, delivery, 'RESEND')}
                                                        className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[10px] font-bold text-slate-700 disabled:opacity-50"
                                                    >
                                                        {busyOutboxId === delivery.id ? 'Memproses...' : 'Kirim ulang'}
                                                    </button>
                                                )}
                                                {adminRole === 'Super Admin' && delivery.status === 'UNKNOWN' && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            disabled={busyOutboxId === delivery.id}
                                                            onClick={() => runDeliveryAction(document, delivery, 'RECONCILE_SENT')}
                                                            className="rounded bg-emerald-700 px-2.5 py-1.5 text-[10px] font-bold text-white disabled:opacity-50"
                                                        >
                                                            Konfirmasi terkirim
                                                        </button>
                                                        <button
                                                            type="button"
                                                            disabled={busyOutboxId === delivery.id}
                                                            onClick={() => runDeliveryAction(document, delivery, 'RECONCILE_NOT_SENT')}
                                                            className="rounded bg-amber-700 px-2.5 py-1.5 text-[10px] font-bold text-white disabled:opacity-50"
                                                        >
                                                            Konfirmasi belum terkirim
                                                        </button>
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </article>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
