'use client';

import { useCallback, useEffect, useState } from 'react';

const STATUS_LABELS = {
  PENDING: 'Menunggu pengiriman',
  PROCESSING: 'Sedang dikirim',
  SENT: 'Terkirim',
  FAILED: 'Gagal',
  UNKNOWN: 'Hasil belum pasti',
  SUPERSEDED: 'Digantikan status terbaru'
};

export default function RegistrationStatusNotificationsPanel({ pendaftarId, role, adminPermissions = [] }) {
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retryTargetId, setRetryTargetId] = useState('');
  const [retryReason, setRetryReason] = useState('');
  const [confirmUnknown, setConfirmUnknown] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [notice, setNotice] = useState('');

  const effectivePermissions = Array.isArray(adminPermissions) ? adminPermissions : [];
  const canView = role === 'Super Admin' || effectivePermissions.includes('pendaftar.notification.read');
  const canRetry = role === 'Super Admin' || effectivePermissions.includes('pendaftar.notification.retry');

  const loadNotifications = useCallback(async () => {
    if (!pendaftarId || !canView) return;
    setLoading(true);
    setError('');
    try {
      const response = await fetch(
        `/api/admin/pendaftar/status-notifications?pendaftar_id=${encodeURIComponent(pendaftarId)}`,
        { cache: 'no-store' }
      );
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.message || 'Gagal memuat notifikasi.');
      }
      setNotifications(Array.isArray(result.notifications) ? result.notifications : []);
    } catch (loadError) {
      setError(loadError?.message || 'Gagal memuat riwayat notifikasi.');
      setNotifications([]);
    } finally {
      setLoading(false);
    }
  }, [pendaftarId, canView]);

  useEffect(() => {
    void Promise.resolve().then(() => loadNotifications());
  }, [loadNotifications]);

  const beginRetry = (notification) => {
    setNotice('');
    setRetryTargetId(notification.id);
    setRetryReason('');
    setConfirmUnknown(false);
  };

  const submitRetry = async (notification) => {
    if (!notification?.id || retryReason.trim().length < 3) return;
    if (notification.status === 'UNKNOWN' && !confirmUnknown) return;

    setRetrying(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/pendaftar/status-notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          notification_id: notification.id,
          confirm_unknown: notification.status === 'UNKNOWN' && confirmUnknown,
          reason: retryReason.trim()
        })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.message || 'Retry notifikasi ditolak.');
      }

      setNotice('Notifikasi berhasil dimasukkan kembali ke antrean Bot.');
      setRetryTargetId('');
      setRetryReason('');
      setConfirmUnknown(false);
      await loadNotifications();
    } catch (retryError) {
      setError(retryError?.message || 'Gagal memasukkan notifikasi ke antrean.');
    } finally {
      setRetrying(false);
    }
  };

  if (!canView) return null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h4 className="text-xs font-extrabold uppercase text-[#06315b]">Riwayat Notifikasi WhatsApp</h4>
          <p className="mt-1 text-[10px] text-slate-500">
            Status pengiriman notifikasi perubahan pendaftaran/pembayaran.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadNotifications()}
          disabled={loading || retrying}
          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-[10px] font-bold text-slate-700 disabled:opacity-50"
        >
          Muat Ulang
        </button>
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-800">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700">
          {error}
        </p>
      )}
      {loading && <p className="text-xs text-slate-500">Memuat riwayat notifikasi...</p>}

      {!loading && notifications.length === 0 && (
        <p className="text-xs text-slate-500">Belum ada notifikasi perubahan status.</p>
      )}

      <div className="space-y-2">
        {notifications.map((notification) => {
          const retryable = ['FAILED', 'UNKNOWN'].includes(notification.status);
          const retryOpen = retryTargetId === notification.id;
          const isUnknown = notification.status === 'UNKNOWN';

          return (
            <div key={notification.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-slate-800">{notification.status_label}</p>
                <span className={`rounded-full px-2 py-1 text-[10px] font-bold ${
                  notification.status === 'SENT'
                    ? 'bg-emerald-100 text-emerald-800'
                    : notification.status === 'UNKNOWN' || notification.status === 'FAILED'
                      ? 'bg-amber-100 text-amber-900'
                      : 'bg-slate-200 text-slate-700'
                }`}>
                  {STATUS_LABELS[notification.status] || notification.status}
                </span>
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-slate-500">
                <span>Dibuat: {new Date(notification.created_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}</span>
                <span>Percobaan: {notification.attempts || 0}</span>
                <span>Retry manual: {notification.manual_retry_count || 0}/3</span>
                {notification.sent_at && <span>Terkirim: {new Date(notification.sent_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}</span>}
              </div>
              {notification.last_error && (
                <p className="break-words text-[10px] text-red-700">{notification.last_error}</p>
              )}

              {retryable && canRetry && (
                <div className="space-y-2">
                  {!retryOpen ? (
                    <button
                      type="button"
                      disabled={(notification.manual_retry_count || 0) >= 3 || retrying}
                      onClick={() => beginRetry(notification)}
                      className="rounded-lg border border-amber-500 px-3 py-1.5 text-[10px] font-bold text-amber-900 disabled:opacity-50"
                    >
                      Siapkan Kirim Ulang
                    </button>
                  ) : (
                    <div className="rounded-lg border border-amber-200 bg-white p-2.5 space-y-2">
                      {isUnknown && (
                        <label className="flex items-start gap-2 text-[10px] text-amber-900">
                          <input
                            type="checkbox"
                            checked={confirmUnknown}
                            onChange={(event) => setConfirmUnknown(event.target.checked)}
                            className="mt-0.5"
                          />
                          Saya sudah memeriksa chat WhatsApp penerima dan memastikan pesan sebelumnya belum diterima. Saya memahami bahwa pengiriman sebelumnya mungkin sebenarnya berhasil.
                        </label>
                      )}
                      <textarea
                        rows={2}
                        value={retryReason}
                        onChange={(event) => setRetryReason(event.target.value)}
                        maxLength={1000}
                        placeholder="Alasan kirim ulang (wajib, minimal 3 karakter)"
                        className="w-full rounded-lg border border-slate-300 p-2 text-xs"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={retrying || retryReason.trim().length < 3 || (isUnknown && !confirmUnknown)}
                          onClick={() => void submitRetry(notification)}
                          className="rounded-lg bg-amber-700 px-3 py-1.5 text-[10px] font-bold text-white disabled:opacity-50"
                        >
                          {retrying ? 'Memproses...' : 'Konfirmasi & Antrekan'}
                        </button>
                        <button
                          type="button"
                          disabled={retrying}
                          onClick={() => beginRetry({ id: '' })}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-[10px] font-bold text-slate-600 disabled:opacity-50"
                        >
                          Batal
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
