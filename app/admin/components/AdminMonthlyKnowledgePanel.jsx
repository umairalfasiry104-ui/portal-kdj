'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

const EMPTY_FORM = {
    title: '', starts_on: '', ends_on: '', target_departure_month: '',
    discount_amount_idr: '', content: ''
};

const STATUS_LABELS = {
    DRAFT: 'Draft', SCHEDULED: 'Terjadwal', ACTIVE: 'Aktif',
    EXPIRED: 'Kedaluwarsa', ARCHIVED: 'Diarsipkan', UNAVAILABLE: 'Status tidak tersedia'
};

const STATUS_STYLES = {
    DRAFT: 'bg-slate-100 text-slate-700',
    SCHEDULED: 'bg-sky-100 text-sky-700',
    ACTIVE: 'bg-emerald-100 text-emerald-700',
    EXPIRED: 'bg-amber-100 text-amber-800',
    ARCHIVED: 'bg-slate-200 text-slate-600',
    UNAVAILABLE: 'bg-rose-100 text-rose-700'
};

function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value + 'T00:00:00.000Z');
    if (Number.isNaN(date.getTime())) return 'Tanggal tidak valid';
    return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta', day: 'numeric', month: 'long', year: 'numeric'
    }).format(date);
}

function formatMonth(value) {
    if (!value) return 'Tidak ditentukan';
    const date = new Date(value + 'T00:00:00.000Z');
    if (Number.isNaN(date.getTime())) return 'Bulan tidak valid';
    return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta', month: 'long', year: 'numeric'
    }).format(date);
}

function formatRupiah(value) {
    if (value === null || value === undefined || value === '') return 'Tidak dicantumkan';
    return new Intl.NumberFormat('id-ID', {
        style: 'currency', currency: 'IDR', maximumFractionDigits: 0
    }).format(Number(value) || 0);
}

