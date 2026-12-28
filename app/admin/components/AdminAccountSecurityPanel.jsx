'use client';

import { useState } from 'react';

function formatLastLogin(value) {
  if (!value) return 'Belum pernah login';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Data waktu tidak valid';
  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Jakarta'
  }).format(date) + ' WIB';
}

export default function AdminAccountSecurityPanel({
  admins = [],
  currentAdminId,
  onRefresh = () => {}
}) {
  const [busyKey, setBusyKey] = useState('');
  const [message, setMessage] = useState('');

  const runAction = async (admin, action) => {
    const isSelfRevoke = action === 'revoke-sessions' && admin.id === currentAdminId;
    const confirmation = action === 'unlock'
      ? `Reset lockout untuk akun ${admin.username || admin.nama_admin}?`
      : isSelfRevoke
        ? 'Cabut seluruh sesi akun Super Admin yang sedang digunakan? Anda akan logout setelah tindakan berhasil.'
        : `Cabut seluruh sesi aktif ${admin.username || admin.nama_admin}?`;

    if (!window.confirm(confirmation)) return;

    const key = `${action}:${admin.id}`;
    setBusyKey(key);
    setMessage('');
    try {
      const response = await fetch(`/api/admin/auth/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_admin_id: admin.id })
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || result?.success !== true) {
        throw new Error(result?.message || 'Tindakan keamanan Admin gagal.');
      }

      setMessage(result.message || 'Tindakan keamanan berhasil.');
      if (isSelfRevoke) {
        window.location.reload();
        return;
      }
      await onRefresh();
    } catch (error) {
      setMessage(error?.message || 'Terjadi kesalahan jaringan.');
    } finally {
      setBusyKey('');
    }
  };

  return (
    <section className="mt-5 rounded-2xl border border-amber-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="mb-4 border-b border-slate-100 pb-3">
        <h3 className="font-extrabold text-[#06315b]">Keamanan Akun Admin</h3>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          Hanya Super Admin yang dapat membuka lockout dan mencabut seluruh sesi aktif akun Admin.
        </p>
      </div>

      {message && (
        <p role="status" className="mb-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
          {message}
        </p>
      )}

      <div className="divide-y divide-slate-100">
        {admins.length === 0 ? (
          <p className="py-3 text-sm text-slate-500">Belum ada akun Admin.</p>
        ) : admins.map((admin) => {
          const unlockKey = `unlock:${admin.id}`;
          const revokeKey = `revoke-sessions:${admin.id}`;
          return (
            <div key={admin.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-[#06315b]">
                  {admin.nama_admin} <span className="font-mono text-xs font-normal text-slate-500">(@{admin.username || '-'})</span>
                </p>
                <p className="mt-1 text-xs text-slate-500">{admin.role} · {admin.is_active ? 'Aktif' : 'Nonaktif'}</p>
                <p className="mt-1 text-[11px] text-slate-500">Login terakhir: {formatLastLogin(admin.last_login_at)}</p>
              </div>

              <div className="flex shrink-0 flex-wrap gap-2">
                <button
                  type="button"
                  disabled={Boolean(busyKey)}
                  onClick={() => void runAction(admin, 'unlock')}
                  className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                >
                  {busyKey === unlockKey ? 'Memproses...' : 'Unlock'}
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyKey)}
                  onClick={() => void runAction(admin, 'revoke-sessions')}
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                >
                  {busyKey === revokeKey ? 'Memproses...' : 'Revoke Sessions'}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
