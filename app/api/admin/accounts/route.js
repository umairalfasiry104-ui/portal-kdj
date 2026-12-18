import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  ADMIN_ROLES,
  getAdminRolePermissionOptions,
  getSupabaseAdmin,
  hashAdminPassword,
  isCanonicalAdminRole,
  requireAdminPermission,
  resolveAdminPermissions
} from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIONS = new Set([
  'CREATE',
  'UPDATE',
  'DISABLE',
  'ENABLE',
  'RESET_PASSWORD',
  'REVOKE_SESSIONS',
  'SET_PERMISSIONS'
]);

function temporaryPassword() {
  return randomBytes(24).toString('base64url');
}

function directoryItem(admin, permissions) {
  return {
    id: admin.id,
    username: admin.username,
    email: admin.email || null,
    no_wa: admin.no_wa || null,
    nama_admin: admin.nama_admin,
    role: admin.role,
    is_active: admin.is_active === true,
    created_at: admin.created_at,
    updated_at: admin.updated_at,
    disabled_at: admin.disabled_at || null,
    must_change_password: admin.must_change_password === true,
    session_version: admin.session_version,
    permissions
  };
}

function fail(message, status = 400, code = 'INVALID_ADMIN_MANAGEMENT_REQUEST') {
  return NextResponse.json({ success: false, code, message }, { status });
}

