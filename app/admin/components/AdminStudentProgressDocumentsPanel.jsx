'use client';

import { useMemo, useState } from 'react';
import BusinessEventNotificationStatus from './BusinessEventNotificationStatus';

const DOCUMENT_TYPES = [
    { type: 'SUKETMAH', label: 'Suketmah' },
    { type: 'LOA', label: 'Letter of Acceptance (LOA)' },
    { type: 'VISA', label: 'Visa' },
    { type: 'TICKET', label: 'Tiket keberangkatan' }
];

const STATUS_LABELS = {
    UPLOADED_DRAFT: 'Draft · belum dipublikasikan',
    PUBLISHED: 'Published · terlihat pendaftar',
    UNPUBLISHED: 'Unpublished · akses pendaftar ditutup'
};

function formatRupiah(value) {
    return new Intl.NumberFormat('id-ID', {
        style: 'currency',
        currency: 'IDR',
        maximumFractionDigits: 0
    }).format(Number(value) || 0);
}

function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Tanggal tidak valid';
    return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        dateStyle: 'medium',
        timeStyle: 'short'
    }).format(date) + ' WIB';
}

function statusClass(status) {
    if (status === 'PUBLISHED') return 'bg-emerald-100 text-emerald-800';
    if (status === 'UNPUBLISHED') return 'bg-slate-200 text-slate-700';
    return 'bg-amber-100 text-amber-900';
}

function statusLabel(document) {
    if (document.document_status === 'PUBLISHED' && document.is_current !== true) {
        return 'Published · versi lama (tidak aktif)';
    }
    return STATUS_LABELS[document.document_status] || document.document_status;
}

