'use client';

import { useEffect, useState } from 'react';
import { calculateReferralDepartureDiscount } from '@/lib/h2-package-pricing';

function rupiah(value) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency', currency: 'IDR', maximumFractionDigits: 0
  }).format(Number(value) || 0);
}

function referralDiscount(base, pkg, config) {
  if (!config || config.valid === false) return 0;
  return calculateReferralDepartureDiscount({
    baseAmount: base,
    packageIsPlatinum: pkg?.is_platinum === true,
    targetScope: config.target_scope || config.referral_target_scope_snapshot,
    discountType: config.departure_discount_type || config.referral_discount_type_snapshot,
    discountValue: config.departure_discount_value ?? config.referral_discount_value_snapshot,
    appliesTo: config.departure_discount_apply_to || config.referral_discount_apply_to_snapshot
  });
}

export default function H2DeparturePackageSelection({ onSelectionChange, referralValidation, campus, major }) {
  const [data, setData] = useState(null);
  const [selectedPackageId, setSelectedPackageId] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const query = new URLSearchParams({ campus: campus || '', major: major || '' });
    Promise.resolve()
      .then(() => {
        if (!active) return null;
        setLoading(true);
        setError('');
        setSelectedPackageId('');
        onSelectionChange?.(null);
        return fetch('/api/departure-package-selection?' + query.toString(), { cache: 'no-store' });
      })
      .then(async (response) => {
        if (!response) return null;
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.success !== true) {
          throw new Error(result?.message || 'Pilihan paket belum dapat dimuat.');
        }
        return result;
      })
      .then((result) => {
        if (!active || !result) return;
        setData(result);
        if (result.selection_current && result.selection?.selection_kind === 'REGULAR' && result.selection.package_id) {
          setSelectedPackageId(result.selection.package_id);
          if (!result.locked) onSelectionChange?.({
            selection_kind: 'REGULAR', package_id: result.selection.package_id
          });
        } else if (result.is_general_major && !result.locked) {
          onSelectionChange?.({ selection_kind: 'JURUSAN_UMUM', package_id: null });
        } else if (result.locked) {
          onSelectionChange?.(null);
        }
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Gagal memuat pilihan paket.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [onSelectionChange, campus, major]);

  const selectPackage = (packageId) => {
    if (data?.locked) return;
    setSelectedPackageId(packageId);
    onSelectionChange?.({ selection_kind: 'REGULAR', package_id: packageId });
  };

  const selectGeneral = () => {
    if (data?.locked) return;
    onSelectionChange?.({ selection_kind: 'JURUSAN_UMUM', package_id: null });
  };

  const currentConfig = referralValidation?.valid === true
    ? referralValidation
    : data?.selection || null;

  if (loading) {
    return <section className="rounded-xl border border-slate-200 p-4 text-xs text-slate-500">Memuat kartu paket keberangkatan...</section>;
  }
  if (error) {
    return <section role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700">{error}</section>;
  }
  if (!data) return null;

  const isGeneral = data.is_general_major === true;
  const isLocked = data.locked === true;
  const savedSelection = data.selection_current ? data.selection : null;

  return (
    <section className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/40 p-4">
      <div>
        <h3 className="text-sm font-extrabold text-[#06315b]">Paket Keberangkatan (Wajib Dipilih di H2)</h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-600">
          Pilihan paket disimpan per pendaftar. Invoice paket baru diterbitkan setelah pembayaran pendaftaran lunas dan seluruh berkas wajib berstatus Approved.
        </p>
      </div>
      {isLocked && (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
          Pilihan H2 terkunci karena order, invoice, atau cicilan paket telah aktif. Perubahan lanjutan dilakukan melalui Admin sesuai tab Perubahan Paket & Refund.
        </p>
      )}
      {data.major_required === false && (
        <p className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900">
          Markaz Lughah tidak memerlukan input jurusan. Pilih Program dan Paket Keberangkatan di bawah ini.
        </p>
      )}
      {isGeneral ? (
        <button
          type="button"
          onClick={selectGeneral}
          disabled={isLocked}
          aria-pressed={savedSelection?.selection_kind === 'JURUSAN_UMUM'}
          className={'w-full rounded-xl border-2 p-4 text-left ' + (isLocked || savedSelection?.selection_kind === 'JURUSAN_UMUM'
            ? 'border-[#06315b] bg-white' : 'border-slate-200 bg-white hover:border-[#06315b]')}
        >
          <span className="block text-sm font-extrabold text-[#06315b]">Jurusan Umum</span>
          <span className="mt-1 block text-lg font-black text-amber-700">Tanya Admin</span>
          <span className="mt-1 block text-xs text-slate-600">Harga khusus akan ditetapkan Admin Keuangan atau Super Admin pada sub-tab Pembayaran.</span>
          <span className="mt-2 block text-[11px] font-bold text-emerald-700">Dipilih sebagai paket khusus Jurusan Umum</span>
        </button>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {data.packages.map((pkg) => {
            const base = Number(pkg.estimated_base_amount_idr || pkg.base_price_idr);
            const discount = referralDiscount(base, pkg, currentConfig);
            const net = base - discount;
            const selected = selectedPackageId === pkg.id || savedSelection?.package_id === pkg.id;
            return (
              <button
                type="button"
                key={pkg.id}
                onClick={() => selectPackage(pkg.id)}
                disabled={isLocked}
                aria-pressed={selected}
                className={'rounded-xl border-2 bg-white p-4 text-left ' + (selected ? 'border-[#06315b] ring-2 ring-blue-100' : 'border-slate-200 hover:border-[#06315b]')}
              >
                <span className="block text-sm font-extrabold text-[#06315b]">{pkg.name}</span>
                {discount > 0 ? (
                  <>
                    <span className="mt-2 block text-xs text-slate-500 line-through">{rupiah(base)}</span>
                    <span className="mt-1 block text-[11px] font-semibold text-emerald-700">Potongan referral paket: {rupiah(discount)}</span>
                  </>
                ) : <span className="mt-2 block text-xs text-slate-500">Harga dasar paket</span>}
                <span className="mt-1 block text-lg font-black text-amber-700">{rupiah(net)}</span>
                {pkg.description && <span className="mt-2 block text-[11px] leading-relaxed text-slate-600">{pkg.description}</span>}
                <span className={'mt-3 inline-block rounded-full px-2.5 py-1 text-[10px] font-bold ' + (selected ? 'bg-[#06315b] text-white' : 'bg-slate-100 text-slate-600')}>
                  {selected ? 'Dipilih' : 'Pilih paket'}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {!isGeneral && data.packages.length === 0 && (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          Belum ada paket reguler yang sesuai dengan kombinasi kampus dan jurusan ini. Periksa kembali pilihan Program dan Jurusan.
        </p>
      )}
      {!isLocked && !isGeneral && !selectedPackageId && data.packages.length > 0 && (
        <p className="text-[11px] font-semibold text-amber-800">Pilih satu paket agar dapat melanjutkan ke H3.</p>
      )}
    </section>
  );
}