export default function AdminMonthlyKnowledgePanel() {
    const [knowledge, setKnowledge] = useState([]);
    const [events, setEvents] = useState([]);
    const [form, setForm] = useState(EMPTY_FORM);
    const [editingId, setEditingId] = useState(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [busyId, setBusyId] = useState(null);
    const [selectedHistoryId, setSelectedHistoryId] = useState(null);
    const [showPreview, setShowPreview] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');

    const refresh = useCallback(async (historyId = null) => {
        setLoading(true);
        setError('');
        try {
            const query = historyId ? '?knowledge_id=' + encodeURIComponent(historyId) : '';
            const response = await fetch('/api/admin/monthly-knowledge' + query, { cache: 'no-store' });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) throw new Error(result?.message || 'Gagal memuat promo bulanan.');
            setKnowledge(Array.isArray(result.knowledge) ? result.knowledge : []);
            setEvents(Array.isArray(result.events) ? result.events : []);
        } catch (err) {
            setError(err.message || 'Gagal memuat promo bulanan.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;

        const loadInitialKnowledge = async () => {
            try {
                const response = await fetch('/api/admin/monthly-knowledge', { cache: 'no-store' });
                const result = await response.json().catch(() => null);
                if (!response.ok || !result?.success) {
                    throw new Error(result?.message || 'Gagal memuat promo bulanan.');
                }
                if (cancelled) return;
                setKnowledge(Array.isArray(result.knowledge) ? result.knowledge : []);
                setEvents(Array.isArray(result.events) ? result.events : []);
            } catch (err) {
                if (!cancelled) setError(err.message || 'Gagal memuat promo bulanan.');
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        void loadInitialKnowledge();
        return () => { cancelled = true; };
    }, []);

    const activeCount = useMemo(
        () => knowledge.filter((item) => item.effective_status === 'ACTIVE').length,
        [knowledge]
    );

    const resetForm = () => {
        setEditingId(null);
        setForm(EMPTY_FORM);
        setShowPreview(false);
    };

    const handleEdit = (item) => {
        setEditingId(item.id);
        setForm({
            title: item.title || '',
            starts_on: item.starts_on || '',
            ends_on: item.ends_on || '',
            target_departure_month: item.target_departure_month ? item.target_departure_month.slice(0, 7) : '',
            discount_amount_idr: item.discount_amount_idr === null ? '' : String(item.discount_amount_idr),
            content: item.content || ''
        });
        setShowPreview(false);
        setMessage('');
        setError('');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const handleSubmit = async (event) => {
        event.preventDefault();
        setSaving(true);
        setError('');
        setMessage('');
        try {
            const response = await fetch('/api/admin/monthly-knowledge', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: editingId ? 'UPDATE' : 'CREATE',
                    knowledge_id: editingId,
                    ...form,
                    target_departure_month: form.target_departure_month
                        ? form.target_departure_month + '-01'
                        : null
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) throw new Error(result?.message || 'Promo gagal disimpan.');
            setMessage(editingId ? 'Perubahan promo berhasil disimpan.' : 'Draft promo berhasil dibuat.');
            resetForm();
            await refresh();
        } catch (err) {
            setError(err.message || 'Promo gagal disimpan.');
        } finally {
            setSaving(false);
        }
    };

    const runAction = async (item, action) => {
        const confirmText = action === 'PUBLISH'
            ? 'Publikasikan promo ini? Minje akan menggunakannya selama periode yang ditentukan.'
            : 'Arsipkan promo ini? Minje tidak akan menggunakan promo ini lagi.';
        if (!window.confirm(confirmText)) return;
        setBusyId(item.id);
        setError('');
        setMessage('');
        try {
            const response = await fetch('/api/admin/monthly-knowledge', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, knowledge_id: item.id })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) throw new Error(result?.message || 'Aksi promo gagal diproses.');
            setMessage(action === 'PUBLISH' ? 'Promo berhasil dipublikasikan.' : 'Promo berhasil diarsipkan.');
            await refresh(selectedHistoryId === item.id ? item.id : null);
        } catch (err) {
            setError(err.message || 'Aksi promo gagal diproses.');
        } finally {
            setBusyId(null);
        }
    };

    const toggleHistory = async (id) => {
        const nextId = selectedHistoryId === id ? null : id;
        setSelectedHistoryId(nextId);
        if (nextId) await refresh(nextId);
        else setEvents([]);
    };

    return (
        <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <p className="text-xs font-bold uppercase tracking-[0.16em] text-slate-500">Knowledge Bulanan</p>
                        <h2 className="mt-1 text-xl font-extrabold text-[#06315b]">Promo Bulanan Minje</h2>
                        <p className="mt-1 max-w-2xl text-sm text-slate-600">
                            Kelola promo berdasarkan periode berlaku. Knowledge permanen dan lima file Markdown Bot tidak diubah melalui menu ini.
                        </p>
                    </div>
                    <div className="rounded-xl bg-slate-50 px-4 py-3">
                        <p className="text-xs text-slate-500">Promo aktif saat ini</p>
                        <p className="text-2xl font-extrabold text-[#06315b]">{activeCount}</p>
                    </div>
                </div>
            </section>

            {(error || message) && (
                <div className={'rounded-xl border px-4 py-3 text-sm ' + (error
                    ? 'border-rose-200 bg-rose-50 text-rose-700'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800')}>
                    {error || message}
                </div>
            )}

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 className="font-bold text-[#06315b]">{editingId ? 'Edit Promo' : 'Tambah Promo Bulanan'}</h3>
                        <p className="mt-1 text-xs text-slate-500">Simpan sebagai Draft terlebih dahulu, lalu publikasikan setelah diperiksa.</p>
                    </div>
                    {editingId && (
                        <button type="button" onClick={resetForm} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                            Batal edit
                        </button>
                    )}
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <label className="block text-sm font-semibold text-slate-700">
                            Nama / judul promo
                            <input required maxLength={160} value={form.title}
                                onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]"
                                placeholder="Promo Early Bird 2027" />
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Potongan maksimal (Rp)
                            <input type="number" min="0" step="1" value={form.discount_amount_idr}
                                onChange={(event) => setForm((prev) => ({ ...prev, discount_amount_idr: event.target.value }))}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]"
                                placeholder="Opsional" />
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Mulai promo
                            <input required type="date" value={form.starts_on}
                                onChange={(event) => setForm((prev) => ({ ...prev, starts_on: event.target.value }))}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Akhir promo
                            <input required type="date" value={form.ends_on}
                                onChange={(event) => setForm((prev) => ({ ...prev, ends_on: event.target.value }))}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                        </label>
                        <label className="block text-sm font-semibold text-slate-700 md:col-span-2">
                            Target keberangkatan (opsional)
                            <input type="month" value={form.target_departure_month}
                                onChange={(event) => setForm((prev) => ({ ...prev, target_departure_month: event.target.value }))}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                        </label>
                    </div>

                    <label className="block text-sm font-semibold text-slate-700">
                        Materi knowledge / isi promo
                        <textarea required rows={12} maxLength={30000} value={form.content}
                            onChange={(event) => setForm((prev) => ({ ...prev, content: event.target.value }))}
                            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-sm font-normal leading-6 outline-none focus:border-[#06315b]"
                            placeholder="Tuliskan detail promo, syarat, ketentuan, dan batas waktunya..." />
                        <span className="mt-1 block text-right text-xs font-normal text-slate-500">
                            {form.content.length.toLocaleString('id-ID')} / 30.000 karakter
                        </span>
                    </label>

                    <div className="flex flex-wrap gap-2">
                        <button type="submit" disabled={saving}
                            className="rounded-xl bg-[#06315b] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#042444] disabled:opacity-50">
                            {saving ? 'Menyimpan...' : editingId ? 'Simpan Perubahan' : 'Simpan Draft'}
                        </button>
                        <button type="button" onClick={() => setShowPreview((value) => !value)}
                            className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                            {showPreview ? 'Tutup Preview' : 'Preview Promo'}
                        </button>
                    </div>
                </form>

                {showPreview && (
                    <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4">
                        <p className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-500">Preview materi promo</p>
                        <h4 className="mb-2 font-extrabold text-[#06315b]">{form.title || 'Judul promo'}</h4>
                        <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                            <span>Periode: {formatDate(form.starts_on)} – {formatDate(form.ends_on)}</span>
                            <span>Potongan: {formatRupiah(form.discount_amount_idr)}</span>
                            <span>Keberangkatan: {formatMonth(form.target_departure_month ? form.target_departure_month + '-01' : null)}</span>
                        </div>
                        <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-6 text-slate-700">
                            {form.content || 'Isi promo akan tampil di sini.'}
                        </pre>
                    </div>
                )}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 className="font-bold text-[#06315b]">Daftar Promo</h3>
                        <p className="mt-1 text-xs text-slate-500">Minje hanya menerima materi yang berstatus terbit dan masih berada dalam periode promo.</p>
                    </div>
                    <button type="button" onClick={() => void refresh(selectedHistoryId)}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                        Refresh
                    </button>
                </div>

                {loading ? (
                    <p className="py-6 text-sm text-slate-500">Memuat knowledge bulanan...</p>
                ) : knowledge.length === 0 ? (
                    <p className="py-6 text-sm text-slate-500">Belum ada promo bulanan.</p>
                ) : (
                    <div className="divide-y divide-slate-100">
                        {knowledge.map((item) => (
                            <article key={item.id} className="py-4 first:pt-0 last:pb-0">
                                <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-start">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <h4 className="font-bold text-[#06315b]">{item.title}</h4>
                                            <span className={'rounded-full px-2.5 py-1 text-[11px] font-bold ' + (STATUS_STYLES[item.effective_status] || STATUS_STYLES.UNAVAILABLE)}>
                                                {STATUS_LABELS[item.effective_status] || item.effective_status}
                                            </span>
                                        </div>
                                        <p className="mt-1 text-xs text-slate-600">Periode: {formatDate(item.starts_on)} – {formatDate(item.ends_on)}</p>
                                        <p className="mt-1 text-xs text-slate-600">
                                            Target keberangkatan: {formatMonth(item.target_departure_month)} • Potongan maksimal: {formatRupiah(item.discount_amount_idr)}
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        <button type="button" onClick={() => handleEdit(item)}
                                            disabled={item.status === 'ARCHIVED'}
                                            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40">Edit</button>
                                        {item.effective_status === 'DRAFT' && (
                                            <button type="button" onClick={() => void runAction(item, 'PUBLISH')}
                                                disabled={busyId === item.id}
                                                className="rounded-lg bg-[#06315b] px-3 py-2 text-xs font-bold text-white hover:bg-[#042444] disabled:opacity-50">
                                                {busyId === item.id ? 'Memproses...' : 'Publikasikan'}
                                            </button>
                                        )}
                                        {item.status !== 'ARCHIVED' && (
                                            <button type="button" onClick={() => void runAction(item, 'ARCHIVE')}
                                                disabled={busyId === item.id}
                                                className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50">Arsipkan</button>
                                        )}
                                        <button type="button" onClick={() => void toggleHistory(item.id)}
                                            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                                            {selectedHistoryId === item.id ? 'Tutup Riwayat' : 'Riwayat'}
                                        </button>
                                    </div>
                                </div>

                                {selectedHistoryId === item.id && (
                                    <div className="mt-4 rounded-xl bg-slate-50 p-4">
                                        <h5 className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-500">Riwayat Perubahan</h5>
                                        {events.length === 0 ? (
                                            <p className="text-xs text-slate-500">Belum ada riwayat.</p>
                                        ) : (
                                            <div className="space-y-3">
                                                {events.map((event) => (
                                                    <div key={event.id} className="border-l-2 border-slate-300 pl-3">
                                                        <p className="text-xs font-bold text-[#06315b]">
                                                            {event.event_type} · {formatDate((event.created_at || '').slice(0, 10))}
                                                        </p>
                                                        <p className="mt-1 text-xs text-slate-600">
                                                            Admin ID: <span className="font-mono">{event.actor_admin_id}</span>
                                                        </p>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </article>
                        ))}
                    </div>
                )}
            </section>
        </div>
    );
}
