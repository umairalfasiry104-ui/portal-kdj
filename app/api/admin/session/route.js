import { NextResponse } from 'next/server';
import { requireAdminSession } from '@/lib/security';

export async function GET(req) {
  const auth = await requireAdminSession(req);
  if (!auth.authorized) return auth.response;

  const admin = auth.admin;
  return NextResponse.json({
    success: true,
    admin: {
      id: admin.id,
      username: admin.username || null,
      email: admin.email || null,
      no_wa: admin.no_wa || null,
      nama_admin: admin.nama_admin,
      role: admin.role,
      is_active: admin.is_active === true,
      permissions: Array.isArray(admin.permissions) ? admin.permissions : []
    }
  }, { headers: { 'Cache-Control': 'no-store' } });
}

\n