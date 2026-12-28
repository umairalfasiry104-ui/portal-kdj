'use client';

import { useCallback, useEffect, useState } from 'react';

const STANDARD_MAJORS = ['Fiqh wa Ushul', 'Ushuluddin', 'Ekonomi Syariah', 'Dirosat Islamiyah', 'Sastra Arab'];
const WISE_ONLINE_MAJORS = ["Fiqh Syafi'i", 'Fiqh Hanafi', 'Fiqh Maliki'];
const LEGACY_MAJORS = ['Syariah', 'Aqidah', 'Fiqh wa Ushuluhu', 'Bahasa & Sastra Arab', 'Syariah / Ushuluddin'];
const CAMPUS_GROUPS = [
    { campus: 'University of Jordan', kind: 'offline' },
    { campus: 'Yarmouk University', kind: 'offline' },
    { campus: 'WISE University', kind: 'offline' },
    { campus: 'WISE Online', kind: 'wise-online' },
    { campus: 'Markaz Lughah (WISE University)', kind: 'markaz' },
    { campus: 'Mutah University', kind: 'legacy' },
    { campus: 'WISE', kind: 'legacy' }
];

const EMPTY_FORM = {
    id: '', name: '', base_price_idr: '', description: '',
    includes_ticket_visa: false, is_platinum: false, is_active: true,
    sort_order: '100', eligibility: {}
};

function formatRupiah(value) {
    return new Intl.NumberFormat('id-ID', {
        style: 'currency', currency: 'IDR', maximumFractionDigits: 0
    }).format(Number(value) || 0);
}

function buildEligibilityState(rows = []) {
    const state = {};
    for (const row of rows) {
        const current = state[row.campus] || { all: false, majors: [], noMajor: false };
        if (row.all_majors === true) {
            current.all = true;
            current.majors = [];
        } else if (row.major === null || row.major === undefined || row.major === '') {
            current.noMajor = true;
        } else if (!current.all && !current.majors.includes(row.major)) {
            current.majors.push(row.major);
        }
        state[row.campus] = current;
    }
    return state;
}

function flattenEligibility(state) {
    const rows = [];
    for (const group of CAMPUS_GROUPS) {
        const selection = state[group.campus];
        if (!selection) continue;
        if (group.kind === 'offline' && selection.all) {
            rows.push({ campus: group.campus, major: null, all_majors: true });
            continue;
        }
        for (const major of selection.majors || []) {
            rows.push({ campus: group.campus, major, all_majors: false });
        }
        if (selection.noMajor) {
            rows.push({ campus: group.campus, major: null, all_majors: false });
        }
    }
    return rows;
}

function isCampusSelected(state, campus) {
    const entry = state[campus];
    return Boolean(entry && (entry.all || entry.noMajor || entry.majors?.length));
}

