'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

const LABELS = {
  'pendaftar.verification.read': 'Melihat data pendaftaran',
  'pendaftar.verification.write': 'Verifikasi dokumen dan status pendaftaran',
  'pendaftar.finance.read': 'Melihat data pembayaran',
  'pendaftar.finance.write': 'Mengelola pembayaran',
  'pendaftar.registration_payment.review': 'Menyetujui / menolak biaya pendaftaran',
  'pendaftar.registration_payment.reopen': 'Membuka kembali tagihan pendaftaran',
  'pendaftar.notification.read': 'Melihat riwayat notifikasi',
  'pendaftar.notification.retry': 'Retry notifikasi',
  'pendaftar.status.generic.write': 'Mengubah status generik pendaftar',
  'pendaftar.catatan_admin.write': 'Mengubah catatan Admin',
  'pendaftar.catatan_pembayaran.write': 'Mengubah catatan pembayaran',
  'dokumen.academic.read': 'Melihat dokumen akademik',
  'dokumen.academic.review': 'Memverifikasi dokumen akademik',
  'dokumen.payment_proof.read': 'Melihat bukti pembayaran',
  'booking.read': 'Melihat jadwal konsultasi',
  'booking.manage': 'Mengelola jadwal konsultasi',
  'booking.create': 'Membuat jadwal konsultasi',
  'booking.outbox.retry_failed': 'Retry notifikasi gagal',
  'booking.outbox.triage_unknown': 'Meninjau notifikasi UNKNOWN',
  'booking.outbox.resolve_unknown': 'Menyelesaikan notifikasi UNKNOWN',
  'consultation.manage': 'Mengelola konsultasi',
  'monthly_knowledge.manage': 'Mengelola knowledge promo bulanan',
  'lead.qualification.read': 'Melihat kualifikasi lead',
  'lead.qualification.manage': 'Mengubah keputusan kualifikasi lead',
  'reports.daily.read': 'Melihat laporan harian',
  'admin.directory.read': 'Melihat direktori Admin'
};

const ROLE_HELP = {
  'Super Admin': 'Akses penuh. Role ini tidak dapat dibatasi melalui override permission.',
  'Admin Verifikator': 'Area verifikasi dokumen dan pendaftaran.',
  'Admin Konsultan': 'Area konsultasi, jadwal, dan kualifikasi lead.',
  'Admin Keuangan': 'Area pembayaran pendaftaran dan keberangkatan.',
  'Admin Viewer': 'Akses baca saja.'
};

const EMPTY_FORM = {
  nama_admin: '',
  username: '',
  email: '',
  no_wa: '',
  role: 'Admin Konsultan',
  reason: ''
};

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success !== true) {
    throw new Error(data.message || 'Permintaan gagal diproses.');
  }
  return data;
}

