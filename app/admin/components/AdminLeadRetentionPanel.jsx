'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

const CONFIRMATION_PHRASE = 'HAPUS DATA';

const BLOCK_LABELS = {
  LEGAL_HOLD: 'Legal hold aktif',
  HUMAN_HANDOVER: 'Percakapan masih ditangani Admin',
  ACTIVE_OR_FUTURE_SCHEDULE: 'Ada jadwal konsultasi aktif/akan datang',
  BOOKING_NOTIFICATION_UNRESOLVED: 'Ada notifikasi jadwal yang belum terselesaikan',
  REGISTRATION_OR_FINANCIAL_ARTIFACT: 'Ada data pendaftaran atau transaksi yang wajib dipertahankan',
  REGISTRATION_STATUS_CHANGED: 'Status sudah berubah dari lead',
  REGISTRATION_CREATED_AFTER_PREVIEW: 'Lead baru masuk proses pendaftaran setelah preview',
  PROFILE_NOT_FOUND: 'Profil lead tidak ditemukan',
  LEAD_IDENTITY_NOT_FOUND: 'Identitas lead tidak ditemukan',
  RECENT_ACTIVITY_AFTER_PREVIEW: 'Ada aktivitas baru setelah preview',
  HOLD_RELEASED_REFRESH_REQUIRED: 'Legal hold dilepas; preview baru diperlukan'
};

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Waktu tidak valid';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(date) + ' WIB';
}

function statusLabel(status) {
  const labels = {
    PREVIEW: 'Preview menunggu approval',
    APPROVED: 'Disetujui — menunggu eksekusi',
    EXECUTED: 'Eksekusi selesai',
    NO_CANDIDATES: 'Tidak ada kandidat',
    EXPIRED: 'Preview kedaluwarsa'
  };
  return labels[status] || status || '—';
}

function itemStatusLabel(item) {
  if (item.status === 'ELIGIBLE') return 'Layak dihapus setelah approval';
  if (item.status === 'BLOCKED') return 'Ditahan';
  if (item.status === 'STALE') return 'Aktivitas berubah — perlu preview baru';
  if (item.status === 'DELETED') return 'Data utama dihapus';
  return item.status;
}

