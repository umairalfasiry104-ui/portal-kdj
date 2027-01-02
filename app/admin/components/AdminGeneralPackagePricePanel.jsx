'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { calculateReferralDepartureDiscount } from '@/lib/h2-package-pricing';

function rupiah(value) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency', currency: 'IDR', maximumFractionDigits: 0
  }).format(Number(value) || 0);
}

function formatHistoryDate(value) {
  if (!value) return 'Waktu tidak tersedia';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Waktu tidak valid';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short'
  }).format(date) + ' WIB';
}

export default function AdminGeneralPackagePricePanel({ pendaftarId }) {
  const [state, setState] = useState(null);
  const [amount, setAmount] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/departure-package-price?pendaftar_id=' + encodeURIComponent(pendaftarId), {
        cache: 'no-store'
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true) {
        throw new Error(result?.message || 'Gagal memuat harga paket.');
      }
      setState(result);
      setAmount(result.custom_price_idr ? String(result.custom_price_idr) : '');
    } catch (loadError) {
      setError(loadError.message || 'Gagal memuat harga paket.');
    } finally {
      setLoading(false);
    }
  }, [pendaftarId]);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const preview = useMemo(() => {
    const price = Number(amount);
    if (!Number.isSafeInteger(price) || price <= 0 || !state) return null;
    const discount = calculateReferralDepartureDiscount({
      baseAmount: price,
      packageIsPlatinum: false,
      targetScope: state.referral_target_scope_snapshot,
      discountType: state.referral_discount_type_snapshot,
      discountValue: state.referral_discount_value_snapshot,
      appliesTo: state.referral_discount_apply_to_snapshot
    });
    return { discount, net: price - discount };
  }, [amount, state]);

  const save = async () => {
    const customPrice = Number(amount);
    if (!Number.isSafeInteger(customPrice) || customPrice <= 0) {
      setError('Nominal harga harus Rupiah bulat lebih besar dari Rp0.');
      return;
    }
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/departure-package-price', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pendaftar_id: pendaftarId, custom_price_idr: customPrice })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true) {
        throw new Error(result?.message || 'Gagal menyimpan harga paket khusus.');
      }
      setState(result);
      setAmount(result.custom_price_idr ? String(result.custom_price_idr) : String(customPrice));
      setMessage(result.invoice_result?.issued
        ? 'Harga tersimpan. Prasyarat lengkap dan invoice paket berhasil diterbitkan.'
        : 'Harga khusus tersimpan dan tercatat pada audit per pendaftar.');
      window.dispatchEvent(new CustomEvent('kdj:financial-documents-updated', { detail: { pendaftarId } }));
    } catch (saveError) {
      setError(saveError.message || 'Gagal menyimpan harga paket khusus.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mt-4 rounded-xl border border-violet-200 bg-violet-50/40 p-4 space-y-3">
      <div>
        <h4 className="text-xs font-extrabold uppercase text-[#06315b]">Harga Paket Khusus (Jurusan Umum)</h4>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
          Harga ditetapkan per pendaftar. Perubahan tidak mengubah harga master paket.
        </p>
      </div>
      {loading && <p className="text-xs text-slate-500">Memuat data paket...</p>}
      {!loading && state?.selection_kind === 'REGULAR' && (
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <p className="text-xs font-bold text-slate-700">Harga mengikuti paket reguler</p>
          <p className="mt-1 text-base font-black text-[#06315b]">{rupiah(state.base_amount_idr)}</p>
          <p className="mt-1 text-[11px] text-slate-500">Harga khusus tidak berlaku untuk pilihan paket reguler.</p>
        </div>
      )}
      {!loading && !state?.selection_kind && (
        <p className="rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-600">
          Pendaftar belum menyimpan pilihan paket pada H2.
        </p>
      )}
      {!loading && state?.selection_kind === 'JURUSAN_UMUM' && (
        <>
          {state.locked ? (
            <div className="rounded-lg border border-slate-200 bg-white p-3">
              <p className="text-xs font-bold text-slate-700">Harga paket terkunci karena invoice/cicilan telah aktif.</p>
              <p className="mt-1 text-base font-black text-[#06315b]">{state.custom_price_idr ? rupiah(state.custom_price_idr) : 'Belum ditetapkan'}</p>
            </div>
          ) : (
            <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3">
              <label className="block text-xs font-bold text-slate-700">
                Nominal harga khusus (Rupiah)
                <input
                  type="number"
                  min="1"
                  step="1"
                  inputMode="numeric"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-900"
                  placeholder="Masukkan harga paket"
                />
              </label>
              <div className="grid gap-2 rounded-lg bg-slate-50 p-3 text-xs sm:grid-cols-3">
                <div><p className="text-slate-500">Harga dasar</p><p className="mt-0.5 font-bold text-slate-900">{preview ? rupiah(Number(amount)) : '—'}</p></div>
                <div><p className="text-slate-500">Potongan referral paket</p><p className="mt-0.5 font-bold text-emerald-700">{preview ? rupiah(preview.discount) : '—'}</p></div>
                <div><p className="text-slate-500">Total bersih tagihan</p><p className="mt-0.5 font-black text-[#06315b]">{preview && preview.net > 0 ? rupiah(preview.net) : '—'}</p></div>
              </div>
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving || !preview || preview.net <= 0}
                className="rounded-lg bg-[#06315b] px-4 py-2.5 text-xs font-extrabold text-white disabled:opacity-50"
              >
                {saving ? 'Menyimpan...' : 'Simpan Harga'}
              </button>
            </div>
          )}
        </>
      )}
      <section className="rounded-lg border border-slate-200 bg-white p-3" aria-label="Riwayat Perubahan Harga">
        <h5 className="text-xs font-extrabold text-[#06315b]">Riwayat Perubahan Harga</h5>
        {Array.isArray(state?.price_history) && state.price_history.length > 0 ? (
          <ol className="mt-2 space-y-2">
            {state.price_history.map((event) => (
              <li key={event.id} className="flex flex-wrap items-start justify-between gap-2 border-t border-slate-100 pt-2 text-[11px]">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-700">{formatHistoryDate(event.created_at)}</p>
                  <p className="mt-0.5 text-slate-500">{event.previous_custom_price_idr == null ? 'Harga sebelumnya belum ditetapkan' : rupiah(event.previous_custom_price_idr)} <span aria-hidden="true">&rarr;</span> {rupiah(event.new_custom_price_idr)}</p>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-2 text-[11px] text-slate-500">Belum ada perubahan harga yang tercatat.</p>
        )}
      </section>
      {error && <p role="alert" className="text-xs font-semibold text-red-700">{error}</p>}
      {message && <p role="status" className="text-xs font-semibold text-emerald-700">{message}</p>}
    </section>
  );
}
