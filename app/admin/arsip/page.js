import { Suspense } from 'react';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { requireAdminSession } from '@/lib/security';
import { canAccessArchive } from '../lib/admin-access';
import AdminArchivePanel from './AdminArchivePanel';

async function AdminArchiveContent() {
  await connection();
  let auth;
  try {
    const cookieStore = await cookies();
    auth = await requireAdminSession({ cookies: cookieStore });
  } catch {
    redirect('/admin');
  }

  if (!auth?.authorized) redirect('/admin');
  if (!canAccessArchive(auth.admin?.role)) {
    redirect('/admin?access=archive-denied');
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-6 text-slate-900 sm:px-6 lg:px-10">
      <div className="mx-auto max-w-7xl">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-amber-700">KDJ Admin</p>
            <h1 className="mt-1 text-2xl font-extrabold text-[#06315b] sm:text-3xl">Arsip Pendaftar</h1>
            <p className="mt-1 text-sm text-slate-600">Pengelolaan soft-archive dan histori audit.</p>
          </div>
          <Link
            href="/admin"
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-[#06315b] shadow-sm transition hover:bg-slate-100"
          >
            Kembali ke Dashboard Admin
          </Link>
        </div>
        <AdminArchivePanel />
      </div>
    </main>
  );
}

export default function AdminArchivePage() {
  return (
    <Suspense
      fallback={(
        <main className="min-h-screen bg-slate-50 px-4 py-6 text-slate-900 sm:px-6 lg:px-10">
          <div className="mx-auto max-w-7xl text-sm text-slate-600">
            Memeriksa akses Super Admin…
          </div>
        </main>
      )}
    >
      <AdminArchiveContent />
    </Suspense>
  );
}