export default function AdminLeadRetentionPanel() {
  const [batches, setBatches] = useState([]);
  const [snapshot, setSnapshot] = useState(null);
  const [selectedBatchId, setSelectedBatchId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reason, setReason] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [holdReasons, setHoldReasons] = useState({});

  const load = useCallback(async (batchId = '', offset = 0) => {
    setLoading(true);
    setError('');
    try {
      const queryParts = ['offset=' + String(offset)];
      if (batchId) queryParts.unshift('batch_id=' + encodeURIComponent(batchId));
      const response = await fetch('/api/admin/lead-retention?' + queryParts.join('&'), { cache: 'no-store' });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.message || 'Gagal memuat data retensi lead.');
      }
      const nextBatches = result.batches || [];
      setBatches(nextBatches);
      setSnapshot(result.snapshot || null);
      const nextId = result.snapshot?.batch?.id || '';
      setSelectedBatchId(nextId);
    } catch (loadError) {
      setError(loadError.message || 'Gagal memuat data retensi lead.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const task = Promise.resolve().then(() => load());
    return () => { void task.catch(() => {}); };
  }, [load]);

  const items = snapshot?.items || [];
  const batch = snapshot?.batch || null;
  const canManageBatch = ['PREVIEW', 'APPROVED'].includes(batch?.status);
  const counts = useMemo(() => ({
    eligible: Number(snapshot?.status_counts?.eligible || 0),
    blocked: Number(snapshot?.status_counts?.blocked || 0),
    deleted: Number(snapshot?.status_counts?.deleted || 0),
    stale: Number(snapshot?.status_counts?.stale || 0)
  }), [snapshot?.status_counts]);

  const submitAction = async (action, extra = {}) => {
    if (!reason.trim() || reason.trim().length < 5) {
      setError('Alasan tindakan wajib diisi minimal 5 karakter.');
      return;
    }
    setBusy(action);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/lead-retention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          reason: reason.trim(),
          batch_id: batch?.id || selectedBatchId || undefined,
          ...extra
        })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.message || 'Tindakan retensi gagal.');
      }
      if (action === 'EXECUTE') {
        const storage = result.storage || {};
        setNotice(
          'Eksekusi tercatat. Storage: ' + (storage.completed || 0) +
          ' berhasil, ' + (storage.failed || 0) + ' gagal, ' +
          (storage.remaining || 0) + ' masih menunggu.'
        );
        setConfirmation('');
      } else if (action === 'RETRY_STORAGE') {
        const storage = result.storage || {};
        setNotice(
          'Retry Storage selesai: ' + (storage.completed || 0) +
          ' berhasil, ' + (storage.failed || 0) + ' gagal, ' +
          (storage.remaining || 0) + ' masih menunggu.'
        );
      } else {
        setNotice(result.message || 'Tindakan berhasil.');
      }
      await load(action === 'REFRESH' ? '' : (batch?.id || selectedBatchId));
    } catch (actionError) {
      setError(actionError.message || 'Tindakan retensi gagal.');
    } finally {
      setBusy('');
    }
  };

  const submitHold = async (item, hold) => {
    const itemReason = (holdReasons[item.id] || '').trim();
    if (itemReason.length < 5) {
      setError('Alasan legal hold minimal 5 karakter.');
      return;
    }
    setBusy('HOLD:' + item.id);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/lead-retention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: hold ? 'HOLD' : 'RELEASE_HOLD',
          batch_id: batch?.id,
          batch_item_id: item.id,
          reason: itemReason
        })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) {
        throw new Error(result?.message || 'Perubahan legal hold gagal.');
      }
      setNotice(hold
        ? 'Legal hold aktif. Item ini tidak akan dihapus.'
        : 'Legal hold dilepas. Batch lama kedaluwarsa; buat preview baru sebelum approval.');
      setHoldReasons((current) => ({ ...current, [item.id]: '' }));
      await load(batch?.id || selectedBatchId);
    } catch (actionError) {
      setError(actionError.message || 'Perubahan legal hold gagal.');
    } finally {
      setBusy('');
    }
  };

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <section className="rounded-2xl border-t-4 border-[#06315b] bg-white p-4 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-extrabold text-[#06315b]">Retensi dan Penghapusan Data Lead</h2>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-600">
              Lead yang tidak menjadi pendaftar masuk masa retensi 12 bulan sejak aktivitas terakhir.
              Sistem hanya menyiapkan preview terjadwal; penghapusan memerlukan approval dan eksekusi Super Admin.
            </p>
          </div>
          <button type="button" onClick={() => void load()} disabled={loading || Boolean(busy)}
            className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-[#06315b] disabled:opacity-50">
            {loading ? 'Memuat…' : 'Refresh'}
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-semibold text-slate-500">Retensi</p>
            <p className="mt-1 text-xl font-extrabold text-[#06315b]">12 bulan</p>
            <p className="mt-1 text-[11px] text-slate-500">Sejak interaksi terakhir, bukan sejak lead pertama masuk.</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-semibold text-slate-500">Aturan aman</p>
            <p className="mt-1 text-sm font-extrabold text-[#06315b]">Default deny</p>
            <p className="mt-1 text-[11px] text-slate-500">Human handover, jadwal aktif, dan jejak transaksi memblokir penghapusan.</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="text-[11px] font-semibold text-slate-500">Persetujuan</p>
            <p className="mt-1 text-sm font-extrabold text-[#06315b]">Super Admin</p>
            <p className="mt-1 text-[11px] text-slate-500">Approval dan eksekusi adalah dua tindakan terpisah.</p>
          </div>
        </div>

        {error && <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</p>}
        {notice && <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">{notice}</p>}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-extrabold text-[#06315b]">Preview batch retensi</h3>
            <p className="mt-1 text-[11px] text-slate-500">Preview cron harian tidak menghapus data. Refresh manual membuat perhitungan kandidat terbaru.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <select value={selectedBatchId} onChange={(event) => void load(event.target.value)}
              className="max-w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs">
              <option value="">Pilih batch terbaru</option>
              {batches.map((item) => (
                <option key={item.id} value={item.id}>
                  {formatDate(item.created_at)} · {item.status}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => void submitAction('REFRESH')}
              disabled={Boolean(busy) || loading}
              className="rounded-lg bg-[#06315b] px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
              Buat preview baru
            </button>
          </div>
        </div>

        <label className="mt-4 block text-xs font-semibold text-slate-700">
          Alasan tindakan administratif (wajib)
          <input value={reason} onChange={(event) => setReason(event.target.value)}
            minLength={5} maxLength={500}
            placeholder="Contoh: review retensi berkala sesuai PRD v1.0"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
          <span className="mt-1 block text-[10px] font-normal text-slate-500">Alasan ini disimpan bersama audit approval atau eksekusi.</span>
        </label>

        {loading && !batch ? (
          <p className="py-8 text-center text-sm text-slate-500">Memuat batch retensi…</p>
        ) : !batch ? (
          <p className="mt-4 rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
            Belum ada preview. Isi alasan lalu pilih “Buat preview baru”.
          </p>
        ) : (
          <>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3">
              <div>
                <p className="text-[11px] text-slate-500">Status batch</p>
                <p className="text-sm font-extrabold text-[#06315b]">{statusLabel(batch.status)}</p>
                <p className="mt-1 text-[10px] text-slate-500">Cutoff: {formatDate(batch.cutoff_at)} · Dibuat: {formatDate(batch.created_at)}</p>
              </div>
              <p className="break-all font-mono text-[10px] text-slate-400">ID {batch.id}</p>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
              <div className="rounded-lg border border-slate-200 p-3"><p className="text-[10px] text-slate-500">Layak (terkini)</p><p className="text-xl font-extrabold text-[#06315b]">{counts.eligible}</p></div>
              <div className="rounded-lg border border-slate-200 p-3"><p className="text-[10px] text-slate-500">Ditahan</p><p className="text-xl font-extrabold text-amber-700">{counts.blocked}</p></div>
              <div className="rounded-lg border border-slate-200 p-3"><p className="text-[10px] text-slate-500">Sudah diproses</p><p className="text-xl font-extrabold text-emerald-700">{counts.deleted}</p></div>
              <div className="rounded-lg border border-slate-200 p-3"><p className="text-[10px] text-slate-500">Perlu preview baru</p><p className="text-xl font-extrabold text-rose-700">{counts.stale}</p></div>
            </div>

            {batch.preview_summary?.blocked_by_reason && (
              <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
                <p className="text-xs font-extrabold text-amber-900">Alasan pemblokiran saat preview</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {Object.entries(batch.preview_summary.blocked_by_reason).map(([key, value]) => (
                    <span key={key} className="rounded-full bg-white px-3 py-1 text-[10px] font-semibold text-amber-900">
                      {(BLOCK_LABELS[key] || key) + ': ' + value}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => void submitAction('APPROVE')}
                disabled={Boolean(busy) || batch.status !== 'PREVIEW' || counts.eligible < 1}
                className="rounded-lg border border-[#06315b] px-3 py-2 text-xs font-bold text-[#06315b] disabled:opacity-40">
                {busy === 'APPROVE' ? 'Memproses…' : 'Setujui batch'}
              </button>
              <button type="button" onClick={() => void submitAction('EXECUTE', { confirmation })}
                disabled={Boolean(busy) || batch.status !== 'APPROVED' || confirmation !== CONFIRMATION_PHRASE}
                className="rounded-lg bg-rose-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-40">
                {busy === 'EXECUTE' ? 'Menghapus…' : 'Eksekusi penghapusan'}
              </button>
              {(snapshot.storage?.pending > 0 || snapshot.storage?.failed > 0) && (
                <button type="button" onClick={() => void submitAction('RETRY_STORAGE')}
                  disabled={Boolean(busy)}
                  className="rounded-lg border border-amber-500 px-3 py-2 text-xs font-bold text-amber-800 disabled:opacity-40">
                  {busy === 'RETRY_STORAGE' ? 'Membersihkan…' : 'Retry pembersihan Storage'}
                </button>
              )}
            </div>

            {batch.status === 'APPROVED' && (
              <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3">
                <p className="text-xs font-extrabold text-rose-900">Konfirmasi eksekusi dua tahap</p>
                <p className="mt-1 text-[11px] text-rose-800">Eksekusi menghapus data personal lead yang tetap memenuhi syarat setelah pemeriksaan ulang. Ketik persis HAPUS DATA untuk membuka tombol eksekusi.</p>
                <input value={confirmation} onChange={(event) => setConfirmation(event.target.value)}
                  maxLength={30} placeholder="Ketik HAPUS DATA"
                  className="mt-2 w-full rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm" />
              </div>
            )}

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-slate-200 p-3">
                <p className="text-[10px] text-slate-500">Storage menunggu</p>
                <p className="text-lg font-extrabold text-[#06315b]">{snapshot.storage?.pending || 0}</p>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <p className="text-[10px] text-slate-500">Storage gagal</p>
                <p className="text-lg font-extrabold text-rose-700">{snapshot.storage?.failed || 0}</p>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <p className="text-[10px] text-slate-500">Storage selesai</p>
                <p className="text-lg font-extrabold text-emerald-700">{snapshot.storage?.done || 0}</p>
              </div>
            </div>
          </>
        )}
      </section>

      {batch && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="mb-3">
            <h3 className="text-sm font-extrabold text-[#06315b]">Daftar kandidat dan legal hold</h3>
            <p className="mt-1 text-[11px] text-slate-500">Nomor WhatsApp dimasking. Item yang ditahan tidak akan dieksekusi; pelepasan legal hold memerlukan preview baru.</p>
          </div>
          {snapshot.items_count > 0 && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-slate-500">
                Menampilkan {snapshot.items_offset + 1}–{Math.min(snapshot.items_offset + items.length, snapshot.items_count)} dari {snapshot.items_count} item.
              </p>
              <div className="flex gap-2">
                <button type="button"
                  onClick={() => void load(batch.id, Math.max(0, snapshot.items_offset - snapshot.items_page_size))}
                  disabled={loading || snapshot.items_offset === 0}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-40">
                  Sebelumnya
                </button>
                <button type="button"
                  onClick={() => void load(batch.id, snapshot.items_offset + snapshot.items_page_size)}
                  disabled={loading || snapshot.items_offset + items.length >= snapshot.items_count}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-40">
                  Berikutnya
                </button>
              </div>
            </div>
          )}
          {items.length === 0 ? (
            <p className="rounded-lg bg-slate-50 p-4 text-center text-xs text-slate-500">Tidak ada item dalam batch ini.</p>
          ) : (
            <div className="space-y-3">
              {items.map((item) => {
                const activeHold = item.block_reason === 'LEGAL_HOLD';
                const editableHold = canManageBatch && item.status !== 'DELETED';
                return (
                  <article key={item.id} className="rounded-xl border border-slate-200 p-3 sm:p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-sm font-bold text-[#06315b]">{item.phone_masked || 'Identitas tidak tersedia'}</p>
                        <p className="mt-1 text-[10px] text-slate-500">{item.entity_type === 'PROFILE_ONLY' ? 'Profil lead tanpa record pendaftar' : 'Record lead di Portal'} · Aktivitas terakhir: {formatDate(item.last_activity_at)}</p>
                      </div>
                      <span className="rounded-full bg-slate-100 px-3 py-1 text-[10px] font-bold text-slate-700">{itemStatusLabel(item)}</span>
                    </div>
                    {item.block_reason && (
                      <p className="mt-2 text-[11px] text-amber-800">{BLOCK_LABELS[item.block_reason] || item.block_reason}</p>
                    )}
                    {item.opt_out && (
                      <p className="mt-2 text-[11px] font-semibold text-blue-800">Pernah opt-out. Jika data lain dihapus, profil suppression minimal dipertahankan.</p>
                    )}
                    {editableHold && (
                      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
                        <input value={holdReasons[item.id] || ''}
                          onChange={(event) => setHoldReasons((current) => ({ ...current, [item.id]: event.target.value }))}
                          maxLength={500}
                          placeholder={activeHold ? 'Alasan pelepasan legal hold' : 'Alasan legal hold (opsional untuk penghapusan rutin)'}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                        {activeHold ? (
                          <button type="button" onClick={() => void submitHold(item, false)}
                            disabled={Boolean(busy)}
                            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 disabled:opacity-40">
                            Lepas legal hold
                          </button>
                        ) : (
                          <button type="button" onClick={() => void submitHold(item, true)}
                            disabled={Boolean(busy)}
                            className="rounded-lg border border-amber-500 px-3 py-2 text-xs font-bold text-amber-800 disabled:opacity-40">
                            Aktifkan legal hold
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {snapshot?.deletion_logs?.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <h3 className="text-sm font-extrabold text-[#06315b]">Deletion log</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-xs">
              <thead><tr className="border-b border-slate-200 text-slate-500"><th className="py-2 pr-3">Waktu</th><th className="py-2 pr-3">Jenis</th><th className="py-2 pr-3">Suppression</th><th className="py-2 pr-3">Objek Storage</th><th className="py-2">Domain data</th></tr></thead>
              <tbody>
                {snapshot.deletion_logs.map((log) => (
                  <tr key={log.id} className="border-b border-slate-100 align-top">
                    <td className="py-2 pr-3">{formatDate(log.deleted_at)}</td>
                    <td className="py-2 pr-3">{log.source_entity_type}</td>
                    <td className="py-2 pr-3">{log.retained_as_suppression ? 'Minimal opt-out disimpan' : 'Tidak'}</td>
                    <td className="py-2 pr-3">{log.storage_objects_queued}</td>
                    <td className="py-2">{(log.deleted_tables || []).join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-[11px] leading-5 text-amber-900">
        <p className="font-extrabold">Batasan dan perlindungan</p>
        <p className="mt-1">Record pendaftar, pembayaran, invoice, kuitansi, refund, progres layanan, percakapan HUMAN, dan jadwal mendatang tidak dihapus oleh workflow ini. Jejak transaksi/audit yang wajib disimpan tetap dipertahankan.</p>
        <p className="mt-1">Storage diproses melalui antrean retry. Salinan backup dikelola sesuai siklus retensi backup Supabase; penghapusan per objek dari backup historis tidak dijanjikan oleh fitur ini dan perlu kebijakan backup tersendiri.</p>
      </section>
    </main>
  );
}
