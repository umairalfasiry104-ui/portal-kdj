'use client';

import { useCallback, useEffect, useState } from 'react';

const STATUS_LABELS = {
    PENDING: 'Menunggu kirim',
    PROCESSING: 'Sedang diproses',
    SEND_STARTED: 'Sedang dikirim',
    SENT: 'Terkirim',
    FAILED: 'Gagal sebelum kirim',
    UNKNOWN: 'Hasil kirim belum pasti',
    CANCELLED: 'Dibatalkan'
};
const EVENT_LABELS = {
    DOCUMENT_PUBLISHED: 'Dokumen dipublikasikan',
    DOCUMENT_UNPUBLISHED: 'Akses dokumen diperbarui',
    REFUND_REQUESTED: 'Refund diajukan',
    REFUND_APPROVED: 'Refund disetujui',
    REFUND_REJECTED: 'Refund ditolak',
    REFUND_CANCELLED: 'Refund dibatalkan',
    REFUND_TRANSFERRED: 'Refund ditransfer'
};

function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short'
    }).format(date) + ' WIB';
}

function statusStyle(status) {
    if (status === 'SENT') return 'bg-emerald-100 text-emerald-800';
    if (status === 'FAILED' || status === 'UNKNOWN') return 'bg-amber-100 text-amber-900';
    if (status === 'CANCELLED') return 'bg-slate-200 text-slate-700';
    return 'bg-blue-50 text-blue-800';
}