export default function AdminDeparturePackageMasterPanel() {
    const [packages, setPackages] = useState([]);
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
            const response = await fetch('/api/admin/departure-packages', { cache: 'no-store' });
            const result = await response.json().catch(() => null);
            if (!response.ok || result?.success !== true) {
                throw new Error(result?.message || 'Gagal memuat Master Paket.');
            }
            setPackages(Array.isArray(result.all_packages) ? result.all_packages : (result.packages || []));
        } catch (err) {
            setError(err.message || 'Gagal memuat Master Paket.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let active = true;
        const load = async () => {
            try {
                const response = await fetch('/api/admin/departure-packages', { cache: 'no-store' });
                const result = await response.json().catch(() => null);
                if (!response.ok || result?.success !== true) throw new Error(result?.message || 'Gagal memuat Master Paket.');
                if (active) setPackages(Array.isArray(result.all_packages) ? result.all_packages : (result.packages || []));
            } catch (err) {
                if (active) setError(err.message || 'Gagal memuat Master Paket.');
            } finally {
                if (active) setLoading(false);
            }
        };
        void load();
        return () => { active = false; };
    }, []);

    const resetForm = () => {
        setEditingId(null);
        setForm(EMPTY_FORM);
    };

    const editPackage = (item) => {
        setEditingId(item.id);
        setForm({
            id: item.id,
            name: item.name || '',
            base_price_idr: String(item.base_price_idr ?? ''),
            description: item.description || '',
            includes_ticket_visa: item.includes_ticket_visa === true,
            is_platinum: item.is_platinum === true,
            is_active: item.is_active === true,
            sort_order: String(item.sort_order ?? 100),
            eligibility: buildEligibilityState(item.eligibility || [])
        });
        setMessage('');
        setError('');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const setCampusAll = (campus, checked) => {
        setForm((prev) => ({
            ...prev,
            eligibility: {
                ...prev.eligibility,
                [campus]: { all: checked, majors: [], noMajor: false }
            }
        }));
    };

    const toggleMajor = (campus, major, checked, noMajor = false) => {
        setForm((prev) => {
            const current = prev.eligibility[campus] || { all: false, majors: [], noMajor: false };
            if (noMajor) {
                return {
                    ...prev,
                    eligibility: {
                        ...prev.eligibility,
                        [campus]: { ...current, all: false, noMajor: checked }
                    }
                };
            }
            const majors = checked
                ? [...new Set([...(current.majors || []), major])]
                : (current.majors || []).filter((value) => value !== major);
            return {
                ...prev,
                eligibility: {
                    ...prev.eligibility,
                    [campus]: { ...current, all: false, majors }
                }
            };
        });
    };

    const savePayload = async (payload, method) => {
        const response = await fetch('/api/admin/departure-packages', {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.success !== true) {
            throw new Error(result?.message || 'Gagal menyimpan Master Paket.');
        }
    };

    const submit = async (event) => {
        event.preventDefault();
        setSaving(true);
        setError('');
        setMessage('');
        const eligibility = flattenEligibility(form.eligibility);
        try {
            await savePayload({
                ...form,
                base_price_idr: Number(form.base_price_idr),
                sort_order: Number(form.sort_order),
                eligibility
            }, editingId ? 'PATCH' : 'POST');
            setMessage(editingId
                ? 'Master Paket berhasil diperbarui. Harga baru hanya berlaku untuk pemilihan/perubahan paket berikutnya.'
                : 'Paket baru berhasil dibuat.');
            resetForm();
            await refresh();
        } catch (err) {
            setError(err.message || 'Gagal menyimpan Master Paket.');
        } finally {
            setSaving(false);
        }
    };

    const toggleActive = async (item) => {
        const next = !item.is_active;
        if (!window.confirm((next ? 'Aktifkan' : 'Nonaktifkan') + ' paket "' + item.name + '"? Order dan invoice historis tidak akan diubah.')) return;
        setBusyId(item.id);
        setError('');
        setMessage('');
        try {
            await savePayload({
                id: item.id,
                name: item.name,
                base_price_idr: item.base_price_idr,
                description: item.description || '',
                includes_ticket_visa: item.includes_ticket_visa === true,
                is_platinum: item.is_platinum === true,
                is_active: next,
                sort_order: item.sort_order ?? 100,
                eligibility: item.eligibility || []
            }, 'PATCH');
            setMessage('Status paket berhasil ' + (next ? 'diaktifkan.' : 'dinonaktifkan.') + ' Harga baru hanya berlaku untuk pemilihan/perubahan paket berikutnya.');
            await refresh();
        } catch (err) {
            setError(err.message || 'Status paket gagal diubah.');
        } finally {
            setBusyId(null);
        }
    };

    const renderMajorChecks = (campus, majors) => (
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {majors.map((major) => (
                <label key={major} className="flex items-start gap-2 text-xs text-slate-700">
                    <input
                        type="checkbox"
                        checked={form.eligibility[campus]?.majors?.includes(major) || false}
                        onChange={(event) => toggleMajor(campus, major, event.target.checked)}
                        className="mt-0.5 rounded border-slate-300"
                    />
                    <span>{major}</span>
                </label>
            ))}
        </div>
    );

    return (
        <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-slate-500">Master Data Keberangkatan</p>
                <h2 className="mt-1 text-xl font-extrabold text-[#06315b]">Master Paket Keberangkatan</h2>
                <p className="mt-2 max-w-4xl text-sm text-slate-600">
                    Kelola katalog paket, harga, flag tiket/visa, status Platinum, urutan tampil, serta eligibility kampus dan jurusan.
                    Paket WISE Online dan Markaz Lughah tidak disediakan otomatis; tambahkan paket serta harga khusus setelah keputusan Admin.
                </p>
                <p className="mt-2 text-xs font-semibold text-amber-800">
                    Harga baru hanya berlaku untuk pemilihan/perubahan paket berikutnya. Order, cicilan, invoice, dan kuitansi historis tetap menggunakan snapshot yang sudah tersimpan.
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
                        <h3 className="font-bold text-[#06315b]">{editingId ? 'Ubah Paket Keberangkatan' : 'Buat Paket Keberangkatan'}</h3>
                        <p className="mt-1 text-xs text-slate-500">Kode paket adalah identitas permanen dan tidak dapat diganti setelah dibuat.</p>
                    </div>
                    {editingId && <button type="button" onClick={resetForm} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700">Batal edit</button>}
                </div>

                <form onSubmit={submit} className="space-y-5">
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <label className="block text-sm font-semibold text-slate-700">
                            Kode paket
                            <input required value={form.id} disabled={Boolean(editingId)} maxLength={64}
                                onChange={(event) => setForm((prev) => ({ ...prev, id: event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') }))}
                                placeholder="PLATINUM_WISE_ONLINE"
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal uppercase outline-none focus:border-[#06315b] disabled:bg-slate-100" />
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Nama paket
                            <input required value={form.name} maxLength={160}
                                onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
                                placeholder="Nama paket sesuai keputusan Admin"
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Harga dasar (Rupiah)
                            <input required type="number" min="1" step="1" value={form.base_price_idr}
                                onChange={(event) => setForm((prev) => ({ ...prev, base_price_idr: event.target.value }))}
                                placeholder="54500000"
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                        </label>
                        <label className="block text-sm font-semibold text-slate-700">
                            Urutan tampil
                            <input required type="number" min="0" step="1" value={form.sort_order}
                                onChange={(event) => setForm((prev) => ({ ...prev, sort_order: event.target.value }))}
                                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                        </label>
                    </div>

                    <label className="block text-sm font-semibold text-slate-700">
                        Deskripsi dan fasilitas
                        <textarea rows={3} maxLength={2000} value={form.description}
                            onChange={(event) => setForm((prev) => ({ ...prev, description: event.target.value }))}
                            className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-[#06315b]" />
                    </label>

                    <div className="flex flex-wrap gap-5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                        <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                            <input type="checkbox" checked={form.includes_ticket_visa}
                                onChange={(event) => setForm((prev) => ({ ...prev, includes_ticket_visa: event.target.checked }))}
                                className="rounded border-slate-300" />
                            Termasuk tiket dan visa
                        </label>
                        <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                            <input type="checkbox" checked={form.is_platinum}
                                onChange={(event) => setForm((prev) => ({ ...prev, is_platinum: event.target.checked }))}
                                className="rounded border-slate-300" />
                            Paket Platinum (eligible diskon snapshot)
                        </label>
                        <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                            <input type="checkbox" checked={form.is_active}
                                onChange={(event) => setForm((prev) => ({ ...prev, is_active: event.target.checked }))}
                                className="rounded border-slate-300" />
                            Paket aktif
                        </label>
                    </div>

                    <div className="space-y-3">
                        <div>
                            <h4 className="text-sm font-bold text-[#06315b]">Eligibility kampus dan jurusan</h4>
                            <p className="mt-1 text-xs text-slate-500">Pilih tepat kampus/jurusan yang boleh membeli paket ini. Semua jurusan adalah wildcard kampus offline dan tetap mengecualikan Umum.</p>
                        </div>
                        {CAMPUS_GROUPS.map((group) => {
                            const entry = form.eligibility[group.campus] || { all: false, majors: [], noMajor: false };
                            const majors = group.kind === 'wise-online'
                                ? WISE_ONLINE_MAJORS
                                : group.kind === 'legacy'
                                    ? [...STANDARD_MAJORS, ...LEGACY_MAJORS]
                                    : STANDARD_MAJORS;
                            return (
                                <div key={group.campus} className="rounded-xl border border-slate-200 p-3">
                                    <label className="flex items-center gap-2 text-sm font-bold text-slate-800">
                                        <input type="checkbox" checked={isCampusSelected(form.eligibility, group.campus)}
                                            onChange={(event) => {
                                                const checked = event.target.checked;
                                                if (!checked) {
                                                    setForm((prev) => {
                                                        const next = { ...prev.eligibility };
                                                        delete next[group.campus];
                                                        return { ...prev, eligibility: next };
                                                    });
                                                } else if (group.kind === 'offline') {
                                                    setCampusAll(group.campus, true);
                                                } else if (group.kind === 'markaz') {
                                                    toggleMajor(group.campus, null, true, true);
                                                } else {
                                                    toggleMajor(group.campus, majors[0], true);
                                                }
                                            }}
                                            className="rounded border-slate-300" />
                                        {group.campus}
                                        {group.kind === 'legacy' && <span className="text-[10px] font-medium text-slate-400">Historis</span>}
                                    </label>

                                    {group.kind === 'offline' && (
                                        <label className="mt-3 flex items-start gap-2 text-xs font-semibold text-slate-700">
                                            <input type="checkbox" checked={entry.all}
                                                onChange={(event) => setCampusAll(group.campus, event.target.checked)}
                                                className="mt-0.5 rounded border-slate-300" />
                                            Semua jurusan aktif (kecuali Umum)
                                        </label>
                                    )}
                                    {group.kind === 'markaz' && (
                                        <label className="mt-3 flex items-start gap-2 text-xs text-slate-700">
                                            <input type="checkbox" checked={entry.noMajor}
                                                onChange={(event) => toggleMajor(group.campus, null, event.target.checked, true)}
                                                className="mt-0.5 rounded border-slate-300" />
                                            Tanpa jurusan (major NULL)
                                        </label>
                                    )}
                                    {group.kind !== 'markaz' && group.kind !== 'offline' && renderMajorChecks(group.campus, majors)}
                                    {group.kind === 'offline' && !entry.all && renderMajorChecks(group.campus, majors)}
                                    {group.kind === 'wise-online' && (
                                        <p className="mt-2 text-[10px] text-slate-500">WISE Online hanya menerima eligibility per mazhab (Fiqh Syafi&apos;i, Fiqh Hanafi, atau Fiqh Maliki).</p>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                        <button type="submit" disabled={saving}
                            className="rounded-xl bg-[#06315b] px-5 py-3 text-sm font-bold text-white disabled:opacity-50">
                            {saving ? 'Menyimpan...' : editingId ? 'Simpan Perubahan Paket' : 'Buat Paket'}
                        </button>
                        <span className="text-xs text-slate-500">Tidak tersedia aksi hapus permanen.</span>
                    </div>
                </form>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
                <div className="mb-4 flex items-center justify-between gap-3">
                    <div>
                        <h3 className="font-bold text-[#06315b]">Daftar Master Paket</h3>
                        <p className="mt-1 text-xs text-slate-500">Jumlah order pemakai adalah referensi histori; paket nonaktif tetap disimpan.</p>
                    </div>
                    <button type="button" onClick={refresh} disabled={loading}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50">
                        {loading ? 'Memuat...' : 'Muat ulang'}
                    </button>
                </div>
                {loading ? (
                    <p className="text-sm text-slate-500">Memuat daftar paket...</p>
                ) : packages.length === 0 ? (
                    <p className="text-sm text-slate-500">Belum ada master paket.</p>
                ) : (
                    <div className="space-y-3">
                        {packages.map((item) => (
                            <article key={item.id} className="rounded-xl border border-slate-200 p-4">
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <h4 className="text-sm font-extrabold text-[#06315b]">{item.name}</h4>
                                            {item.is_platinum && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">Platinum</span>}
                                            <span className={'rounded-full px-2 py-0.5 text-[10px] font-bold ' + (item.is_active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600')}>
                                                {item.is_active ? 'Aktif' : 'Nonaktif'}
                                            </span>
                                        </div>
                                        <p className="mt-1 text-xs text-slate-500">{item.id} · Urutan {item.sort_order ?? 100}</p>
                                        <p className="mt-1 text-base font-black text-slate-900">{formatRupiah(item.base_price_idr)}</p>
                                        <p className="mt-1 text-xs text-slate-600">{item.includes_ticket_visa ? 'Tiket dan visa termasuk' : 'Tiket dan visa tidak termasuk'} · {item.order_count || 0} order historis</p>
                                        <p className="mt-2 text-xs text-slate-600">{(item.eligibility || []).map((rule) => rule.campus + ' / ' + (rule.all_majors ? 'Semua jurusan' : (rule.major || 'Tanpa jurusan'))).join(' · ')}</p>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        <button type="button" onClick={() => editPackage(item)}
                                            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700">Edit</button>
                                        <button type="button" onClick={() => toggleActive(item)} disabled={busyId === item.id}
                                            className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50">
                                            {busyId === item.id ? 'Memproses...' : item.is_active ? 'Nonaktifkan' : 'Aktifkan'}
                                        </button>
                                    </div>
                                </div>
                            </article>
                        ))}
                    </div>
                )}
            </section>
        </div>
    );
}
