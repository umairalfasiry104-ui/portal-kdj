'use client';

import { useEffect, useState } from 'react';

function rupiah(value) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency', currency: 'IDR', maximumFractionDigits: 0
  }).format(Number(value) || 0);
}

export default function DeparturePackageSummary() {
  const [selection, setSelection] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetch('/api/departure-package-selection', { cache: 'no-store' })
      .then(async (response) => {
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.success !== true) {
          throw new Error(result?.message || 'Ringkasan paket belum dapat dimuat.');
        }
        if (active) setSelection(result.selection || null);
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Ringkasan paket belum dapat dimuat.');
      });
    return () => { active = false; };
  }, []);

  if (error) return <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">{error}</p>;
  if (!selection) {
    return (
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="text-xs font-extrabold uppercase text-[#06315b]">Ringkasan Paket Terpilih</h3>
        <p className="mt-2 text-xs text-slate-600">Pilihan paket belum disimpan. Lengkapi pilihan paket pada Halaman 2 sebelum melanjutkan.</p>
      </section>
    );
  }

  const general = selection.selection_kind === 'JURUSAN_UMUM';
  const base = general ? selection.custom_price_idr : selection.base_amount_idr;
  const discount = Number(selection.departure_discount_amount_idr) || 0;
  const net = general ? selection.net_amount_idr : selection.net_amount_idr;

  return (
    <section className="rounded-xl border border-blue-200 bg-white p-4 space-y-2">
      <h3 className="text-xs font-extrabold uppercase text-[#06315b]">Ringkasan Paket Terpilih</h3>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-extrabold text-[#06315b]">{selection.package_name_snapshot || 'Paket Keberangkatan'}</p>
          <p className="text-[11px] text-slate-500">{general ? 'Jurusan Umum — Harga ditetapkan Admin' : 'Paket reguler'}</p>
        </div>
        <span className="rounded-full bg-emerald-50 px-3 py-1 text-[10px] font-bold text-emerald-800">Tersimpan di H2</span>
      </div>
      <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
        <div><p className="text-slate-500">Harga dasar</p><p className="mt-0.5 font-bold text-slate-900">{base ? rupiah(base) : general ? 'Tanya Admin' : '—'}</p></div>
        <div><p className="text-slate-500">Potongan referral paket</p><p className="mt-0.5 font-bold text-emerald-700">{rupiah(discount)}</p></div>
        <div><p className="text-slate-500">Total bersih</p><p className="mt-0.5 font-black text-[#06315b]">{net ? rupiah(net) : general ? 'Menunggu harga Admin' : '—'}</p></div>
      </div>
    </section>
  );
}
