import { NextResponse } from 'next/server';
import {
  getAdminLoginThrottleKeys,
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
    const { data: target, error: targetError } = await supabase
      .from('admins')
      .select('id, username, email')
      .eq('id', targetAdminId)
      .maybeSingle();

    if (targetError) throw targetError;
    if (!target) {
      return NextResponse.json(
        { success: false, message: 'Akun Admin tidak ditemukan.' },
        { status: 404 }
      );
    }

    const keys = getAdminLoginThrottleKeys(target, null);
    const { data, error } = await supabase.rpc('kdj_admin_login_unlock', {
      p_actor_admin_id: authCheck.admin.id,
      p_target_admin_id: target.id,
      p_admin_key_hash: keys.adminKeyHash,
      p_legacy_key_hashes: keys.legacyKeyHashes
    });

    if (error) {
      if (error.code === '42501') {
        return NextResponse.json({ success: false, message: 'Hanya Super Admin yang dapat membuka lockout.' }, { status: 403 });
      }
      if (error.code === 'P0002') {
        return NextResponse.json({ success: false, message: 'Akun Admin tidak ditemukan.' }, { status: 404 });
      }
      throw error;
    }

    return NextResponse.json({
      success: data?.success === true,
      message: 'Lockout Admin berhasil direset.',
      target_admin_id: target.id
    });
  } catch (error) {
    console.error('[-] Error /api/admin/auth/unlock:', error?.code || 'DB_ERROR');
    return NextResponse.json(
      { success: false, message: 'Gagal membuka lockout Admin.' },
      { status: 500 }
    );
  }
}
