'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

function statusClass(status) {
  if (status === 'OPEN') return 'bg-amber-100 text-amber-800';
  if (status === 'PAUSED') return 'bg-slate-100 text-slate-700';
  if (status === 'RESUMED' || status === 'CLOSED') return 'bg-emerald-100 text-emerald-700';
  if (status === 'UNKNOWN' || status === 'SEND_STARTED') return 'bg-rose-100 text-rose-700';
  return 'bg-slate-100 text-slate-700';
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
}

export default function AdminHandoverPanel({ adminUser }) {
  const canManage = adminUser?.role === 'Super Admin' || (Array.isArray(adminUser?.permissions) && adminUser.permissions.includes('handover.manage'));
  const [handovers, setHandovers] = useState([]);
  const [botChats, setBotChats] = useState([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [internalNote, setInternalNote] = useState('');
  const [reason, setReason] = useState('');
  const [resolution, setResolution] = useState('SENT');
  const [reconciliationNote, setReconciliationNote] = useState('');

  const reload = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/handovers', { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.message || 'Gagal memuat daftar handover.');
      setHandovers(data.handovers || []);
      setBotChats(data.bot_chats || []);
    } catch (loadError) {
      setError(loadError.message || 'Gagal memuat handover.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void reload();
    });
    return () => { cancelled = true; };
  }, [reload]);

  const activeHandovers = useMemo(
    () => handovers.filter((item) => ['OPEN', 'PAUSED'].includes(item.status)),
    [handovers]
  );
  const dueCount = activeHandovers.filter((item) => item.reminder_due).length;
  const unknownCount = handovers.filter((item) => item.escalation_needs_reconciliation).length;

  const loadMessages = async (item) => {
    setSelected(item);
    setMessages([]);
    setMessagesLoading(true);
    setError('');
    try {
      const response = await fetch('/api/admin/handovers/' + item.id + '/messages', { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.message || 'Histori percakapan gagal dimuat.');
      setMessages(data.messages || []);
    } catch (loadError) {
      setError(loadError.message || 'Histori percakapan gagal dimuat.');
    } finally {
      setMessagesLoading(false);
    }
  };

  const submitTransition = async (item, action) => {
    if (!canManage) return;
    const cleanReason = reason.trim();
    if (cleanReason.length < 3) {
      setError('Alasan perubahan wajib minimal 3 karakter.');
      return;
    }
    if (action === 'ACTIVATE_BOT' && cleanReason.length < 3) return;
    setSavingId(item.id);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/handovers/' + item.id + '/transition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          reason: cleanReason,
          resume_note: action === 'ACTIVATE_BOT' ? cleanReason : undefined,
          phone_local: item.phone_local
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.message || 'Perubahan handover gagal disimpan.');
      setNotice(action === 'ACTIVATE_BOT' ? 'Bot diaktifkan kembali dan episode handover ditutup.' : action === 'TAKE_OVER' ? 'Percakapan diambil alih Admin.' : 'Bot dijeda.');
      setReason('');
      await reload();
      if (selected?.id === item.id) await loadMessages(item);
    } catch (saveError) {
      setError(saveError.message || 'Perubahan handover gagal.');
    } finally {
      setSavingId(null);
    }
  };

  const markUnknown = async (item) => {
    if (!canManage) return;
    const note = reconciliationNote.trim();
    if (note.length < 5) {
      setError('Catatan penandaan UNKNOWN wajib minimal 5 karakter.');
      return;
    }
    setSavingId(item.id);
    setError('');
    try {
      const response = await fetch('/api/admin/handovers/' + item.id + '/transition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'MARK_UNKNOWN', reason: note, phone_local: item.phone_local })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.message || 'Status eskalasi gagal diperbarui.');
      setNotice('Eskalasi ditandai UNKNOWN. Tidak ada pengiriman ulang otomatis.');
      setReconciliationNote('');
      if (selected?.id === item.id) setSelected({ ...item, escalation_delivery_status: 'UNKNOWN', escalation_needs_reconciliation: true });
      await reload();
    } catch (saveError) {
      setError(saveError.message || 'Gagal menandai UNKNOWN.');
    } finally {
      setSavingId(null);
    }
  };

  const reconcile = async (item) => {
    if (!canManage) return;
    const note = reconciliationNote.trim();
    if (note.length < 5) {
      setError('Catatan rekonsiliasi wajib minimal 5 karakter.');
      return;
    }
    setSavingId(item.id);
    setError('');
    try {
      const response = await fetch('/api/admin/handovers/' + item.id + '/transition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'RECONCILE_UNKNOWN', resolution, note })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.message || 'Rekonsiliasi gagal.');
      setNotice('Status eskalasi direkonsiliasi manual menjadi ' + resolution + '.');
      setReconciliationNote('');
      if (selected?.id === item.id) setSelected({ ...item, escalation_delivery_status: resolution, escalation_needs_reconciliation: false });
      await reload();
    } catch (saveError) {
      setError(saveError.message || 'Rekonsiliasi gagal.');
    } finally {
      setSavingId(null);
    }
  };

  const saveInternalNote = async () => {
    if (!canManage) return;
    const note = internalNote.trim();
    if (!selected || !note) return;
    setSavingId(selected.id);
    setError('');
    try {
      const response = await fetch('/api/admin/handovers/' + selected.id + '/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body_text: note })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.message || 'Catatan internal gagal disimpan.');
      setInternalNote('');
      setNotice('Catatan internal tersimpan di histori Portal; WhatsApp tidak dikirim.');
      await loadMessages(selected);
    } catch (saveError) {
      setError(saveError.message || 'Catatan internal gagal disimpan.');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <section className="mx-auto max-w-7xl space-y-4 p-4 sm:p-6">
      <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-extrabold text-[#06315b]">Kontrol Handover & Histori Percakapan</h2>
            <p className="mt-1 text-sm text-slate-600">Akses kontrol hanya untuk Super Admin dan Admin Konsultan.</p>
          </div>
          <button type="button" onClick={() => { setLoading(true); void reload(); }} disabled={loading}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            {loading ? 'Memuat…' : 'Refresh'}
          </button>
        </div>
        {dueCount > 0 && (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-bold text-amber-900">
            Pengingat Handover &gt;2 jam: {dueCount} episode membutuhkan tindak lanjut.
          </div>
        )}
        {unknownCount > 0 && (
          <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-semibold text-rose-800">
            {unknownCount} eskalasi berstatus UNKNOWN / SEND_STARTED dan membutuhkan rekonsiliasi manual. Sistem tidak mengirim ulang otomatis.
          </div>
        )}
        {error && <p role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
        {notice && <p role="status" className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      </header>

      {botChats.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="mb-1 font-bold text-[#06315b]">Percakapan Bot aktif</h3>
          <p className="mb-3 text-xs text-slate-500">Pendaftar yang masih ditangani Bot dan belum memiliki episode handover terbuka. Ambil alih atau jeda langsung dari daftar ini.</p>
          <div className="space-y-3">
            {botChats.map((item) => (
              <article key={item.id} className="rounded-xl border border-slate-200 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-bold text-[#06315b]">{item.applicant_name}</div>
                    <div className="mt-1 font-mono text-xs text-slate-500">{item.phone_local}</div>
                    {item.last_message && <p className="mt-2 line-clamp-2 text-sm text-slate-700">Pesan terakhir: {item.last_message}</p>}
                    <p className="mt-1 text-xs text-slate-500">Aktivitas terakhir: {formatDate(item.updated_at)}</p>
                  </div>
                  <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">BOT</span>
                </div>
                <label className="mt-3 block text-xs font-bold text-slate-600">Alasan pengambilalihan / pause (wajib)</label>
                <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2}
                  className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm" maxLength={1000}
                  placeholder="Tulis alasan tindakan Admin…" />
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" disabled={!canManage || savingId === item.id}
                    onClick={() => void submitTransition(item, 'TAKE_OVER')}
                    className="rounded-lg bg-[#06315b] px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
                    Ambil Alih
                  </button>
                  <button type="button" disabled={!canManage || savingId === item.id}
                    onClick={() => void submitTransition(item, 'PAUSE_BOT')}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 disabled:opacity-50">
                    Pause Bot
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="mb-3 font-bold text-[#06315b]">Episode aktif</h3>
        {loading ? <p className="text-sm text-slate-500">Memuat episode…</p>
          : activeHandovers.length === 0 ? <p className="text-sm text-slate-500">Tidak ada episode handover aktif.</p>
          : <div className="space-y-3">
            {activeHandovers.map((item) => (
              <article key={item.id} className="rounded-xl border border-slate-200 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="font-bold text-[#06315b]">{item.applicant_name}</div>
                    <div className="mt-1 font-mono text-xs text-slate-500">{item.phone_local}</div>
                    <p className="mt-2 text-sm text-slate-700">{item.reason}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <span className={'rounded-full px-3 py-1 text-xs font-bold ' + statusClass(item.status)}>{item.status}</span>
                    <span className={'rounded-full px-3 py-1 text-xs font-bold ' + statusClass(item.escalation_delivery_status)}>Eskalasi: {item.escalation_delivery_status}</span>
                    {item.reminder_due && <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800">Pengingat &gt;2 jam</span>}
                  </div>
                </div>
                <div className="mt-3 grid gap-1 text-xs text-slate-500 sm:grid-cols-2">
                  <span>Mode percakapan: <strong>{item.chat_handler}</strong></span>
                  <span>Mulai: {formatDate(item.started_at)}</span>
                  <span>Pengingat terjadwal: {formatDate(item.reminder_due_at)}</span>
                  <span>Asal: {item.trigger_source}</span>
                </div>
                {item.escalation_last_error && <p className="mt-2 text-xs text-rose-700">Catatan eskalasi: {item.escalation_last_error}</p>}

                <div className="mt-4 space-y-2">
                  <label className="block text-xs font-bold text-slate-600">Alasan / catatan audit (wajib)</label>
                  <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2}
                    className="w-full rounded-lg border border-slate-300 p-2 text-sm" maxLength={1000}
                    placeholder="Tulis alasan perubahan status atau catatan resume…" />
                  <div className="flex flex-wrap gap-2">
                    {(item.chat_handler === 'HUMAN' || item.chat_handler === 'PAUSED') && (
                      <button type="button" disabled={!canManage || savingId === item.id}
                        onClick={() => void submitTransition(item, 'ACTIVATE_BOT')}
                        className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
                        Aktifkan Bot
                      </button>
                    )}
                    {(item.chat_handler === 'BOT' || item.chat_handler === 'PAUSED') && (
                      <button type="button" disabled={!canManage || savingId === item.id}
                        onClick={() => void submitTransition(item, 'TAKE_OVER')}
                        className="rounded-lg bg-[#06315b] px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
                        Ambil Alih
                      </button>
                    )}
                    {(item.chat_handler === 'BOT' || item.chat_handler === 'HUMAN') && (
                      <button type="button" disabled={!canManage || savingId === item.id}
                        onClick={() => void submitTransition(item, 'PAUSE_BOT')}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 disabled:opacity-50">
                        Pause Bot
                      </button>
                    )}
                    <button type="button" onClick={() => void loadMessages(item)}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50">
                      Histori Percakapan
                    </button>
                  </div>
                </div>

                {canManage && ['UNKNOWN', 'SEND_STARTED'].includes(item.escalation_delivery_status) && (
                  <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3">
                    <p className="text-xs font-bold text-rose-800">Preflight eskalasi ambigu — jangan kirim ulang otomatis.</p>
                    <textarea value={reconciliationNote} onChange={(event) => setReconciliationNote(event.target.value)} rows={2}
                      className="mt-2 w-full rounded border border-rose-200 bg-white p-2 text-sm" maxLength={1000}
                      placeholder="Catatan pengecekan manual bukti pengiriman (min. 5 karakter)…" />
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {item.escalation_delivery_status === 'SEND_STARTED' && (
                        <button type="button" disabled={savingId === item.id} onClick={() => void markUnknown(item)}
                          className="rounded bg-rose-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">Tandai UNKNOWN</button>
                      )}
                      {item.escalation_delivery_status === 'UNKNOWN' && (
                        <>
                          <select value={resolution} onChange={(event) => setResolution(event.target.value)}
                            className="rounded border border-rose-200 bg-white px-2 py-2 text-xs">
                            <option value="SENT">Terkonfirmasi terkirim</option>
                            <option value="FAILED">Terkonfirmasi gagal</option>
                          </select>
                          <button type="button" disabled={savingId === item.id} onClick={() => void reconcile(item)}
                            className="rounded bg-[#06315b] px-3 py-2 text-xs font-bold text-white disabled:opacity-50">Rekonsiliasi manual</button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>}
      </div>

      {handovers.some((item) => !['OPEN', 'PAUSED'].includes(item.status)) && (
        <details className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <summary className="cursor-pointer font-bold text-[#06315b]">Riwayat episode yang ditutup</summary>
          <div className="mt-3 space-y-2">
            {handovers.filter((item) => !['OPEN', 'PAUSED'].includes(item.status)).map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2 text-sm">
                <div><strong>{item.applicant_name}</strong><span className="ml-2 text-xs text-slate-500">{item.phone_local}</span><p className="text-xs text-slate-500">{item.reason}</p></div>
                <div className="flex items-center gap-2"><span className={'rounded-full px-2 py-1 text-xs font-bold ' + statusClass(item.status)}>{item.status}</span><button type="button" onClick={() => void loadMessages(item)} className="text-xs font-bold text-[#06315b] underline">Histori</button></div>
              </div>
            ))}
          </div>
        </details>
      )}

      {selected && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div><h3 className="font-bold text-[#06315b]">Histori Percakapan — {selected.applicant_name}</h3><p className="text-xs text-slate-500">{selected.phone_local}</p></div>
            <button type="button" onClick={() => { setSelected(null); setMessages([]); }} className="rounded border border-slate-300 px-3 py-1.5 text-xs font-bold">Tutup</button>
          </div>
          {canManage && !['OPEN', 'PAUSED'].includes(selected.status) && selected.escalation_needs_reconciliation && (
            <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3">
              <p className="text-xs font-bold text-rose-800">Eskalasi episode ini masih perlu rekonsiliasi manual.</p>
              <textarea value={reconciliationNote} onChange={(event) => setReconciliationNote(event.target.value)} rows={2} className="mt-2 w-full rounded border border-rose-200 bg-white p-2 text-sm" maxLength={1000} placeholder="Catatan pemeriksaan manual (min. 5 karakter)…" />
              <div className="mt-2 flex flex-wrap gap-2">
                {selected.escalation_delivery_status === 'SEND_STARTED' && <button type="button" onClick={() => void markUnknown(selected)} className="rounded bg-rose-700 px-3 py-2 text-xs font-bold text-white">Tandai UNKNOWN</button>}
                {selected.escalation_delivery_status === 'UNKNOWN' && <><select value={resolution} onChange={(event) => setResolution(event.target.value)} className="rounded border border-rose-200 bg-white px-2 py-2 text-xs"><option value="SENT">Terkonfirmasi terkirim</option><option value="FAILED">Terkonfirmasi gagal</option></select><button type="button" onClick={() => void reconcile(selected)} className="rounded bg-[#06315b] px-3 py-2 text-xs font-bold text-white">Rekonsiliasi manual</button></>}
              </div>
            </div>
          )}
          <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
            Histori berisi pesan masuk pelanggan, balasan Bot, event sistem, dan catatan Admin dari Portal. Pesan manual Admin yang diketik langsung dari HP tidak selalu dapat ditangkap oleh whatsapp-web.js karena event fromMe difilter.
          </p>
          <div className="mt-3 max-h-[480px] space-y-2 overflow-y-auto rounded-lg bg-slate-50 p-3">
            {messagesLoading ? <p className="text-sm text-slate-500">Memuat histori…</p>
              : messages.length === 0 ? <p className="text-sm text-slate-500">Belum ada pesan yang tercatat.</p>
              : messages.map((message) => (
                <div key={message.id} className={'max-w-[92%] rounded-xl border p-3 ' + (message.sender_role === 'CUSTOMER' ? 'mr-auto border-slate-200 bg-white' : message.sender_role === 'ADMIN' ? 'ml-auto border-blue-200 bg-blue-50' : message.sender_role === 'BOT' ? 'ml-auto border-emerald-200 bg-emerald-50' : 'mx-auto border-amber-200 bg-amber-50')}>
                  <div className="mb-1 flex flex-wrap justify-between gap-3 text-[10px] font-bold uppercase text-slate-500"><span>{message.sender_role} · {message.direction}</span><span>{formatDate(message.occurred_at)}</span></div>
                  <p className="whitespace-pre-wrap break-words text-sm text-slate-800">{message.body_text}</p>
                  <div className="mt-1 text-[10px] text-slate-400">{message.message_type} · {message.delivery_status}</div>
                </div>
              ))}
          </div>
          {canManage && (
          <div className="mt-3 space-y-2">
            <label className="block text-xs font-bold text-slate-600">Catatan internal Admin</label>
            <textarea value={internalNote} onChange={(event) => setInternalNote(event.target.value)} rows={3} maxLength={3000}
              className="w-full rounded-lg border border-slate-300 p-3 text-sm"
              placeholder="Catatan internal untuk histori percakapan…" />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-500">Catatan internal Portal saja — tidak mengirim WhatsApp keluar.</p>
              <button type="button" disabled={!internalNote.trim() || savingId === selected.id} onClick={() => void saveInternalNote()}
                className="rounded-lg bg-[#06315b] px-4 py-2 text-xs font-bold text-white disabled:opacity-50">Simpan Catatan</button>
            </div>
          </div>
          )}
        </div>
      )}
    </section>
  );
}