export async function GET(req) {
  const auth = await requireAdminPermission(req, 'admin.accounts.manage');
  if (!auth.authorized) return auth.response;

  try {
    const supabase = getSupabaseAdmin();
    const [adminsResult, overridesResult] = await Promise.all([
      supabase
        .from('admins')
        .select('id, username, email, no_wa, nama_admin, role, is_active, created_at, updated_at, disabled_at, must_change_password, session_version')
        .order('created_at', { ascending: true }),
      supabase
        .from('admin_permission_overrides')
        .select('admin_id, permission, is_allowed')
    ]);

    if (adminsResult.error) throw adminsResult.error;
    if (overridesResult.error) throw overridesResult.error;

    const overridesByAdmin = new Map();
    for (const row of overridesResult.data || []) {
      const current = overridesByAdmin.get(row.admin_id) || [];
      current.push({ permission: row.permission, is_allowed: row.is_allowed });
      overridesByAdmin.set(row.admin_id, current);
    }

    const admins = (adminsResult.data || []).map((admin) => {
      const permissions = resolveAdminPermissions(
        admin.role,
        overridesByAdmin.get(admin.id) || []
      );
      return directoryItem(admin, permissions);
    });

    return NextResponse.json({
      success: true,
      admins,
      roles: ADMIN_ROLES.map((role) => ({
        role,
        ...getAdminRolePermissionOptions(role)
      }))
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[-] /api/admin/accounts GET:', error?.message || error);
    return fail('Gagal memuat direktori dan konfigurasi wewenang Admin.', 503, 'ADMIN_DIRECTORY_UNAVAILABLE');
  }
}

export async function POST(req) {
  const auth = await requireAdminPermission(req, 'admin.accounts.manage');
  if (!auth.authorized) return auth.response;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return fail('Payload pengelolaan Admin tidak valid.');
  }

  const action = String(body.action || '').trim().toUpperCase();
  const targetId = body.admin_id == null ? null : String(body.admin_id);
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

  if (!ACTIONS.has(action)) return fail('Aksi pengelolaan Admin tidak dikenal.');
  if (reason.length < 3 || reason.length > 1000) {
    return fail('Alasan perubahan wajib 3?1000 karakter.');
  }
  if (action !== 'CREATE' && (!targetId || !UUID_PATTERN.test(targetId))) {
    return fail('ID akun Admin tidak valid.');
  }

  const supabase = getSupabaseAdmin();
  let data = { reason };
  let issuedTemporaryPassword = null;

  try {
    if (action === 'CREATE') {
      const role = String(body.role || '').trim();
      if (!isCanonicalAdminRole(role)) return fail('Role Admin tidak valid.');
      issuedTemporaryPassword = temporaryPassword();
      data = {
        ...data,
        username: String(body.username || '').trim().toLowerCase(),
        email: String(body.email || '').trim().toLowerCase(),
        no_wa: String(body.no_wa || '').trim(),
        nama_admin: String(body.nama_admin || '').trim(),
        role,
        password_hash: await hashAdminPassword(issuedTemporaryPassword)
      };
    } else if (action === 'UPDATE') {
      const role = String(body.role || '').trim();
      if (!isCanonicalAdminRole(role)) return fail('Role Admin tidak valid.');
      data = {
        ...data,
        username: String(body.username || '').trim().toLowerCase(),
        email: String(body.email ?? '').trim().toLowerCase(),
        no_wa: String(body.no_wa ?? '').trim(),
        nama_admin: String(body.nama_admin || '').trim(),
        role
      };
    } else if (action === 'SET_PERMISSIONS') {
      const { data: target, error: targetError } = await supabase
        .from('admins')
        .select('id, role')
        .eq('id', targetId)
        .maybeSingle();
      if (targetError) throw targetError;
      if (!target) return fail('Akun Admin tidak ditemukan.', 404, 'ADMIN_TARGET_NOT_FOUND');
      if (target.role === 'Super Admin') {
        return fail('Wewenang Super Admin bersifat tetap dan tidak dapat diubah.', 403, 'SUPER_ADMIN_PERMISSIONS_IMMUTABLE');
      }

      const requested = body.permissions;
      const options = getAdminRolePermissionOptions(target.role);
      if (!Array.isArray(requested) || requested.some((item) =>
        typeof item !== 'string' || !options.available.includes(item)
      )) {
        return fail('Daftar izin memuat permission yang tidak tersedia untuk role ini.', 422, 'ADMIN_PERMISSION_OUTSIDE_ROLE_SCOPE');
      }
      data = { ...data, permissions: [...new Set(requested)] };
    } else if (action === 'RESET_PASSWORD' || action === 'ENABLE') {
      issuedTemporaryPassword = temporaryPassword();
      data = {
        ...data,
        password_hash: await hashAdminPassword(issuedTemporaryPassword)
      };
    }

    const { data: result, error } = await supabase.rpc('kdj_admin_lifecycle_manage', {
      p_actor_admin_id: auth.admin.id,
      p_actor_session_version: auth.admin.session_version,
      p_action: action,
      p_target_admin_id: targetId,
      p_data: data
    });

    if (error) {
      const text = String(error.message || '');
      if (error.code === '42501') return fail('Aksi ditolak oleh aturan otorisasi database.', 403, 'ADMIN_LIFECYCLE_FORBIDDEN');
      if (error.code === 'P0002') return fail('Akun Admin tidak ditemukan.', 404, 'ADMIN_TARGET_NOT_FOUND');
      if (error.code === '23505') return fail('Username atau email sudah digunakan akun lain.', 409, 'ADMIN_IDENTITY_ALREADY_EXISTS');
      if (error.code === '23514' || text.includes('LAST_ACTIVE_SUPER_ADMIN_PROTECTED')) {
        return fail('Aksi ditolak: minimal satu Super Admin aktif harus tetap tersedia.', 409, 'LAST_ACTIVE_SUPER_ADMIN_PROTECTED');
      }
      if (text.includes('ADMIN_PERMISSION_OUTSIDE_ROLE_SCOPE')) {
        return fail('Permission yang diminta melampaui batas role.', 403, 'ADMIN_PERMISSION_OUTSIDE_ROLE_SCOPE');
      }
      if (error.code === '22023') return fail('Data perubahan akun tidak valid.', 422, 'INVALID_ADMIN_LIFECYCLE_DATA');
      throw error;
    }

    return NextResponse.json({
      success: true,
      result,
      ...(issuedTemporaryPassword ? { temporary_password: issuedTemporaryPassword } : {})
    }, { status: action === 'CREATE' ? 201 : 200, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[-] /api/admin/accounts POST:', error?.message || error);
    return fail('Perubahan akun Admin gagal diproses. Tidak ada kredensial yang dicatat ke log.', 503, 'ADMIN_LIFECYCLE_UNAVAILABLE');
  }
}

\n