export default function AdminStudentProgressDocumentsPanel({
    pendaftarId,
    adminRole,
    documents = [],
    departurePayment,
    onRefresh,
    loading = false
}) {
    const [busyKey, setBusyKey] = useState('');
    const [previewDocument, setPreviewDocument] = useState(null);
    const [unpublishDocument, setUnpublishDocument] = useState(null);
    const [unpublishReason, setUnpublishReason] = useState('');
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');

    const documentsByType = useMemo(() => {
        const grouped = new Map(DOCUMENT_TYPES.map((item) => [item.type, []]));
        for (const document of Array.isArray(documents) ? documents : []) {
            if (grouped.has(document.document_type)) grouped.get(document.document_type).push(document);
        }
        return grouped;
    }, [documents]);

    const isPaid = departurePayment?.is_paid === true;
    const remainingAmount = Number(departurePayment?.remaining_amount_idr) || 0;

    async function postAction(payload, key) {
        setBusyKey(key);
        setError('');
        setMessage('');
        try {
            const response = await fetch('/api/student-progress', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || 'Aksi dokumen keberangkatan gagal.');
            }
            setMessage('Perubahan dokumen berhasil disimpan.');
            await onRefresh?.();
            return true;
        } catch (actionError) {
            setError(actionError?.message || 'Aksi dokumen keberangkatan gagal.');
            return false;
        } finally {
            setBusyKey('');
        }
    }

    async function handleUpload(documentType, event) {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        if (file.type !== 'application/pdf' || !/\.pdf$/i.test(file.name)) {
            setError('Gunakan dokumen PDF yang valid.');
            return;
        }
        if (file.size < 1 || file.size > 5 * 1024 * 1024) {
            setError('Ukuran PDF harus lebih dari 0 dan maksimal 5 MB.');
            return;
        }

        setBusyKey('upload-' + documentType);
        setError('');
        setMessage('');
        try {
            const form = new FormData();
            form.append('pendaftar_id', pendaftarId);
            form.append('document_type', documentType);
            form.append('file', file);
            const response = await fetch('/api/student-progress', { method: 'POST', body: form });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || 'Upload draft dokumen gagal.');
            }
            setMessage(
                documentType + ' berhasil diunggah sebagai draft. ' +
                (result.payment_warning?.required_ack_before_publish
                    ? 'Paket belum lunas; konfirmasi peringatan diperlukan saat Publish.'
                    : 'Dokumen belum terlihat oleh pendaftar sampai dipublikasikan.')
            );
            await onRefresh?.();
        } catch (uploadError) {
            setError(uploadError?.message || 'Upload draft dokumen gagal.');
        } finally {
            setBusyKey('');
        }
    }

    async function handlePublish(document) {
        const requiresAck = ['VISA', 'TICKET'].includes(document.document_type) && !isPaid;
        if (requiresAck) {
            const confirmed = window.confirm(
                'Paket keberangkatan belum lunas (sisa ' + formatRupiah(remainingAmount) +
                '). Publish dokumen ' + document.document_type +
                ' tetap diizinkan, tetapi berisiko secara operasional. Lanjutkan dan catat persetujuan peringatan?'
            );
            if (!confirmed) return;
        }
        await postAction({
            action: 'publish',
            document_id: document.id,
            unpaid_warning_ack: requiresAck
        }, 'publish-' + document.id);
    }

    async function submitUnpublish(event) {
        event.preventDefault();
        const reason = unpublishReason.trim();
        if (!unpublishDocument || reason.length < 3) {
            setError('Alasan Unpublish wajib diisi minimal 3 karakter.');
            return;
        }
        const document = unpublishDocument;
        const success = await postAction({
            action: 'unpublish',
            document_id: document.id,
            reason
        }, 'unpublish-' + document.id);
        if (success) {
            setUnpublishDocument(null);
            setUnpublishReason('');
        }
    }

    return (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                    <h5 className="text-xs font-extrabold uppercase text-[#06315b]">Dokumen keberangkatan · Publish control</h5>
                    <p className="mt-1 text-[10px] text-slate-500">
                        Upload menyimpan draft. Pendaftar hanya melihat versi Published yang sedang aktif.
                    </p>
                </div>
                <span className="rounded-full bg-blue-50 px-2.5 py-1 text-[10px] font-bold text-blue-800">
                    Super Admin / Verifikator
                </span>
            </div>

            {!isPaid && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                    <p className="font-extrabold">Paket belum lunas · upload tetap diperbolehkan</p>
                    <p className="mt-1">
                        Status: {departurePayment?.status || 'UNPAID'} · Sisa tagihan: {formatRupiah(remainingAmount)}.
                        Visa/Tiket dapat diunggah sebagai draft; saat Publish, Admin wajib mengonfirmasi peringatan.
                    </p>
                </div>
            )}

            {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700">{error}</p>}
            {message && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-800">{message}</p>}
            {(loading || busyKey) && (
                <p className="text-[10px] font-medium text-slate-500">
                    {busyKey ? 'Memproses dokumen...' : 'Memuat dokumen...'}
                </p>
            )}

            <div className="space-y-3">
                {DOCUMENT_TYPES.map((item) => {
                    const versions = documentsByType.get(item.type) || [];
                    return (
                        <article key={item.type} className="space-y-3 rounded-lg border border-slate-200 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <h6 className="text-xs font-bold text-slate-800">{item.label}</h6>
                                <span className="text-[10px] text-slate-500">{versions.length} versi</span>
                            </div>

                            <label className="block">
                                <span className="mb-1 block text-[10px] font-semibold text-slate-600">
                                    Upload draft baru · PDF maksimal 5 MB
                                </span>
                                <input
                                    type="file"
                                    accept="application/pdf,.pdf"
                                    disabled={Boolean(busyKey)}
                                    onChange={(event) => void handleUpload(item.type, event)}
                                    className="w-full text-[11px] file:mr-2 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-[11px] file:font-bold"
                                />
                            </label>

                            {versions.length === 0 ? (
                                <p className="rounded-md bg-slate-50 p-2 text-[10px] text-slate-500">Belum ada versi dokumen.</p>
                            ) : (
                                <div className="space-y-2">
                                    {versions.map((document) => (
                                        <div key={document.id} className="rounded-md border border-slate-100 bg-slate-50 p-2.5">
                                            <div className="flex flex-wrap items-start justify-between gap-2">
                                                <div className="min-w-0">
                                                    <p className="break-all text-[11px] font-semibold text-slate-800">
                                                        v{document.version_no} · {document.original_filename}
                                                    </p>
                                                    <p className="mt-1 text-[10px] text-slate-500">
                                                        Upload {formatDate(document.uploaded_at)}
                                                        {document.published_at ? ' · Publish ' + formatDate(document.published_at) : ''}
                                                    </p>
                                                    {document.unpublish_reason && (
                                                        <p className="mt-1 text-[10px] text-slate-600">
                                                            Alasan Unpublish: {document.unpublish_reason}
                                                        </p>
                                                    )}
                                                    {document.document_type === 'VISA' || document.document_type === 'TICKET' ? (
                                                        document.unpaid_warning_ack && (
                                                            <p className="mt-1 text-[10px] font-semibold text-amber-800">
                                                                Peringatan paket belum lunas telah diakui saat Publish.
                                                            </p>
                                                        )
                                                    ) : null}
                                                </div>
                                                <span className={'rounded-full px-2 py-1 text-[9px] font-bold ' + statusClass(document.document_status)}>
                                                    {statusLabel(document)}
                                                </span>
                                            </div>

                                            <div className="mt-2 flex flex-wrap gap-2">
                                                <button
                                                    type="button"
                                                    disabled={Boolean(busyKey) || !document.preview_url}
                                                    onClick={() => setPreviewDocument(document)}
                                                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[10px] font-bold text-slate-700 disabled:opacity-40"
                                                >
                                                    Preview
                                                </button>
                                                {document.preview_url && (
                                                    <a
                                                        href={document.preview_url + '?download=1'}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[10px] font-bold text-slate-700"
                                                    >
                                                        Download
                                                    </a>
                                                )}
                                                {document.is_current !== true && (
                                                    <button
                                                        type="button"
                                                        disabled={Boolean(busyKey)}
                                                        onClick={() => void handlePublish(document)}
                                                        className="rounded-md bg-emerald-700 px-3 py-1.5 text-[10px] font-bold text-white disabled:opacity-50"
                                                    >
                                                        Publish
                                                    </button>
                                                )}
                                                {document.document_status === 'PUBLISHED' && document.is_current && (
                                                    <button
                                                        type="button"
                                                        disabled={Boolean(busyKey)}
                                                        onClick={() => {
                                                            setError('');
                                                            setUnpublishDocument(document);
                                                            setUnpublishReason('');
                                                        }}
                                                        className="rounded-md border border-red-200 bg-white px-3 py-1.5 text-[10px] font-bold text-red-700 disabled:opacity-50"
                                                    >
                                                        Unpublish
                                                    </button>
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

            {['Super Admin', 'Admin Verifikator'].includes(adminRole) && (
                <BusinessEventNotificationStatus pendaftarId={pendaftarId} eventDomain="DEPARTURE_DOCUMENT" />
            )}

            {unpublishDocument && (
                <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/60 p-3" role="presentation">
                    <form
                        onSubmit={submitUnpublish}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="student-document-unpublish-title"
                        className="w-full max-w-lg space-y-3 rounded-xl bg-white p-4 shadow-2xl"
                    >
                        <div>
                            <h6 id="student-document-unpublish-title" className="text-sm font-extrabold text-[#06315b]">Unpublish dokumen</h6>
                            <p className="mt-1 text-xs text-slate-600">
                                Dokumen {unpublishDocument.original_filename} langsung tidak dapat diakses pendaftar setelah aksi ini.
                            </p>
                        </div>
                        <label className="block text-xs font-bold text-slate-700" htmlFor="student-document-unpublish-reason">
                            Alasan wajib
                        </label>
                        <textarea
                            id="student-document-unpublish-reason"
                            value={unpublishReason}
                            onChange={(event) => setUnpublishReason(event.target.value)}
                            rows={4}
                            maxLength={1000}
                            minLength={3}
                            required
                            placeholder="Contoh: terdapat kesalahan data pada dokumen yang telah diterbitkan."
                            className="w-full rounded-lg border border-slate-300 p-3 text-xs"
                        />
                        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                            <button type="button" onClick={() => setUnpublishDocument(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700">
                                Batal
                            </button>
                            <button type="submit" disabled={Boolean(busyKey) || unpublishReason.trim().length < 3} className="rounded-lg bg-red-700 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">
                                {busyKey ? 'Memproses...' : 'Konfirmasi Unpublish'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {previewDocument && (
                <div
                    className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/70 p-3 sm:p-6"
                    role="presentation"
                    onMouseDown={(event) => {
                        if (event.target === event.currentTarget) setPreviewDocument(null);
                    }}
                >
                    <section role="dialog" aria-modal="true" aria-labelledby="student-document-preview-title" className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
                        <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
                            <div className="min-w-0">
                                <h6 id="student-document-preview-title" className="truncate text-sm font-extrabold text-[#06315b]">
                                    Preview · {previewDocument.original_filename}
                                </h6>
                                <p className="text-[10px] text-slate-500">
                                    {previewDocument.document_status} · versi {previewDocument.version_no}
                                </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                                {previewDocument.preview_url && (
                                    <a href={previewDocument.preview_url + '?download=1'} target="_blank" rel="noreferrer" className="rounded-lg border border-slate-300 px-3 py-2 text-[10px] font-bold text-[#06315b]">
                                        Download
                                    </a>
                                )}
                                <button type="button" onClick={() => setPreviewDocument(null)} className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700">
                                    Tutup
                                </button>
                            </div>
                        </header>
                        <div className="min-h-[300px] flex-1 bg-slate-100 p-2 sm:p-4">
                            <iframe
                                title={'Preview dokumen ' + previewDocument.original_filename}
                                src={previewDocument.preview_url}
                                className="h-[72vh] min-h-[360px] w-full rounded-lg border border-slate-300 bg-white"
                            />
                        </div>
                    </section>
                </div>
            )}
        </section>
    );
}
