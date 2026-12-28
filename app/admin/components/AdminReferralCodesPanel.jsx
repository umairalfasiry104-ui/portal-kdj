'use client';

import { useCallback, useEffect, useState } from 'react';

const EMPTY_FORM = {
    code: '', label: '', period_month: '',
    valid_from: '', valid_until: '',
    registration_discount_amount_idr: '500000',
    platinum_extra_discount_amount_idr: '2000000',
    quota_limit: '', is_active: true, reason: ''
};

function formatRupiah(value) {
    return new Intl.NumberFormat('id-ID', {
        style: 'currency', currency: 'IDR', maximumFractionDigits: 0
    }).format(Number(value) || 0);
}
function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value + 'T00:00:00.000Z');
    if (Number.isNaN(date.getTime())) return 'Tanggal tidak valid';
    return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta', day: 'numeric', month: 'long', year: 'numeric'
    }).format(date);
}

export default function AdminReferralCodesPanel() {
    const [codes, setCodes] = useState([]);
    const [form, setForm] = useState(EMPTY_FORM);
    const [editingId, setEditingId] = useState(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [busyId, setBusyId] = useState(null);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');

    const refresh = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const response = await fetch('/api/admin/referral-codes', { cache: 'no-store' });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) throw new Error(result?.message || 'Gagal memuat kode promo.');
            setCodes(Array.isArray(result.referral_codes) ? result.referral_codes : []);
        } catch (err) {
            setError(err.message || 'Gagal memuat kode promo.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let active = true;

        const loadInitialCodes = async () => {
            try {
                const response = await fetch('/api/admin/referral-codes', { cache: 'no-store' });
                const result = await response.json().catch(() => null);
                if (!response.ok || result?.success !== true) {
                    throw new Error(result?.message || 'Gagal memuat kode promo.');
                }
                if (active) {
                    setCodes(Array.isArray(result.referral_codes) ? result.referral_codes : []);
                    setError('');
                }
            } catch (err) {
                if (active) setError(err.message || 'Gagal memuat kode promo.');
            } finally {
                if (active) setLoading(false);
            }
        };

        void loadInitialCodes();
        return () => { active = false; };
    }, []);

    const resetForm = () => {
        setEditingId(null);
        setForm(EMPTY_FORM);
    };

    const editCode = (item) => {
        setEditingId(item.id);
        setForm({
            code: item.code || '',
            label: item.label || '',
            period_month: item.period_month || '',
            valid_from: item.valid_from || '',
            valid_until: item.valid_until || '',
            registration_discount_amount_idr: String(item.registration_discount_amount_idr ?? 500000),
            platinum_extra_discount_amount_idr: String(item.platinum_extra_discount_amount_idr ?? 2000000),
            quota_limit: item.quota_limit === null ? '' : String(item.quota_limit),
            is_active: item.is_active === true,
            reason: ''
        });
        setMessage('');
        setError('');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const submit = async (event) => {
        event.preventDefault();
        setSaving(true);
        setError('');
        setMessage('');
        try {
            const response = await fetch('/api/admin/referral-codes', {
                method: editingId ? 'PATCH' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...(editingId ? { id: editingId } : {}),
                    ...form,
                    action: editingId ? 'UPDATE' : 'CREATE'
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) throw new Error(result?.message || 'Gagal menyimpan kode promo.');
            setMessage(editingId ? 'Kode promo berhasil diperbarui.' : 'Kode promo bulanan berhasil dibuat.');
            resetForm();
            await refresh();
        } catch (err) {
            setError(err.message || 'Gagal menyimpan kode promo.');
        } finally {
            setSaving(false);
        }
    };

    const toggleActive = async (item) => {
        const next = !item.is_active;
        if (!window.confirm((next ? 'Aktifkan' : 'Nonaktifkan') + ' kode ' + item.code + '?')) return;
        setBusyId(item.id);
        setError('');
        setMessage('');
        try {
            const response = await fetch('/api/admin/referral-codes', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id: item.id, action: 'TOGGLE_ACTIVE', is_active: next,
                    reason: next ? 'Diaktifkan melalui Portal Admin' : 'Dinonaktifkan melalui Portal Admin'
                })
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) throw new Error(result?.message || 'Status kode promo gagal diubah.');
            setMessage('Status kode ' + item.code + ' berhasil ' + (next ? 'diaktifkan.' : 'dinonaktifkan.'));
            await refresh();
        } catch (err) {
            setError(err.message || 'Status kode promo gagal diubah.');
        } finally {
            setBusyId(null);
        }
    };

    return (
        <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-slate-500">Referral Codes</p>
                <h2 className="mt-1 text-xl font-extrabold text-[#06315b]">Kode Promo Bulanan</h2>
                <p className="mt-1 max-w-3xl text-sm text-slate-600">
                    Kelola satu kode GENERAL_PROMO untuk setiap periode yang diperlukan. Nilai diskon dibekukan pada transaksi pendaftar; perubahan atau masa kedaluwarsa kode tidak mengubah snapshot yang sudah tersimpan.
                </p>
            </section>

            {(error || message) && (
                <div role={error ? 'alert' : 'status'} className={'rounded-xl border px-4 py-3 text-sm ' + (error
                    ? 'border-rose-200 bg-rose-50 text-rose-700'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800')}>
                    {error || message}
                </div>
            )}

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 className="font-bold text-[#06315b]">{editingId ? 'Ubah Kode Promo' : 'Buat Kode Promo Bulanan'}</h3>
                        <p className="mt-1 text-xs text-slate-500">Zona waktu periode berlaku: WIB (Asia/Jakarta).</p>
                    </div>
                    {editingId && <button type="button" onClick={resetForm} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700">Batal edit</button>}
                </div>
                <form onSubmit={submit} className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <label className="block text-sm font-semibold text-slate-700">
                            Kode (GENERAL_PROMO)
                            <input required value={form.code} maxLength={40} disabled={Boolean(editingId)}
                                onChange={(event) => setForm((prev) => ({ ...prev, code: event.target.value.toUpperCase() }))}
                                placeholder="EARLYBIRD-2027"
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal uppercase outline-none focus:border-[#06315b] disabled:bg-slate-100" />
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Label internal / periode
                            <input value={form.label} maxLength={160}
                                onChange={(event) => setForm((prev) => ({ ...prev, label: event.target.value }))}
                                placeholder="Early Bird Januari 2027"
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Bulan rotasi (opsional)
                            <input type="month" value={form.period_month}
                                onChange={(event) => setForm((prev) => ({ ...prev, period_month: event.target.value }))}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                        </label>
                        <div className="grid grid-cols-2 gap-3">
                            <label className="block text-sm font-semibold text-slate-700">
                                Mulai berlaku (WIB)
                                <input required type="date" value={form.valid_from}
                                    onChange={(event) => setForm((prev) => ({ ...prev, valid_from: event.target.value }))}
                                    className="mt-1 w-full rounded-xl border border-slate-300 px-2 py-2.5 text-xs font-normal outline-none focus:border-[#06315b]" />
                            </label>
                            <label className="block text-sm font-semibold text-slate-700">
                                Akhir berlaku (WIB)
                                <input required type="date" min={form.valid_from || undefined} value={form.valid_until}
                                    onChange={(event) => setForm((prev) => ({ ...prev, valid_until: event.target.value }))}
                                    className="mt-1 w-full rounded-xl border border-slate-300 px-2 py-2.5 text-xs font-normal outline-none focus:border-[#06315b]" />
                            </label>
                        </div>
                        <label className="block text-sm font-semibold text-slate-700">
                            Potongan pendaftaran (Rp)
                            <input required type="number" min="0" max="1999999" step="1" value={form.registration_discount_amount_idr}
                                onChange={(event) => setForm((prev) => ({ ...prev, registration_discount_amount_idr: event.target.value }))}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                            <span className="mt-1 block text-[11px] font-normal text-slate-500">Default: Rp500.000. Harus kurang dari biaya pendaftaran Rp2.000.000.</span>
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Potongan ekstra paket Platinum (Rp)
                            <input required type="number" min="0" step="1" value={form.platinum_extra_discount_amount_idr}
                                onChange={(event) => setForm((prev) => ({ ...prev, platinum_extra_discount_amount_idr: event.target.value }))}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                            <span className="mt-1 block text-[11px] font-normal text-slate-500">Default: Rp2.000.000. Hanya berlaku untuk paket yang ditandai Platinum.</span>
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Kuota pemakaian (opsional)
                            <input type="number" min="1" step="1" value={form.quota_limit}
                                onChange={(event) => setForm((prev) => ({ ...prev, quota_limit: event.target.value }))}
                                placeholder="Kosong = tanpa batas"
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                        </label>
                        <label className="flex items-center gap-2 self-end rounded-xl border border-slate-200 p-3 text-sm font-semibold text-slate-700">
                            <input type="checkbox" checked={form.is_active}
                                onChange={(event) => setForm((prev) => ({ ...prev, is_active: event.target.checked }))}
                                className="h-4 w-4 accent-[#06315b]" />
                            Aktifkan saat disimpan
                        </label>
                    </div>
                    <label className="block text-sm font-semibold text-slate-700">
                        Catatan audit (opsional)
                        <textarea rows={2} maxLength={500} value={form.reason}
                            onChange={(event) => setForm((prev) => ({ ...prev, reason: event.target.value }))}
                            placeholder="Alasan pembuatan atau perubahan kode"
                            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal outline-none focus:border-[#06315b]" />
                    </label>
                    <div className="flex flex-wrap gap-2">
                        <button type="submit" disabled={saving}
                            className="rounded-lg bg-[#06315b] px-5 py-2.5 text-xs font-bold text-amber-300 disabled:opacity-60">
                            {saving ? 'Menyimpan...' : editingId ? 'Simpan Perubahan' : 'Buat Kode Promo'}
                        </button>
                        {editingId && <button type="button" onClick={resetForm} className="rounded-lg border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-600">Batal</button>}
                    </div>
                </form>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 className="font-bold text-[#06315b]">Daftar Kode Promo</h3>
                        <p className="mt-1 text-xs text-slate-500">Pemakaian kuota bertambah secara atomik pada submit invoice pertama.</p>
                    </div>
                    <button type="button" onClick={() => refresh()} disabled={loading} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50">Refresh</button>
                </div>
                {loading ? <p className="py-6 text-center text-sm text-slate-500">Memuat kode promo...</p>
                    : codes.length === 0 ? <p className="py-6 text-center text-sm text-slate-500">Belum ada kode promo. Buat kode bulanan pertama di atas.</p>
                        : <div className="space-y-3">
                            {codes.map((item) => (
                                <article key={item.id} className="rounded-xl border border-slate-200 p-4">
                                    <div className="flex flex-wrap items-start justify-between gap-3">
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <h4 className="font-extrabold tracking-wide text-[#06315b]">{item.code}</h4>
                                                <span className={'rounded-full px-2 py-0.5 text-[10px] font-bold ' + (item.is_active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600')}>
                                                    {item.is_active ? 'AKTIF' : 'NONAKTIF'}
                                                </span>
                                            </div>
                                            <p className="mt-1 text-xs text-slate-500">{item.label || 'Tanpa label'} · {item.period_month || 'Periode bulanan tidak diisi'}</p>
                                        </div>
                                        <div className="flex flex-wrap gap-2">
                                            <button type="button" onClick={() => editCode(item)} className="rounded-lg border border-slate-300 px-3 py-2 text-[11px] font-bold text-slate-700">Ubah</button>
                                            <button type="button" disabled={busyId === item.id} onClick={() => toggleActive(item)}
                                                className="rounded-lg border border-slate-300 px-3 py-2 text-[11px] font-bold text-slate-700 disabled:opacity-50">
                                                {busyId === item.id ? 'Memproses...' : item.is_active ? 'Nonaktifkan' : 'Aktifkan'}
                                            </button>
                                        </div>
                                    </div>
                                    <div className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
                                        <div><p className="text-slate-500">Potongan pendaftaran</p><p className="mt-0.5 font-bold text-slate-900">{formatRupiah(item.registration_discount_amount_idr)}</p></div>
                                        <div><p className="text-slate-500">Potongan ekstra Platinum</p><p className="mt-0.5 font-bold text-slate-900">{formatRupiah(item.platinum_extra_discount_amount_idr)}</p></div>
                                        <div><p className="text-slate-500">Pemakaian kuota</p><p className="mt-0.5 font-bold text-slate-900">{Number(item.quota_used) || 0} / {item.quota_limit === null ? '∞' : item.quota_limit}</p></div>
                                    </div>
                                    <p className="mt-3 text-[11px] text-slate-500">Berlaku {formatDate(item.valid_from)} s.d. {formatDate(item.valid_until)} (WIB)</p>
                                </article>
                            ))}
                        </div>}
            </section>
        </div>
    );
}
