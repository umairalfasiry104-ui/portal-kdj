import { NextResponse } from 'next/server';
import {
  ADMIN_COOKIE_NAME,
  clearSessionCookie,
  getSupabaseAdmin,
  requireAdminSession
} from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req) {
  try {
    const authCheck = await requireAdminSession(req, ['Super Admin']);
    if (!authCheck.authorized) return authCheck.response;

    const body = await req.json().catch(() => null);
    const targetAdminId = body?.target_admin_id;
    if (typeof targetAdminId !== 'string' || !UUID_PATTERN.test(targetAdminId)) {
      return NextResponse.json(
        { success: false, message: 'ID Admin tujuan tidak valid.' },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.rpc('kdj_admin_revoke_sessions', {
      p_actor_admin_id: authCheck.admin.id,
      p_target_admin_id: targetAdminId
    });

    if (error) {
      if (error.code === '42501') {
        return NextResponse.json({ success: false, message: 'Hanya Super Admin yang dapat mencabut sesi.' }, { status: 403 });
      }
      if (error.code === 'P0002') {
        return NextResponse.json({ success: false, message: 'Akun Admin tidak ditemukan.' }, { status: 404 });
      }
      throw error;
    }

    const response = NextResponse.json({
      success: true,
      message: 'Seluruh sesi aktif Admin berhasil dicabut.',
      session_version: data?.session_version ?? null
    });

    if (targetAdminId === authCheck.admin.id) {
      clearSessionCookie(response, ADMIN_COOKIE_NAME);
    }
    return response;
  } catch (error) {
    console.error('[-] Error /api/admin/auth/revoke-sessions:', error?.code || 'DB_ERROR');
    return NextResponse.json(
      { success: false, message: 'Gagal mencabut sesi Admin.' },
      { status: 500 }
    );
  }
}