export default function AdminAccountsPanel({ currentAdmin }) {
  const [admins, setAdmins] = useState([]);
  const [roles, setRoles] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [permissions, setPermissions] = useState({});
  const [reasons, setReasons] = useState({});
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState('');
  const [notice, setNotice] = useState('');
  const [temporaryPassword, setTemporaryPassword] = useState(null);

  const roleLookup = useMemo(() => new Map(roles.map((item) => [item.role, item])), [roles]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/admin/accounts', { cache: 'no-store' });
      const data = await readJson(response);
      const rows = data.admins || [];
      setAdmins(rows);
      setRoles(data.roles || []);
      setDrafts(Object.fromEntries(rows.map((item) => [item.id, {
        nama_admin: item.nama_admin || '',
        username: item.username || '',
        email: item.email || '',
        no_wa: item.no_wa || '',
        role: item.role
      }])));
      setPermissions(Object.fromEntries(rows.map((item) => [item.id, item.permissions || []])));
    } catch (error) {
      setNotice(error.message || 'Direktori Admin gagal dimuat.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const task = Promise.resolve().then(() => load());
    return () => { void task.catch(() => {}); };
  }, [load]);

  const send = async (action, adminId, payload, reason) => {
    if (!reason || reason.trim().length < 3) {
      setNotice('Alasan perubahan wajib diisi minimal 3 karakter.');
      return;
    }
    const key = adminId || 'create';
    setSaving(key + ':' + action);
    setNotice('');
    setTemporaryPassword(null);
    try {
      const response = await fetch('/api/admin/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: action,
          admin_id: adminId,
          reason: reason.trim(),
          ...(payload || {})
        })
      });
      const data = await readJson(response);
      if (data.temporary_password) {
        setTemporaryPassword({
          username: data.result && data.result.admin ? data.result.admin.username : 'Admin',
          password: data.temporary_password
        });
      }
      setNotice('Perubahan akun berhasil disimpan.');
      if (action === 'CREATE') setForm(EMPTY_FORM);
      await load();
    } catch (error) {
      setNotice(error.message || 'Perubahan akun gagal disimpan.');
    } finally {
      setSaving('');
    }
  };

  const updateDraft = (id, field, value) => {
    setDrafts((old) => ({ ...old, [id]: { ...old[id], [field]: value } }));
    if (field === 'role') {
      setPermissions((old) => ({ ...old, [id]: roleLookup.get(value)?.defaults || [] }));
    }
  };

  const togglePermission = (id, permission, checked) => {
    setPermissions((old) => {
      const next = new Set(old[id] || []);
      if (checked) next.add(permission);
      else next.delete(permission);
      return { ...old, [id]: Array.from(next) };
    });
  };

  const copyPassword = async () => {
    if (!temporaryPassword?.password) return;
    try {
      await navigator.clipboard.writeText(temporaryPassword.password);
      setNotice('Password sementara berhasil disalin. Bagikan lewat kanal aman.');
    } catch {
      setNotice('Salin password sementara secara manual.');
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <section className="rounded-2xl border-t-4 border-[#06315b] bg-white p-4 shadow-sm sm:p-6">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-base font-extrabold text-[#06315b]">Manajemen akun dan wewenang Admin</h2>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-600">
              Buat akun, ubah profil dan role, atur izin setiap akun, reset password, cabut seluruh sesi, serta nonaktifkan atau aktifkan kembali akun.
              Penonaktifan mempertahankan riwayat dan catatan audit.
            </p>
          </div>
          <button type="button" onClick={() => void load()} disabled={loading}
            className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-[#06315b] disabled:opacity-50">
            Refresh direktori
          </button>
        </div>

        <form className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 md:grid-cols-2 xl:grid-cols-3"
          onSubmit={(event) => {
            event.preventDefault();
            void send('CREATE', null, form, form.reason);
          }}>
          <div className="md:col-span-2 xl:col-span-3">
            <h3 className="text-sm font-extrabold text-[#06315b]">Tambah akun Admin</h3>
            <p className="mt-1 text-[11px] text-slate-500">Password acak dibuat oleh server, hanya ditampilkan sekali, dan wajib diganti pada login pertama.</p>
          </div>
          <label className="text-xs font-semibold text-slate-700">Nama Admin
            <input required minLength={2} maxLength={120} value={form.nama_admin}
              onChange={(e) => setForm({ ...form, nama_admin: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-semibold text-slate-700">Username
            <input required minLength={3} maxLength={64} pattern="[a-zA-Z0-9._-]+" value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value.toLowerCase() })}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-semibold text-slate-700">Role
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
              {roles.map((item) => <option key={item.role} value={item.role}>{item.role}</option>)}
            </select>
            <span className="mt-1 block text-[10px] text-slate-500">{ROLE_HELP[form.role]}</span>
          </label>
          <label className="text-xs font-semibold text-slate-700">Email (opsional)
            <input type="email" maxLength={254} value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-semibold text-slate-700">WhatsApp (opsional)
            <input maxLength={32} value={form.no_wa}
              onChange={(e) => setForm({ ...form, no_wa: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
          </label>
          <label className="text-xs font-semibold text-slate-700">Alasan pembuatan
            <input required minLength={3} maxLength={1000} value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              placeholder="Contoh: penambahan petugas verifikasi" />
          </label>
          <div className="md:col-span-2 xl:col-span-3">
            <button type="submit" disabled={saving === 'create:CREATE'}
              className="rounded-lg bg-[#06315b] px-4 py-2.5 text-xs font-extrabold text-white disabled:opacity-50">
              {saving === 'create:CREATE' ? 'Membuat akun?' : 'Buat akun Admin'}
            </button>
          </div>
        </form>

        {temporaryPassword && (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
            <p className="text-sm font-extrabold text-[#06315b]">Password sementara ? tampil satu kali</p>
            <p className="mt-1 text-xs text-slate-700">Username: <span className="font-mono font-bold">{temporaryPassword.username}</span></p>
            <p className="mt-1 break-all font-mono text-sm font-bold text-slate-900">{temporaryPassword.password}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => void copyPassword()}
                className="rounded-lg bg-[#06315b] px-3 py-2 text-xs font-bold text-white">Salin password</button>
              <button type="button" onClick={() => setTemporaryPassword(null)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700">Tutup</button>
            </div>
            <p className="mt-2 text-[11px] text-slate-600">Jangan bagikan melalui grup atau kanal publik.</p>
          </div>
        )}

        {notice && <p role="status" className="mt-4 rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700">{notice}</p>}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-[#06315b]">Direktori Admin ({admins.length})</h3>
          <span className="text-[10px] text-slate-500">Super Admin selalu memiliki akses penuh dan tidak dapat dinonaktifkan jika menjadi Super Admin terakhir.</span>
        </div>
        {loading ? (
          <p className="py-8 text-center text-sm text-slate-500">Memuat direktori?</p>
        ) : admins.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-500">Belum ada akun Admin.</p>
        ) : (
          <div className="space-y-4">
            {admins.map((admin) => {
              const draft = drafts[admin.id] || {};
              const roleOptions = roleLookup.get(draft.role || admin.role) || { defaults: [], available: [] };
              const selectedPermissions = permissions[admin.id] || [];
              const reason = reasons[admin.id] || '';
              const busy = saving.startsWith(admin.id + ':');
              const isSelf = admin.id === currentAdmin?.id;
              const isSuperAdmin = admin.role === 'Super Admin' || draft.role === 'Super Admin';
              return (
                <article key={admin.id} className="rounded-xl border border-slate-200 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-extrabold text-[#06315b]">{admin.nama_admin}</h4>
                        <span className={'rounded-full px-2.5 py-1 text-[10px] font-bold ' + (admin.is_active ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800')}>
                          {admin.is_active ? 'Aktif' : 'Nonaktif'}
                        </span>
                        {isSelf && <span className="rounded-full bg-blue-100 px-2.5 py-1 text-[10px] font-bold text-blue-800">Akun Anda</span>}
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500">
                        @{admin.username} ? {admin.email || 'Email kosong'} ? {admin.no_wa || 'WhatsApp kosong'}
                      </p>
                      <p className="mt-1 text-[11px] font-semibold text-slate-600">{ROLE_HELP[admin.role]} ? {admin.role}</p>
                      {admin.disabled_at && <p className="mt-1 text-[10px] text-rose-600">Dinonaktifkan: {new Date(admin.disabled_at).toLocaleString('id-ID')}</p>}
                    </div>
                    <p className="text-[10px] text-slate-400">Dibuat: {new Date(admin.created_at).toLocaleDateString('id-ID')}</p>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 lg:grid-cols-2">
                    <div className="space-y-2">
                      <h5 className="text-xs font-extrabold text-slate-700">Profil dan role</h5>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <input aria-label="Nama Admin" value={draft.nama_admin || ''} onChange={(e) => updateDraft(admin.id, 'nama_admin', e.target.value)}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-xs" placeholder="Nama Admin" />
                        <input aria-label="Username" value={draft.username || ''} onChange={(e) => updateDraft(admin.id, 'username', e.target.value.toLowerCase())}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-xs" placeholder="Username" />
                        <input aria-label="Email" value={draft.email || ''} onChange={(e) => updateDraft(admin.id, 'email', e.target.value)}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-xs" placeholder="Email (opsional)" />
                        <input aria-label="WhatsApp" value={draft.no_wa || ''} onChange={(e) => updateDraft(admin.id, 'no_wa', e.target.value)}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-xs" placeholder="WhatsApp (opsional)" />
                        <select aria-label="Role Admin" value={draft.role || admin.role} onChange={(e) => updateDraft(admin.id, 'role', e.target.value)}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-xs sm:col-span-2">
                          {roles.map((item) => <option key={item.role} value={item.role}>{item.role}</option>)}
                        </select>
                      </div>
                      <button type="button" disabled={busy || reason.trim().length < 3}
                        onClick={() => void send('UPDATE', admin.id, draft, reason)}
                        className="rounded-lg border border-[#06315b] px-3 py-2 text-xs font-bold text-[#06315b] disabled:opacity-40">
                        Simpan profil / role
                      </button>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <h5 className="text-xs font-extrabold text-slate-700">Wewenang per akun</h5>
                        <span className="text-[10px] text-slate-500">{selectedPermissions.length} izin aktif</span>
                      </div>
                      {isSuperAdmin ? (
                        <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">Super Admin memiliki izin penuh. Override per akun tidak tersedia.</p>
                      ) : (
                        <div className="max-h-60 space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-3">
                          {roleOptions.available.map((permission) => (
                            <label key={permission} className="flex cursor-pointer items-start gap-2 text-[11px] text-slate-700">
                              <input type="checkbox" checked={selectedPermissions.includes(permission)}
                                onChange={(e) => togglePermission(admin.id, permission, e.target.checked)}
                                className="mt-0.5 accent-[#06315b]" />
                              <span>{LABELS[permission] || permission}<span className="block font-mono text-[9px] text-slate-400">{permission}</span></span>
                            </label>
                          ))}
                        </div>
                      )}
                      {!isSuperAdmin && (
                        <button type="button" disabled={busy || reason.trim().length < 3}
                          onClick={() => void send('SET_PERMISSIONS', admin.id, { permissions: selectedPermissions }, reason)}
                          className="rounded-lg bg-[#06315b] px-3 py-2 text-xs font-bold text-white disabled:opacity-40">
                          Simpan wewenang
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 space-y-2 border-t border-slate-100 pt-3">
                    <label className="block text-[11px] font-semibold text-slate-600">Alasan tindakan / catatan audit
                      <input value={reason} onChange={(e) => setReasons((old) => ({ ...old, [admin.id]: e.target.value }))}
                        maxLength={1000} placeholder="Wajib minimal 3 karakter"
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={busy || reason.trim().length < 3}
                        onClick={() => void send('RESET_PASSWORD', admin.id, {}, reason)}
                        className="rounded-lg border border-amber-400 px-3 py-2 text-[11px] font-bold text-amber-800 disabled:opacity-40">Reset password</button>
                      <button type="button" disabled={busy || reason.trim().length < 3}
                        onClick={() => void send('REVOKE_SESSIONS', admin.id, {}, reason)}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-[11px] font-bold text-slate-700 disabled:opacity-40">Cabut semua sesi</button>
                      {admin.is_active ? (
                        <button type="button" disabled={busy || isSelf || reason.trim().length < 3}
                          onClick={() => {
                            if (window.confirm('Nonaktifkan akun ini? Semua sesi akan dicabut dan riwayat tetap disimpan.')) {
                              void send('DISABLE', admin.id, {}, reason);
                            }
                          }}
                          className="rounded-lg border border-rose-300 px-3 py-2 text-[11px] font-bold text-rose-700 disabled:opacity-40">Nonaktifkan akun</button>
                      ) : (
                        <button type="button" disabled={busy || reason.trim().length < 3}
                          onClick={() => {
                            if (window.confirm('Aktifkan akun ini? Password sementara baru akan dibuat dan wajib diganti saat login.')) {
                              void send('ENABLE', admin.id, {}, reason);
                            }
                          }}
                          className="rounded-lg border border-emerald-300 px-3 py-2 text-[11px] font-bold text-emerald-700 disabled:opacity-40">Aktifkan kembali</button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

\n