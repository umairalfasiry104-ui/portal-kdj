'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

const EMPTY_FORM = {
    knowledge_tier: 'TEMPORARY',
    title: '',
    starts_on: '',
    ends_on: '',
    target_departure_month: '',
    discount_amount_idr: '',
    content: ''
};

const STATUS_LABELS = {
    DRAFT: 'Draft',
    REVIEW: 'Review',
    PUBLISHED: 'Published',
    EXPIRED: 'Expired',
    ARCHIVED: 'Diarsipkan',
    SCHEDULED: 'Terjadwal',
    ACTIVE: 'Aktif',
    UNAVAILABLE: 'Status tidak tersedia'
};

const STATUS_STYLES = {
    DRAFT: 'bg-slate-100 text-slate-700',
    REVIEW: 'bg-amber-100 text-amber-800',
    PUBLISHED: 'bg-emerald-100 text-emerald-800',
    EXPIRED: 'bg-orange-100 text-orange-800',
    ARCHIVED: 'bg-slate-200 text-slate-600',
    SCHEDULED: 'bg-sky-100 text-sky-700',
    ACTIVE: 'bg-emerald-100 text-emerald-800',
    UNAVAILABLE: 'bg-rose-100 text-rose-700'
};

function formatDate(value) {
    if (!value) return 'Tanpa tanggal';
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

function shortHash(value) {
    return typeof value === 'string' && value.length >= 12 ? value.slice(0, 12) + '…' : 'Belum tersedia';
}

export default function AdminMonthlyKnowledgePanel() {
    const [knowledge, setKnowledge] = useState([]);
    const [events, setEvents] = useState([]);
    const [versions, setVersions] = useState([]);
    const [form, setForm] = useState(EMPTY_FORM);
    const [editingId, setEditingId] = useState(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [busyId, setBusyId] = useState(null);
    const [selectedHistoryId, setSelectedHistoryId] = useState(null);
    const [tierFilter, setTierFilter] = useState('ALL');
    const [showPreview, setShowPreview] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');

    const refresh = useCallback(async (historyId = null) => {
        setLoading(true);
        setError('');
        try {
            const params = new URLSearchParams();
            if (historyId) params.set('knowledge_id', historyId);
            if (tierFilter !== 'ALL') params.set('knowledge_tier', tierFilter);
            const query = params.toString() ? '?' + params.toString() : '';
            const response = await fetch('/api/admin/monthly-knowledge' + query, { cache: 'no-store' });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) {
                throw new Error(result?.message || 'Gagal memuat knowledge.');
            }
            setKnowledge(Array.isArray(result.knowledge) ? result.knowledge : []);
            setEvents(Array.isArray(result.events) ? result.events : []);
            setVersions(Array.isArray(result.versions) ? result.versions : []);
        } catch (err) {
            setError(err.message || 'Gagal memuat knowledge.');
        } finally {
            setLoading(false);
        }
    }, [tierFilter]);

    useEffect(() => {
        let cancelled = false;

        async function loadInitialKnowledge() {
            try {
                const params = new URLSearchParams();
                if (tierFilter !== 'ALL') params.set('knowledge_tier', tierFilter);
                const query = params.toString() ? '?' + params.toString() : '';
                const response = await fetch('/api/admin/monthly-knowledge' + query, { cache: 'no-store' });
                const result = await response.json().catch(() => null);
                if (!response.ok || !result?.success) {
                    throw new Error(result?.message || 'Gagal memuat knowledge.');
                }
                if (!cancelled) {
                    setKnowledge(Array.isArray(result.knowledge) ? result.knowledge : []);
                    setEvents([]);
                    setVersions([]);
                    setError('');
                }
            } catch (err) {
                if (!cancelled) setError(err.message || 'Gagal memuat knowledge.');
            } finally {
                if (!cancelled) setLoading(false);
            }
        }

        void loadInitialKnowledge();
        return () => {
            cancelled = true;
        };
    }, [tierFilter]);

    const activeCount = useMemo(
        () => knowledge.filter((item) => item.effective_status === 'ACTIVE'
            || item.status === 'PUBLISHED' && item.knowledge_tier === 'PERMANENT').length,
        [knowledge]
    );

    const resetForm = () => {
        setEditingId(null);
        setForm(EMPTY_FORM);
        setShowPreview(false);
    };

    const handleTierChange = (tier) => {
        setForm((prev) => ({
            ...prev,
            knowledge_tier: tier,
            starts_on: tier === 'PERMANENT' ? '' : prev.starts_on,
            ends_on: tier === 'PERMANENT' ? '' : prev.ends_on,
            target_departure_month: tier === 'PERMANENT' ? '' : prev.target_departure_month,
            discount_amount_idr: tier === 'PERMANENT' ? '' : prev.discount_amount_idr
        }));
    };

    const handleEdit = (item) => {
        setEditingId(item.id);
        setForm({
            knowledge_tier: item.knowledge_tier || 'TEMPORARY',
            title: item.title || '',
            starts_on: item.starts_on || '',
            ends_on: item.ends_on || '',
            target_departure_month: item.target_departure_month ? item.target_departure_month.slice(0, 7) : '',
            discount_amount_idr: item.discount_amount_idr === null ? '' : String(item.discount_amount_idr ?? ''),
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
                    starts_on: form.knowledge_tier === 'TEMPORARY' ? form.starts_on : null,
                    ends_on: form.knowledge_tier === 'TEMPORARY' ? form.ends_on : null,
                    target_departure_month: form.knowledge_tier === 'TEMPORARY' && form.target_departure_month
                        ? form.target_departure_month + '-01'
                        : null,
                    discount_amount_idr: form.knowledge_tier === 'TEMPORARY' ? form.discount_amount_idr : null
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) {
                throw new Error(result?.message || 'Knowledge gagal disimpan.');
            }
            setMessage(editingId ? 'Perubahan knowledge berhasil disimpan.' : 'Draft knowledge berhasil dibuat.');
            resetForm();
            await refresh();
        } catch (err) {
            setError(err.message || 'Knowledge gagal disimpan.');
        } finally {
            setSaving(false);
        }
    };

    const runAction = async (item, action) => {
        const prompts = {
            REVIEW: 'Kirim knowledge ini ke tahap Review?',
            PUBLISH: 'Publikasikan knowledge ini? Bot akan membaca versi PUBLISHED sesuai tier dan periode.',
            ARCHIVE: 'Arsipkan knowledge ini? Bot tidak akan menggunakannya lagi.'
        };
        if (!window.confirm(prompts[action] || 'Lanjutkan perubahan status knowledge?')) return;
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
            if (!response.ok || !result?.success) {
                throw new Error(result?.message || 'Transisi status knowledge gagal.');
            }
            setMessage(action === 'REVIEW' ? 'Knowledge dikirim ke Review.'
                : action === 'PUBLISH' ? 'Knowledge berhasil dipublikasikan.'
                    : 'Knowledge berhasil diarsipkan.');
            await refresh(selectedHistoryId === item.id ? item.id : null);
        } catch (err) {
            setError(err.message || 'Transisi status knowledge gagal.');
        } finally {
            setBusyId(null);
        }
    };

    const rollbackVersion = async (item, version) => {
        const confirmed = window.confirm(
            'Pulihkan snapshot versi ' + version.version_number + ' untuk "' + item.title
            + '"? Konten akan dibuat sebagai versi baru berstatus Draft; histori lama tidak dihapus.'
        );
        if (!confirmed) return;
        setBusyId(item.id);
        setError('');
        setMessage('');
        try {
            const response = await fetch('/api/admin/monthly-knowledge', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'ROLLBACK',
                    knowledge_id: item.id,
                    version_number: version.version_number
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) {
                throw new Error(result?.message || 'Rollback knowledge gagal.');
            }
            setMessage('Rollback versi ' + version.version_number + ' dibuat sebagai versi baru '
                + (result.knowledge?.version_number || '') + ' berstatus Draft.');
            await refresh(item.id);
        } catch (err) {
            setError(err.message || 'Rollback knowledge gagal.');
        } finally {
            setBusyId(null);
        }
    };

    const toggleHistory = async (id) => {
        if (selectedHistoryId === id) {
            setSelectedHistoryId(null);
            setEvents([]);
            setVersions([]);
            return;
        }
        setSelectedHistoryId(id);
        await refresh(id);
    };

    return (
        <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <p className="text-xs font-bold uppercase tracking-[0.16em] text-slate-500">Knowledge KDJ</p>
                        <h2 className="mt-1 text-xl font-extrabold text-[#06315b]">Knowledge Permanen & Temporer</h2>
                        <p className="mt-1 max-w-2xl text-sm text-slate-600">
                            Bot hanya membaca knowledge berstatus Published. Permanen tidak memerlukan periode; temporer wajib memiliki tanggal berlaku.
                        </p>
                    </div>
                    <div className="rounded-xl bg-slate-50 px-4 py-3">
                        <p className="text-xs text-slate-500">Knowledge terbit aktif</p>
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
                        <h3 className="font-bold text-[#06315b]">{editingId ? 'Edit Knowledge' : 'Tambah Knowledge'}</h3>
                        <p className="mt-1 text-xs text-slate-500">
                            Simpan sebagai Draft, kirim ke Review, lalu publikasikan setelah diperiksa.
                        </p>
                    </div>
                    {editingId && (
                        <button type="button" onClick={resetForm}
                            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                            Batal edit
                        </button>
                    )}
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <label className="block text-sm font-semibold text-slate-700">
                            Tier knowledge
                            <select value={form.knowledge_tier}
                                onChange={(event) => handleTierChange(event.target.value)}
                                disabled={saving}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]">
                                <option value="PERMANENT">PERMANENT — berlaku tanpa batas periode</option>
                                <option value="TEMPORARY">TEMPORARY — wajib periode berlaku</option>
                            </select>
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Nama / judul knowledge
                            <input required maxLength={160} value={form.title}
                                onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]"
                                placeholder="Judul knowledge atau promo" />
                        </label>

                        {form.knowledge_tier === 'TEMPORARY' && (
                            <>
                                <label className="block text-sm font-semibold text-slate-700">
                                    Mulai berlaku
                                    <input required type="date" value={form.starts_on}
                                        onChange={(event) => setForm((prev) => ({ ...prev, starts_on: event.target.value }))}
                                        className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                                </label>
                                <label className="block text-sm font-semibold text-slate-700">
                                    Akhir berlaku
                                    <input required type="date" value={form.ends_on}
                                        onChange={(event) => setForm((prev) => ({ ...prev, ends_on: event.target.value }))}
                                        className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                                </label>
                                <label className="block text-sm font-semibold text-slate-700">
                                    Potongan maksimal (metadata promo, Rp)
                                    <input type="number" min="0" step="1" value={form.discount_amount_idr}
                                        onChange={(event) => setForm((prev) => ({ ...prev, discount_amount_idr: event.target.value }))}
                                        className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]"
                                        placeholder="Opsional" />
                                </label>
                                <label className="block text-sm font-semibold text-slate-700">
                                    Target keberangkatan (opsional)
                                    <input type="month" value={form.target_departure_month}
                                        onChange={(event) => setForm((prev) => ({ ...prev, target_departure_month: event.target.value }))}
                                        className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                                </label>
                            </>
                        )}
                    </div>

                    {form.knowledge_tier === 'PERMANENT' && (
                        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                            Knowledge PERMANENT tidak memakai tanggal mulai/akhir, target keberangkatan, atau metadata potongan promo.
                        </p>
                    )}

                    <label className="block text-sm font-semibold text-slate-700">
                        Materi knowledge
                        <textarea required rows={12} maxLength={30000} value={form.content}
                            onChange={(event) => setForm((prev) => ({ ...prev, content: event.target.value }))}
                            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-sm font-normal leading-6 outline-none focus:border-[#06315b]"
                            placeholder="Isi knowledge faktual sesuai sumber KDJ..." />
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
                            {showPreview ? 'Tutup Preview' : 'Preview Knowledge'}
                        </button>
                    </div>
                </form>

                {showPreview && (
                    <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4">
                        <p className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-500">Preview Knowledge</p>
                        <h4 className="mb-2 font-extrabold text-[#06315b]">{form.title || 'Judul knowledge'}</h4>
                        <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                            <span>Tier: {form.knowledge_tier}</span>
                            <span>Periode: {form.knowledge_tier === 'TEMPORARY'
                                ? formatDate(form.starts_on) + ' – ' + formatDate(form.ends_on)
                                : 'Tidak dibatasi'}</span>
                            {form.knowledge_tier === 'TEMPORARY' && (
                                <span>Metadata potongan: {formatRupiah(form.discount_amount_idr)}</span>
                            )}
                        </div>
                        <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-6 text-slate-700">
                            {form.content || 'Isi knowledge akan tampil di sini.'}
                        </pre>
                    </div>
                )}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h3 className="font-bold text-[#06315b]">Daftar Knowledge</h3>
                        <p className="mt-1 text-xs text-slate-500">
                            Hanya versi Published yang dapat dibaca Bot; perubahan selalu membentuk versi dan snapshot baru.
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <select value={tierFilter} onChange={(event) => {
                            setTierFilter(event.target.value);
                            setSelectedHistoryId(null);
                        }}
                            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700">
                            <option value="ALL">Semua tier</option>
                            <option value="PERMANENT">PERMANENT</option>
                            <option value="TEMPORARY">TEMPORARY</option>
                        </select>
                        <button type="button" onClick={() => void refresh(selectedHistoryId)}
                            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                            Refresh
                        </button>
                    </div>
                </div>

                {loading ? (
                    <p className="py-6 text-sm text-slate-500">Memuat knowledge...</p>
                ) : knowledge.length === 0 ? (
                    <p className="py-6 text-sm text-slate-500">Belum ada knowledge untuk filter ini.</p>
                ) : (
                    <div className="divide-y divide-slate-100">
                        {knowledge.map((item) => (
                            <article key={item.id} className="py-4 first:pt-0 last:pb-0">
                                <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-start">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <h4 className="font-bold text-[#06315b]">{item.title}</h4>
                                            <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700">
                                                {item.knowledge_tier}
                                            </span>
                                            <span className={'rounded-full px-2.5 py-1 text-[11px] font-bold '
                                                + (STATUS_STYLES[item.status] || STATUS_STYLES.UNAVAILABLE)}>
                                                {STATUS_LABELS[item.status] || item.status}
                                            </span>
                                            {item.effective_status !== item.status && (
                                                <span className="text-[11px] text-slate-500">
                                                    ({STATUS_LABELS[item.effective_status] || item.effective_status})
                                                </span>
                                            )}
                                        </div>
                                        <p className="mt-1 text-xs text-slate-600">
                                            Periode: {item.knowledge_tier === 'PERMANENT'
                                                ? 'Tidak dibatasi'
                                                : formatDate(item.starts_on) + ' – ' + formatDate(item.ends_on)}
                                        </p>
                                        {item.knowledge_tier === 'TEMPORARY' && (
                                            <p className="mt-1 text-xs text-slate-600">
                                                Target keberangkatan: {formatMonth(item.target_departure_month)}
                                                {' • '}Metadata potongan: {formatRupiah(item.discount_amount_idr)}
                                            </p>
                                        )}
                                        <p className="mt-1 text-xs text-slate-500">
                                            Versi {item.version_number || 1} · SHA-256: <span className="font-mono">{shortHash(item.snapshot_hash)}</span>
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        {item.status !== 'ARCHIVED' && item.status !== 'EXPIRED' && (
                                            <button type="button" onClick={() => handleEdit(item)}
                                                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                                                Edit
                                            </button>
                                        )}
                                        {item.status === 'DRAFT' && (
                                            <button type="button" onClick={() => void runAction(item, 'REVIEW')}
                                                disabled={busyId === item.id}
                                                className="rounded-lg border border-amber-300 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-50 disabled:opacity-50">
                                                {busyId === item.id ? 'Memproses...' : 'Kirim ke Review'}
                                            </button>
                                        )}
                                        {item.status === 'REVIEW' && (
                                            <button type="button" onClick={() => void runAction(item, 'PUBLISH')}
                                                disabled={busyId === item.id}
                                                className="rounded-lg bg-[#06315b] px-3 py-2 text-xs font-bold text-white hover:bg-[#042444] disabled:opacity-50">
                                                {busyId === item.id ? 'Memproses...' : 'Publikasikan'}
                                            </button>
                                        )}
                                        {item.status === 'PUBLISHED' && (
                                            <button type="button" onClick={() => void runAction(item, 'ARCHIVE')}
                                                disabled={busyId === item.id}
                                                className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50">
                                                Arsipkan
                                            </button>
                                        )}
                                        <button type="button" onClick={() => void toggleHistory(item.id)}
                                            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                                            {selectedHistoryId === item.id ? 'Tutup Riwayat' : 'Riwayat Versi'}
                                        </button>
                                    </div>
                                </div>

                                {selectedHistoryId === item.id && (
                                    <div className="mt-4 grid gap-4 rounded-xl bg-slate-50 p-4 lg:grid-cols-2">
                                        <div>
                                            <h5 className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-500">Riwayat Versi & Rollback</h5>
                                            {versions.length === 0 ? (
                                                <p className="text-xs text-slate-500">Belum ada snapshot versi.</p>
                                            ) : (
                                                <div className="space-y-3">
                                                    {versions.map((version) => (
                                                        <div key={version.id} className="border-l-2 border-slate-300 pl-3">
                                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                                <p className="text-xs font-bold text-[#06315b]">
                                                                    v{version.version_number} · {version.change_type}
                                                                </p>
                                                                {version.version_number !== item.version_number && (
                                                                    <button type="button"
                                                                        onClick={() => void rollbackVersion(item, version)}
                                                                        disabled={busyId === item.id}
                                                                        className="rounded border border-amber-300 px-2 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50">
                                                                        Pulihkan versi ini
                                                                    </button>
                                                                )}
                                                            </div>
                                                            <p className="mt-1 break-all font-mono text-[11px] text-slate-600">{version.snapshot_hash}</p>
                                                            <p className="mt-1 text-[11px] text-slate-500">
                                                                {formatDate((version.created_at || '').slice(0, 10))}
                                                                {' · '}{version.actor_type === 'SYSTEM' ? 'Sistem' : 'Admin'}
                                                            </p>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                        <div>
                                            <h5 className="mb-3 text-xs font-bold uppercase tracking-wide text-slate-500">Log Aktivitas</h5>
                                            {events.length === 0 ? (
                                                <p className="text-xs text-slate-500">Belum ada event.</p>
                                            ) : (
                                                <div className="space-y-3">
                                                    {events.map((event) => (
                                                        <div key={event.id} className="border-l-2 border-slate-300 pl-3">
                                                            <p className="text-xs font-bold text-[#06315b]">
                                                                {event.event_type} · {formatDate((event.created_at || '').slice(0, 10))}
                                                            </p>
                                                            <p className="mt-1 text-xs text-slate-600">
                                                                {event.actor_type === 'SYSTEM'
                                                                    ? 'Sistem (evaluasi masa berlaku)'
                                                                    : 'Admin ID: ' + event.actor_admin_id}
                                                            </p>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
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