export default function BusinessEventNotificationStatus({ pendaftarId, eventDomain }) {
    const [notifications, setNotifications] = useState([]);
    const [loading, setLoading] = useState(true);
    const [busyId, setBusyId] = useState('');
    const [reason, setReason] = useState('');
    const [providerMessageId, setProviderMessageId] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    const refresh = useCallback(async () => {
        if (!pendaftarId) {
            setNotifications([]);
            setLoading(false);
            return;
        }
        setLoading(true);
        try {
            const query = new URLSearchParams({
                pendaftar_id: pendaftarId,
                event_domain: eventDomain
            });
            const response = await fetch('/api/admin/business-event-notifications?' + query.toString(), {
                cache: 'no-store'
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.code || 'Status notifikasi WhatsApp gagal dimuat.');
            }
            setNotifications(Array.isArray(result.notifications) ? result.notifications : []);
            setError('');
        } catch (loadError) {
            setError(loadError?.message || 'Status notifikasi WhatsApp gagal dimuat.');
        } finally {
            setLoading(false);
        }
    }, [pendaftarId, eventDomain]);

    useEffect(() => {
        void Promise.resolve().then(refresh);
    }, [refresh]);

    async function reconcile(notification, action) {
        if (reason.trim().length < 3) {
            setError('Alasan Admin wajib minimal 3 karakter.');
            return;
        }
        if (action === 'MARK_SENT' && providerMessageId.trim().length < 1) {
            setError('Provider message ID wajib untuk menandai pesan terkirim.');
            return;
        }

        setBusyId(notification.id);
        setError('');
        setNotice('');
        try {
            const response = await fetch('/api/admin/business-event-notifications/reconcile', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    notification_id: notification.id,
                    event_domain: eventDomain,
                    action,
                    reason: reason.trim(),
                    provider_message_id: action === 'MARK_SENT' ? providerMessageId.trim() : null
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.code || 'Rekonsiliasi notifikasi ditolak.');
            }
            setNotice('Status notifikasi berhasil diperbarui.');
            setReason('');
            setProviderMessageId('');
            await refresh();
        } catch (actionError) {
            setError(actionError?.message || 'Rekonsiliasi notifikasi gagal.');
        } finally {
            setBusyId('');
        }
    }

    if (!pendaftarId) return null;

    return (
        <section className="rounded-xl border border-slate-200 bg-white p-3 space-y-3">
            <header className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h4 className="text-xs font-extrabold text-[#06315b]">Notifikasi WhatsApp</h4>
                    <p className="mt-0.5 text-[10px] text-slate-500">
                        Status pesan {eventDomain === 'REFUND' ? 'perubahan refund' : 'dokumen keberangkatan'}.
                    </p>
                </div>
                <button type="button" onClick={() => void refresh()} disabled={loading || Boolean(busyId)}
                    className="rounded-md border border-slate-300 px-2.5 py-1 text-[10px] font-bold text-slate-700 disabled:opacity-50">
                    {loading ? 'Memuat…' : 'Perbarui'}
                </button>
            </header>

            {error && <p role="alert" className="rounded-md bg-red-50 p-2 text-[10px] text-red-700">{error}</p>}
            {notice && <p role="status" className="rounded-md bg-emerald-50 p-2 text-[10px] text-emerald-800">{notice}</p>}

            {loading && notifications.length === 0 ? (
                <p className="text-[10px] text-slate-500">Memuat status notifikasi…</p>
            ) : notifications.length === 0 ? (
                <p className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-2 text-[10px] text-slate-500">
                    Belum ada notifikasi WhatsApp untuk event ini.
                </p>
            ) : (
                <div className="space-y-2">
                    {notifications.map((notification) => (
                        <article key={notification.id} className="rounded-lg border border-slate-100 bg-slate-50 p-2.5 space-y-2">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                    <p className="text-[10px] font-bold text-slate-800">
                                        {EVENT_LABELS[notification.event_type] || notification.event_type}
                                    </p>
                                    <p className="mt-0.5 text-[9px] text-slate-500">
                                        Dibuat {formatDate(notification.created_at)}
                                        {notification.sent_at ? ' · Terkirim ' + formatDate(notification.sent_at) : ''}
                                    </p>
                                </div>
                                <span className={'rounded-full px-2 py-1 text-[9px] font-bold ' + statusStyle(notification.status)}>
                                    {STATUS_LABELS[notification.status] || notification.status}
                                </span>
                            </div>
                            {notification.last_error_code && (
                                <p className="text-[9px] text-amber-800">Kode terakhir: {notification.last_error_code}</p>
                            )}
                            <p className="text-[9px] text-slate-500">
                                Percobaan {notification.attempt_count}/{notification.max_attempts}
                            </p>
                            {['FAILED', 'UNKNOWN'].includes(notification.status) && (
                                <div className="space-y-2 border-t border-slate-200 pt-2">
                                    <label className="block text-[9px] font-semibold text-slate-600">
                                        Alasan rekonsiliasi (wajib, minimal 3 karakter)
                                        <textarea value={reason} onChange={(event) => setReason(event.target.value)}
                                            rows={2} maxLength={1000}
                                            className="mt-1 w-full rounded-md border border-slate-300 bg-white p-2 text-[10px]" />
                                    </label>
                                    {notification.status === 'UNKNOWN' && (
                                        <label className="block text-[9px] font-semibold text-slate-600">
                                            Provider message ID (wajib untuk MARK_SENT)
                                            <input value={providerMessageId} onChange={(event) => setProviderMessageId(event.target.value)}
                                                maxLength={240}
                                                className="mt-1 w-full rounded-md border border-slate-300 bg-white p-2 text-[10px]" />
                                        </label>
                                    )}
                                    <div className="flex flex-wrap gap-2">
                                        {notification.status === 'FAILED' && (
                                            <button type="button" onClick={() => void reconcile(notification, 'RETRY')}
                                                disabled={Boolean(busyId) || reason.trim().length < 3}
                                                className="rounded-md bg-blue-700 px-2.5 py-1.5 text-[9px] font-bold text-white disabled:opacity-50">
                                                {busyId === notification.id ? 'Memproses…' : 'Retry'}
                                            </button>
                                        )}
                                        {notification.status === 'UNKNOWN' && (
                                            <>
                                                <button type="button" onClick={() => void reconcile(notification, 'MARK_SENT')}
                                                    disabled={Boolean(busyId) || reason.trim().length < 3 || providerMessageId.trim().length < 1}
                                                    className="rounded-md bg-emerald-700 px-2.5 py-1.5 text-[9px] font-bold text-white disabled:opacity-50">
                                                    Tandai terkirim
                                                </button>
                                                <button type="button" onClick={() => void reconcile(notification, 'MARK_FAILED_RETRYABLE')}
                                                    disabled={Boolean(busyId) || reason.trim().length < 3}
                                                    className="rounded-md border border-amber-300 bg-white px-2.5 py-1.5 text-[9px] font-bold text-amber-900 disabled:opacity-50">
                                                    Izinkan retry
                                                </button>
                                                <button type="button" onClick={() => void reconcile(notification, 'CANCEL')}
                                                    disabled={Boolean(busyId) || reason.trim().length < 3}
                                                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[9px] font-bold text-slate-700 disabled:opacity-50">
                                                    Batalkan
                                                </button>
                                            </>
                                        )}
                                    </div>
                                </div>
                            )}
                        </article>
                    ))}
                </div>
            )}
        </section>
    );
}
