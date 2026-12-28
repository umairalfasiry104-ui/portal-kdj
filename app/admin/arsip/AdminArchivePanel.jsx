'use client';

import { useCallback, useEffect, useState } from 'react';

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Jakarta'
  }).format(date);
}

function archiveSourceLabel(source) {
  if (source === 'AUTO_INACTIVE_30D') return 'Auto-Archive';
  if (source === 'MANUAL_ADMIN') return 'Manual Admin';
  return source || '—';
}

async function readResponse(response, fallbackMessage) {
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success) {
    throw new Error(result?.message || fallbackMessage);
  }
  return result;
}

async function fetchArchivePage(targetPage) {
  const response = await fetch('/api/admin/archive?page=' + targetPage + '&limit=50', {
    method: 'GET',
    cache: 'no-store'
  });
  const result = await readResponse(response, 'Gagal memuat daftar arsip.');
  return {
    rows: Array.isArray(result.data) ? result.data : [],
    pagination: result.pagination || { page: targetPage, limit: 50, total: 0, total_pages: 1 }
  };
}

export default function AdminArchivePanel() {
  const [rows, setRows] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 50, total: 0, total_pages: 1 });
  const [page, setPage] = useState(1);
  const [inactiveDays, setInactiveDays] = useState('30');
  const [preview, setPreview] = useState(null);
  const [expandedAuditId, setExpandedAuditId] = useState(null);
  const [restoreId, setRestoreId] = useState(null);
  const [restoreReason, setRestoreReason] = useState('');
  const [loadingList, setLoadingList] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const reloadArchive = useCallback(async (targetPage = page) => {
    setLoadingList(true);
    setError('');
    try {
      const next = await fetchArchivePage(targetPage);
      setRows(next.rows);
      setPagination(next.pagination);
    } catch (loadError) {
      setError(loadError.message || 'Gagal memuat daftar arsip.');
    } finally {
      setLoadingList(false);
    }
  }, [page]);

  useEffect(() => {
    let cancelled = false;

    async function loadInitialOrPage() {
      try {
        const next = await fetchArchivePage(page);
        if (cancelled) return;
        setRows(next.rows);
        setPagination(next.pagination);
      } catch (loadError) {
        if (cancelled) return;
        setError(loadError.message || 'Gagal memuat daftar arsip.');
      } finally {
        if (!cancelled) {
          setLoadingList(false);
        }
      }
    }

    void loadInitialOrPage();

    return () => {
      cancelled = true;
    };
  }, [page]);

  const handlePageChange = (nextPage) => {
    if (nextPage === page || loadingList) return;
    setLoadingList(true);
    setError('');
    setPage(nextPage);
  };

  const handlePreview = async (event) => {
    event.preventDefault();
    const days = Number(inactiveDays);
    if (!Number.isSafeInteger(days) || days < 30) {
      setError('Hari tidak aktif harus berupa bilangan bulat minimal 30.');
      return;
    }

    setBusyAction('preview');
    setError('');
    setNotice('');
    setPreview(null);
    try {
      const response = await fetch('/api/admin/archive/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inactiveDays: days, limit: 100 })
      });
      const result = await readResponse(response, 'Preview calon Auto-Archive gagal.');
      setPreview(result.data);
      setNotice('Preview selesai. Belum ada akun yang diarsipkan.');
    } catch (previewError) {
      setError(previewError.message || 'Preview calon Auto-Archive gagal.');
    } finally {
      setBusyAction('');
    }
  };

  const handleRun = async () => {
    const days = Number(inactiveDays);
    if (!preview || preview.inactive_days !== days) {
      setError('Jalankan Preview terlebih dahulu untuk parameter hari yang sama.');
      return;
    }

    const confirmed = window.confirm(
      'Konfirmasi eksekusi Auto-Archive untuk calon OTP-only yang lolos whitelist? Tindakan ini melakukan soft-archive dan mencatat audit.'
    );
    if (!confirmed) return;

    setBusyAction('run');
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/archive/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inactiveDays: days, limit: 100, confirm: true })
      });
      const result = await readResponse(response, 'Eksekusi Auto-Archive gagal.');
      setNotice('Auto-Archive selesai. Jumlah akun yang diarsipkan: ' + result.archived_count + '.');
      setPreview(null);
      await reloadArchive(page);
    } catch (runError) {
      setError(runError.message || 'Eksekusi Auto-Archive gagal.');
    } finally {
      setBusyAction('');
    }
  };

  const handleRestore = async (event) => {
    event.preventDefault();
    if (!restoreId || restoreReason.trim().length < 3) {
      setError('Alasan Restore wajib diisi minimal 3 karakter.');
      return;
    }

    const confirmed = window.confirm(
      'Pulihkan akun ini ke daftar aktif? Metadata arsip akan dibersihkan dan histori audit tetap disimpan.'
    );
    if (!confirmed) return;

    setBusyAction('restore');
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/archive/' + encodeURIComponent(restoreId) + '/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: restoreReason.trim() })
      });
      await readResponse(response, 'Restore akun terarsip gagal.');
      setNotice('Akun berhasil dipulihkan. Event RESTORED tercatat pada histori audit.');
      setRestoreId(null);
      setRestoreReason('');
      await reloadArchive(page);
    } catch (restoreError) {
      setError(restoreError.message || 'Restore akun terarsip gagal.');
    } finally {
      setBusyAction('');
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
        <h2 className="text-base font-extrabold text-[#06315b]">Kebijakan Arsip</h2>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm leading-6 text-slate-700">
          <li>Whitelist ketat hanya akun OTP-only tanpa aktivitas sama sekali dan memenuhi seluruh predicate migrasi #17.</li>
          <li>Auto-Archive hanya melakukan soft-archive. Data akun dan histori audit tidak dihapus permanen.</li>
          <li>Auto-unarchive saat login OTP berhasil atau chat WhatsApp inbound asli sudah aktif secara lokal (D-06c); worker, outbox, dan Follow Up bukan pemicu.</li>
          <li>Seluruh menu dan API halaman Arsip hanya tersedia untuk Super Admin.</li>
        </ul>
      </section>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-extrabold text-[#06315b]">Preview Calon Auto-Archive</h2>
            <p className="mt-1 text-sm text-slate-600">Dry-run read-only. Preview tidak mengubah data.</p>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-600">Batas aman: 100 akun</span>
        </div>

        <form onSubmit={handlePreview} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1 block text-xs font-bold text-slate-600">Hari tidak aktif (minimal 30)</span>
            <input
              type="number"
              min="30"
              step="1"
              required
              value={inactiveDays}
              onChange={(event) => {
                setInactiveDays(event.target.value);
                setPreview(null);
              }}
              className="w-44 rounded-xl border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
            />
          </label>
          <button
            type="submit"
            disabled={busyAction !== ''}
            className="rounded-xl bg-[#06315b] px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#0a477f] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === 'preview' ? 'Memuat Preview…' : 'Preview Dry-Run'}
          </button>
        </form>

        {preview && (
          <div className="mt-5 space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Total calon eligible</p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums text-[#06315b]">{preview.total_candidates ?? 0}</p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Ditampilkan</p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums text-[#06315b]">{preview.returned_candidates ?? 0}</p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3">
                <p className="text-xs text-slate-500">Cutoff</p>
                <p className="mt-1 text-sm font-bold text-[#06315b]">{formatDate(preview.cutoff)}</p>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-3">No. WhatsApp</th>
                    <th className="px-3 py-3">Dibuat</th>
                    <th className="px-3 py-3">Login terakhir</th>
                    <th className="px-3 py-3">Aktivitas terakhir</th>
                    <th className="px-3 py-3">Tidak aktif sejak</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(preview.candidates || []).map((candidate) => (
                    <tr key={candidate.pendaftar_id}>
                      <td className="whitespace-nowrap px-3 py-3 font-semibold text-slate-800">{candidate.no_wa}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-slate-600">{formatDate(candidate.created_at)}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-slate-600">{formatDate(candidate.last_login_at)}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-slate-600">{formatDate(candidate.last_activity_at)}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-slate-600">{formatDate(candidate.inactive_since)}</td>
                    </tr>
                  ))}
                  {(preview.candidates || []).length === 0 && (
                    <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-500">Tidak ada calon yang memenuhi whitelist.</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-slate-500">Preview bukan otorisasi permanen. RPC akan memeriksa ulang eligibility di bawah row lock.</p>
              <button
                type="button"
                onClick={handleRun}
                disabled={busyAction !== '' || Number(preview.total_candidates || 0) === 0}
                className="rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-extrabold text-[#062b50] transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyAction === 'run' ? 'Menjalankan…' : 'Jalankan Auto-Archive'}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-extrabold text-[#06315b]">Daftar Akun Terarsip</h2>
            <p className="mt-1 text-sm text-slate-600">Data ringkas bersifat read-only. Restore selalu memerlukan alasan dan menulis event audit.</p>
          </div>
          <button
            type="button"
            onClick={() => void reloadArchive(page)}
            disabled={loadingList}
            className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-bold text-[#06315b] hover:bg-slate-50 disabled:opacity-50"
          >
            {loadingList ? 'Memuat…' : 'Refresh'}
          </button>
        </div>

        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-3">No. WhatsApp / ID</th>
                <th className="px-3 py-3">Status pendaftaran</th>
                <th className="px-3 py-3">Status pembayaran</th>
                <th className="px-3 py-3">Diarsipkan</th>
                <th className="px-3 py-3">Sumber</th>
                <th className="px-3 py-3">Alasan</th>
                <th className="px-3 py-3">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => (
                <tr key={row.id} className="align-top">
                  <td className="whitespace-nowrap px-3 py-3">
                    <div className="font-bold text-slate-800">{row.no_wa || '—'}</div>
                    <div className="mt-1 font-mono text-[10px] text-slate-400">{row.id}</div>
                    <div className="mt-1 text-[11px] text-slate-500">Dibuat: {formatDate(row.created_at)}</div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-slate-600">{row.status_pendaftaran || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-3 text-slate-600">{row.status_pembayaran || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-3 text-slate-600">{formatDate(row.archived_at)}</td>
                  <td className="whitespace-nowrap px-3 py-3 text-slate-600">{archiveSourceLabel(row.archive_source)}</td>
                  <td className="max-w-xs px-3 py-3 text-slate-600">{row.archive_reason || '—'}</td>
                  <td className="min-w-48 px-3 py-3">
                    <div className="flex flex-col items-start gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedAuditId(expandedAuditId === row.id ? null : row.id)}
                        className="text-left text-xs font-bold text-[#07518a] underline underline-offset-2"
                      >
                        {expandedAuditId === row.id ? 'Tutup Histori Audit' : 'Lihat Histori Audit'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRestoreId(restoreId === row.id ? null : row.id);
                          setRestoreReason('');
                          setError('');
                        }}
                        className="rounded-lg border border-amber-400 px-3 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-50"
                      >
                        Restore
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {loadingList && rows.length === 0 && (
                <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-500">Memuat daftar arsip…</td></tr>
              )}
              {!loadingList && rows.length === 0 && (
                <tr><td colSpan={7} className="px-3 py-8 text-center text-slate-500">Belum ada akun terarsip pada halaman ini.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        {rows.map((row) => (
          expandedAuditId === row.id && (
            <div key={'audit-' + row.id} className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <h3 className="text-sm font-extrabold text-[#06315b]">Histori Audit — {row.no_wa || row.id}</h3>
              {(row.audit_events || []).length === 0 ? (
                <p className="mt-2 text-sm text-slate-500">Belum ada event audit yang tersedia.</p>
              ) : (
                <ol className="mt-3 space-y-3">
                  {row.audit_events.map((audit) => (
                    <li key={audit.id} className="border-l-2 border-amber-400 pl-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <strong className="text-slate-800">{audit.action}</strong>
                        <span className="text-slate-500">{audit.source}</span>
                        <span className="text-slate-500">{audit.actor_role || 'System'}</span>
                        <span className="text-slate-500">{formatDate(audit.created_at)}</span>
                      </div>
                      <p className="mt-1 text-sm text-slate-700">{audit.reason}</p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )
        ))}

        {restoreId && (
          <form onSubmit={handleRestore} className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
            <h3 className="text-sm font-extrabold text-[#06315b]">Restore Akun</h3>
            <p className="mt-1 text-xs text-slate-600">Akun ID: <span className="font-mono">{restoreId}</span></p>
            <label className="mt-3 block">
              <span className="mb-1 block text-xs font-bold text-slate-700">Alasan Restore (wajib, minimal 3 karakter)</span>
              <textarea
                value={restoreReason}
                onChange={(event) => setRestoreReason(event.target.value)}
                required
                minLength={3}
                maxLength={1000}
                rows={3}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
              />
            </label>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={busyAction !== '' || restoreReason.trim().length < 3}
                className="rounded-xl bg-[#06315b] px-4 py-2 text-sm font-bold text-white hover:bg-[#0a477f] disabled:opacity-50"
              >
                {busyAction === 'restore' ? 'Memulihkan…' : 'Konfirmasi Restore'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setRestoreId(null);
                  setRestoreReason('');
                }}
                disabled={busyAction !== ''}
                className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-white disabled:opacity-50"
              >
                Batal
              </button>
            </div>
          </form>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
          <span>Total terarsip: {pagination.total}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loadingList}
              onClick={() => handlePageChange(Math.max(1, page - 1))}
              className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold disabled:opacity-40"
            >
              Sebelumnya
            </button>
            <span>Halaman {pagination.page} / {pagination.total_pages}</span>
            <button
              type="button"
              disabled={page >= pagination.total_pages || loadingList}
              onClick={() => handlePageChange(Math.min(pagination.total_pages, page + 1))}
              className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold disabled:opacity-40"
            >
              Berikutnya
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
