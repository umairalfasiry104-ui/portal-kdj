import crypto from 'crypto';
import { isIP } from 'node:net';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
export {
  hashAdminPassword,
  verifyAdminPassword,
  isValidAdminPassword,
  isLegacyAdminPasswordHash
} from './admin-password.mjs';

export const USER_COOKIE_NAME = 'kdj_user_session';
export const ADMIN_COOKIE_NAME = 'kdj_admin_session';
export const STORAGE_BUCKET = 'berkas_kdj';

// Shared PostgreSQL request quotas. Keep OTP per-phone rules in their atomic RPC.
const AUTH_RATE_WINDOW_MS = 10 * 60 * 1000;
export const SHARED_AUTH_RATE_LIMITS = Object.freeze({
    customerOtpRequestIp: Object.freeze({
        scope: 'customer-otp-request-ip',
        maxRequests: 20,
        windowMs: AUTH_RATE_WINDOW_MS
    }),
    customerOtpVerifyIp: Object.freeze({
        scope: 'customer-otp-verify-ip',
        maxRequests: 20,
        windowMs: AUTH_RATE_WINDOW_MS
    }),
    adminLoginIp: Object.freeze({
        scope: 'admin-login-ip',
        maxRequests: 20,
        windowMs: AUTH_RATE_WINDOW_MS
    }),
    adminPasswordChangeIp: Object.freeze({
        scope: 'admin-password-change-ip',
        maxRequests: 10,
        windowMs: AUTH_RATE_WINDOW_MS
    })
});

export const ADMIN_ROLES = Object.freeze([
  'Super Admin',
  'Admin Verifikator',
  'Admin Konsultan',
  'Admin Keuangan',
  'Admin Viewer'
]);

export const ADMIN_PERMISSIONS = Object.freeze([
  'admin.accounts.manage',
  'admin.directory.read',
  'pendaftar.verification.read',
  'pendaftar.verification.write',
  'pendaftar.finance.read',
  'pendaftar.finance.write',
  'pendaftar.finance.h45_exception.approve',
  'pendaftar.registration_payment.review',
  'pendaftar.registration_payment.reopen',
  'pendaftar.notification.read',
  'pendaftar.notification.retry',
  'pendaftar.status.generic.write',
  'pendaftar.catatan_admin.write',
  'pendaftar.catatan_pembayaran.write',
  'dokumen.academic.read',
  'dokumen.academic.review',
  'dokumen.payment_proof.read',
  'departure.payment.read',
  'departure.payment.review',
  'departure.documents.read',
  'departure.documents.manage',
  'dokumen.financial.read',
  'dokumen.financial.resend',
  'booking.read',
  'booking.manage',
  'booking.create',
  'booking.outbox.retry_failed',
  'booking.outbox.triage_unknown',
  'booking.outbox.resolve_unknown',
  'consultation.manage',
  'monthly_knowledge.manage',
  'lead.qualification.read',
  'lead.qualification.manage',
  'reports.daily.read',
  'handover.read',
  'handover.manage',
  'archive.manage'
].map((p) => p.replace(/\s+/g, '')));

const ROLE_PERMISSION_MAP = Object.freeze({
  // Super Admin retains all cross-domain permissions and emergency authority.
  'Super Admin': Object.freeze([...ADMIN_PERMISSIONS]),

  // Verifikator handles academic verification, notifications and departure documents only.
  'Admin Verifikator': Object.freeze([
    'pendaftar.verification.read',
    'pendaftar.verification.write',
    'pendaftar.catatan_admin.write',
    'pendaftar.notification.read',
    'pendaftar.notification.retry',
    'dokumen.academic.read',
    'dokumen.academic.review',
    'departure.documents.read',
    'departure.documents.manage'
  ]),

  // Finance has explicit payment/review and financial-document permissions.
  // H-45 approval is the hotfix ceiling key; generic finance.write is not granted.
  'Admin Keuangan': Object.freeze([
    'pendaftar.finance.read',
    'pendaftar.biodata.read',
    'pendaftar.finance.h45_exception.approve',
    'pendaftar.registration_payment.review',
    'pendaftar.registration_payment.reopen',
    'dokumen.payment_proof.read',
    'departure.payment.read',
    'departure.payment.review',
    'dokumen.financial.read',
    'dokumen.financial.resend'
  ]),

  // Konsultan owns booking and handover, but cannot resolve UNKNOWN outbox events.
  'Admin Konsultan': Object.freeze([
    'booking.read',
    'booking.manage',
    'booking.create',
    'booking.outbox.retry_failed',
    'booking.outbox.triage_unknown',
    'consultation.manage',
    'lead.qualification.read',
    'lead.qualification.manage',
    'reports.daily.read',
    'handover.read',
    'handover.manage'
  ]),

  // Viewer is read-only.
  'Admin Viewer': Object.freeze([
    'pendaftar.verification.read',
    'dokumen.academic.read',
    'booking.read',
    'lead.qualification.read',
    'reports.daily.read'
  ])
});

// A Super Admin remains immutable. Other roles can be narrowed per account;
// the Consultant role has one explicit, audited optional academic read grant.
const ROLE_PERMISSION_CEILING_MAP = Object.freeze({
  'Super Admin': Object.freeze([...ADMIN_PERMISSIONS]),
  'Admin Verifikator': ROLE_PERMISSION_MAP['Admin Verifikator'],
  'Admin Keuangan': ROLE_PERMISSION_MAP['Admin Keuangan'],
  'Admin Konsultan': Object.freeze([...ROLE_PERMISSION_MAP['Admin Konsultan'], 'dokumen.academic.read']),
  'Admin Viewer': ROLE_PERMISSION_MAP['Admin Viewer']
});

export function isCanonicalAdminRole(role) {
  return (
    typeof role === 'string' &&
    ADMIN_ROLES.includes(role)
  );
}

export function isKnownAdminPermission(permission) {
  return (
    typeof permission === 'string' &&
    ADMIN_PERMISSIONS.includes(permission)
  );
}

export function getAdminRolePermissionOptions(role) {
  if (!isCanonicalAdminRole(role)) return { defaults: [], available: [] };
  return {
    defaults: [...ROLE_PERMISSION_MAP[role]],
    available: [...ROLE_PERMISSION_CEILING_MAP[role]]
  };
}

export function resolveAdminPermissions(role, overrides = []) {
  if (!isCanonicalAdminRole(role)) return [];
  if (role === 'Super Admin') return [...ADMIN_PERMISSIONS];

  const ceiling = ROLE_PERMISSION_CEILING_MAP[role] || [];
  const effective = new Set(ROLE_PERMISSION_MAP[role] || []);
  for (const item of overrides) {
    if (
      !item ||
      typeof item.permission !== 'string' ||
      !ceiling.includes(item.permission) ||
      typeof item.is_allowed !== 'boolean'
    ) {
      throw new Error('ADMIN_PERMISSION_OVERRIDE_INVALID');
    }
    if (item.is_allowed) effective.add(item.permission);
    else effective.delete(item.permission);
  }
  return [...effective].sort();
}

export async function getEffectiveAdminPermissions(supabase, admin) {
  if (!admin || !isCanonicalAdminRole(admin.role)) return [];
  if (admin.role === 'Super Admin') return resolveAdminPermissions(admin.role);
  const { data, error } = await supabase
    .from('admin_permission_overrides')
    .select('permission, is_allowed')
    .eq('admin_id', admin.id);
  if (error) {
    console.error('[-] Gagal memuat permission Admin:', error.message);
    throw new Error('ADMIN_PERMISSION_STORE_UNAVAILABLE');
  }
  return resolveAdminPermissions(admin.role, data || []);
}

export function hasAdminPermission(adminOrRole, permission) {
  const role = typeof adminOrRole === 'string' ? adminOrRole : adminOrRole?.role;
  if (!isCanonicalAdminRole(role) || !isKnownAdminPermission(permission)) {
    return false;
  }

  if (role === 'Super Admin') return true;

  if (adminOrRole && typeof adminOrRole === 'object') {
    return Array.isArray(adminOrRole.permissions) &&
      adminOrRole.permissions.includes(permission);
  }

  const allowedList = ROLE_PERMISSION_MAP[role];
  return Array.isArray(allowedList) && allowedList.includes(permission);
}

const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ALLOWED_KAMPUS = Object.freeze([
    'University of Jordan',
    'Yarmouk University',
    'WISE University',
    'WISE Online',
    'Markaz Lughah (WISE University)'
]);

export const STANDARD_CAMPUS_MAJORS = Object.freeze([
    'Fiqh wa Ushul',
    'Ushuluddin',
    'Ekonomi Syariah',
    'Dirosat Islamiyah',
    'Sastra Arab',
    'Umum'
]);

export const WISE_ONLINE_MAJORS = Object.freeze([
    "Fiqh Syafi'i",
    'Fiqh Hanafi',
    'Fiqh Maliki'
]);

// Keep old values readable and writable only when an existing record retains
// its exact historical campus/major pair. They are not new selectable options.
export const LEGACY_KAMPUS = Object.freeze(['Mutah University', 'WISE']);
export const LEGACY_JURUSAN = Object.freeze([
    'Syariah',
    'Aqidah',
    'Fiqh wa Ushuluhu',
    'Bahasa & Sastra Arab',
    'Syariah / Ushuluddin'
]);

export const ALLOWED_JURUSAN = Object.freeze([
    ...STANDARD_CAMPUS_MAJORS,
    ...WISE_ONLINE_MAJORS,
    ...LEGACY_JURUSAN
]);

export const ALLOWED_GENDER = ['Laki-laki', 'Perempuan'];

const USER_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

// Authentication throttling is persisted in PostgreSQL RPCs. No process-local fallback is allowed.

export function normalizeJurusan(rawJurusan) {
    if (rawJurusan === null || rawJurusan === undefined || typeof rawJurusan !== 'string') {
        return null;
    }

    const trimmed = rawJurusan.trim();
    if (!trimmed) return null;
    if (trimmed === 'Syariah / Ushuluddin') return 'Syariah';
    return ALLOWED_JURUSAN.includes(trimmed) ? trimmed : null;
}

export function isRegistrationChoiceAllowed(campus, major, existingCampus = null, existingMajor = null) {
    const cleanCampus = typeof campus === 'string' ? campus.trim() : '';
    const cleanMajor = typeof major === 'string' ? major.trim() : '';

    if (ALLOWED_KAMPUS.includes(cleanCampus)) {
        if (cleanCampus === 'Markaz Lughah (WISE University)') return cleanMajor === '';
        if (cleanCampus === 'WISE Online') return WISE_ONLINE_MAJORS.includes(cleanMajor);
        return STANDARD_CAMPUS_MAJORS.includes(cleanMajor);
    }

    const isUnchangedLegacyPair = cleanCampus === existingCampus
        && (major ?? null) === (existingMajor ?? null)
        && (LEGACY_KAMPUS.includes(cleanCampus) || LEGACY_JURUSAN.includes(cleanMajor));
    return isUnchangedLegacyPair;
}

export function normalizeInternationalPhone(rawPhone) {
    if (typeof rawPhone !== 'string') return null;
    let value = rawPhone.trim().replace(/[()\s.-]/g, '');
    if (!value) return null;

    if (value.startsWith('00')) {
        value = '+' + value.slice(2);
    } else if (/^08[0-9]{8,12}$/.test(value)) {
        value = '+62' + value.slice(1);
    } else if (/^8[0-9]{8,12}$/.test(value)) {
        value = '+62' + value;
    } else if (!value.startsWith('+') && /^[1-9][0-9]{7,14}$/.test(value)) {
        value = '+' + value;
    }

    return /^\+[1-9][0-9]{7,14}$/.test(value) ? value : null;
}

export function getSupabaseAdmin() {
    const url =
        process.env.NEXT_PUBLIC_SUPABASE_URL ||
        process.env.SUPABASE_URL;

    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!url || !serviceKey) {
        throw new Error('Konfigurasi Supabase server belum lengkap.');
    }

    return createClient(url, serviceKey, {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    });
}

function getSessionSecret() {
    const explicitSecret = process.env.SESSION_SECRET;

    if (explicitSecret && explicitSecret.length >= 32) {
        return explicitSecret;
    }

    const fallbackKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!fallbackKey) {
        throw new Error(
            'SESSION_SECRET atau SUPABASE_SERVICE_ROLE_KEY wajib tersedia di server.'
        );
    }

    return crypto
        .createHmac('sha256', 'kdj-portal-session-key-v1')
        .update(fallbackKey)
        .digest('hex');
}

/**
 * Normalisasi nomor WhatsApp ke format kanonik 08xxxxxxxxxx.
 */
export function normalizePhoneLocal(rawPhone) {
    if (
        typeof rawPhone !== 'string' &&
        typeof rawPhone !== 'number'
    ) {
        return null;
    }

    let digits = String(rawPhone).trim().replace(/\D/g, '');

    if (digits.startsWith('62')) {
        digits = '0' + digits.slice(2);
    } else if (digits.startsWith('8')) {
        digits = '0' + digits;
    }

    if (!/^08\d{8,13}$/.test(digits)) {
        return null;
    }

    return digits;
}

/**
 * Menghasilkan kandidat nomor lokal dan internasional untuk
 * kompatibilitas record lama.
 */
export function getPhoneCandidates(rawPhone) {
    const local = normalizePhoneLocal(rawPhone);

    if (!local) {
        return [];
    }

    const intl = '62' + local.slice(1);

    return Array.from(
        new Set([local, intl, `+${intl}`])
    );
}

function createAuthThrottleKeyHash(scope, identifier) {
    const cleanScope = String(scope || '').trim();
    const cleanIdentifier = String(identifier || '').trim();
    if (!cleanScope || !cleanIdentifier) {
        throw new Error('Identitas kontrol autentikasi tidak valid.');
    }

    return crypto.createHmac('sha256', getSessionSecret())
        .update(cleanScope + String.fromCharCode(0) + cleanIdentifier, 'utf8')
        .digest('hex');
}

/**
 * Read the client IP assigned by the trusted ingress (Vercel in deployment).
 * Only accept a syntactically valid address; never use arbitrary forwarded text as a key.
 */
export function getClientIpAddress(req) {
    const headers = req?.headers;
    const candidates = [
        headers?.get('x-real-ip'),
        headers?.get('x-vercel-forwarded-for')?.split(',')[0],
        headers?.get('x-forwarded-for')?.split(',')[0]
    ];

    for (const rawCandidate of candidates) {
        const candidate = typeof rawCandidate === 'string'
            ? rawCandidate.trim()
            : '';
        if (candidate && isIP(candidate)) {
            return candidate.toLowerCase();
        }
    }

    // Fail closed into one shared bucket if trusted ingress metadata is absent.
    return 'unknown';
}

async function executeAuthThrottleRpc(supabase, functionName, params) {
    const { data, error } = await supabase.rpc(functionName, params);
    if (error) {
        console.error('[-] Auth throttle RPC failed:', functionName, error.code || 'DB_ERROR');
        throw new Error('Penyimpanan kontrol autentikasi tidak tersedia.');
    }
    return data;
}

export async function requestOtpAtomically(supabase, rawPhone, rawOtp, expiresAt) {
    const normalizedPhone = normalizePhoneLocal(rawPhone);
    const cleanOtp = String(rawOtp || '').trim();
    if (!normalizedPhone || !/^\d{6}$/.test(cleanOtp)) {
        return { allowed: false, status: 400, reason: 'INVALID', retry_after_sec: 0 };
    }

    return executeAuthThrottleRpc(supabase, 'kdj_otp_request_atomic', {
        p_phone_local: normalizedPhone,
        p_otp: cleanOtp,
        p_expires_at: expiresAt,
        p_key_hash: createAuthThrottleKeyHash('customer-otp', normalizedPhone)
    });
}

export async function checkSharedRateLimit(supabase, scope, identifier, maxRequests, windowMs) {
    const data = await executeAuthThrottleRpc(supabase, 'kdj_auth_rate_limit_consume', {
        p_key_hash: createAuthThrottleKeyHash(scope, identifier),
        p_max_requests: maxRequests,
        p_window_seconds: Math.max(1, Math.ceil(windowMs / 1000))
    });
    return { allowed: data?.allowed === true, retryAfterSec: Number(data?.retry_after_sec) || 0 };
}

export async function checkSharedAuthLock(supabase, scope, identifier) {
    const data = await executeAuthThrottleRpc(supabase, 'kdj_auth_lock_check', {
        p_key_hash: createAuthThrottleKeyHash(scope, identifier)
    });
    return { locked: data?.locked === true, retryAfterSec: Number(data?.retry_after_sec) || 0 };
}

export async function recordSharedAuthFailure(supabase, scope, identifier, maxFailures, windowMs) {
    const data = await executeAuthThrottleRpc(supabase, 'kdj_auth_lock_record_failure', {
        p_key_hash: createAuthThrottleKeyHash(scope, identifier),
        p_max_failures: maxFailures,
        p_window_seconds: Math.max(1, Math.ceil(windowMs / 1000))
    });
    return {
        failures: Number(data?.failures) || 0,
        locked: data?.locked === true,
        retryAfterSec: Number(data?.retry_after_sec) || 0
    };
}

export async function clearSharedAuthFailures(supabase, scope, identifier) {
    return executeAuthThrottleRpc(supabase, 'kdj_auth_lock_clear', {
        p_key_hash: createAuthThrottleKeyHash(scope, identifier)
    });
}

/**
 * Builds stable Admin-ID lockout identity plus legacy username/email aliases.
 * The aliases are read/reset during transition; only the Admin-ID bucket is
 * written by the progressive lockout RPC.
 */
export function getAdminLoginThrottleKeys(admin, attemptedIdentifier) {
    if (!admin || typeof admin.id !== 'string' || !UUID_PATTERN.test(admin.id)) {
        throw new Error('Identitas akun Admin untuk lockout tidak valid.');
    }

    const legacyIdentifiers = [...new Set(
        [attemptedIdentifier, admin.username, admin.email]
            .filter((value) => typeof value === 'string')
            .map((value) => value.trim().toLowerCase())
            .filter(Boolean)
    )];

    if (legacyIdentifiers.length < 1 || legacyIdentifiers.length > 3) {
        throw new Error('Alias akun Admin untuk lockout tidak valid.');
    }

    return {
        adminKeyHash: createAuthThrottleKeyHash('admin-login-account-id', admin.id),
        legacyKeyHashes: legacyIdentifiers.map((identifier) =>
            createAuthThrottleKeyHash('admin-login-account', identifier)
        )
    };
}

export function getAdminPasswordChangeThrottleKeyHash(adminId) {
    if (typeof adminId !== 'string' || !UUID_PATTERN.test(adminId)) {
        throw new Error('Identitas akun Admin untuk perubahan password tidak valid.');
    }
    return createAuthThrottleKeyHash('admin-password-change-account', adminId);
}

export async function checkAdminLoginLock(supabase, admin, attemptedIdentifier) {
    const keys = getAdminLoginThrottleKeys(admin, attemptedIdentifier);
    const data = await executeAuthThrottleRpc(supabase, 'kdj_admin_login_lock_check', {
        p_admin_key_hash: keys.adminKeyHash,
        p_legacy_key_hashes: keys.legacyKeyHashes
    });
    return {
        locked: data?.locked === true,
        retryAfterSec: Number(data?.retry_after_sec) || 0
    };
}

export async function recordAdminLoginFailure(supabase, admin, attemptedIdentifier) {
    const keys = getAdminLoginThrottleKeys(admin, attemptedIdentifier);
    const data = await executeAuthThrottleRpc(supabase, 'kdj_admin_login_failure_record', {
        p_admin_id: admin.id,
        p_admin_key_hash: keys.adminKeyHash,
        p_legacy_key_hashes: keys.legacyKeyHashes
    });
    return {
        failures: Number(data?.failures) || 0,
        locked: data?.locked === true,
        retryAfterSec: Number(data?.retry_after_sec) || 0
    };
}

export async function recordAdminLoginSuccess(supabase, admin, attemptedIdentifier) {
    const keys = getAdminLoginThrottleKeys(admin, attemptedIdentifier);
    return executeAuthThrottleRpc(supabase, 'kdj_admin_login_success', {
        p_admin_id: admin.id,
        p_admin_key_hash: keys.adminKeyHash,
        p_legacy_key_hashes: keys.legacyKeyHashes
    });
}


function base64UrlEncode(str) {
    return Buffer.from(str, 'utf8').toString('base64url');
}

function base64UrlDecode(str) {
    return Buffer.from(str, 'base64url').toString('base64url')
        ? Buffer.from(str, 'base64url').toString('utf8')
        : '';
}

/**
 * Membuat token sesi bertanda tangan HMAC-SHA256.
 * Waktu iat dan exp menggunakan milidetik.
 */
export function createSessionToken(
    payload,
    ttlMs = USER_SESSION_TTL_MS
) {
    const now = Date.now();

    const fullPayload = {
        ...payload,
        iat: now,
        exp: now + ttlMs
    };

    const encodedPayload = base64UrlEncode(
        JSON.stringify(fullPayload)
    );

    const signature = crypto
        .createHmac('sha256', getSessionSecret())
        .update(encodedPayload)
        .digest('base64url');

    return `${encodedPayload}.${signature}`;
}

/**
 * Memverifikasi struktur, signature, dan masa berlaku token sesi.
 */
export function verifySessionToken(token) {
    if (
        !token ||
        typeof token !== 'string'
    ) {
        return null;
    }

    const segments = token.split('.');

    // Token harus mempunyai tepat dua segmen.
    if (
        segments.length !== 2 ||
        !segments[0] ||
        !segments[1]
    ) {
        return null;
    }

    const [encodedPayload, signature] = segments;

    let expectedSig;

    try {
        expectedSig = crypto
            .createHmac('sha256', getSessionSecret())
            .update(encodedPayload)
            .digest('base64url');
    } catch (error) {
        console.error(
            '[-] Gagal memperoleh secret sesi:',
            error.message
        );

        return null;
    }

    const sigBuf = Buffer.from(signature);
    const expectedBuf = Buffer.from(expectedSig);

    if (
        sigBuf.length !== expectedBuf.length ||
        !crypto.timingSafeEqual(sigBuf, expectedBuf)
    ) {
        return null;
    }

    try {
        const payload = JSON.parse(
            base64UrlDecode(encodedPayload)
        );

        if (
            !payload ||
            typeof payload !== 'object' ||
            !Number.isFinite(payload.exp) ||
            Date.now() > payload.exp
        ) {
            return null;
        }

        return payload;
    } catch {
        return null;
    }
}

export function setSessionCookie(
    response,
    cookieName,
    payload,
    ttlMs
) {
    const token = createSessionToken(payload, ttlMs);

    response.cookies.set(cookieName, token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: Math.floor(ttlMs / 1000)
    });

    return response;
}

export function clearSessionCookie(
    response,
    cookieName
) {
    response.cookies.set(cookieName, '', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 0
    });

    return response;
}

export function setUserSessionCookie(response, user) {
    return setSessionCookie(
        response,
        USER_COOKIE_NAME,
        {
            type: 'user',
            sub: user.id,
            no_wa:
                normalizePhoneLocal(user.no_wa) ||
                user.no_wa
        },
        USER_SESSION_TTL_MS
    );
}

export function setAdminSessionCookie(response, admin) {
  const sessionVersion = Number(admin?.session_version);
  const hasRawPhone =
    admin?.no_wa !== null &&
    admin?.no_wa !== undefined &&
    String(admin.no_wa).trim() !== '';
  const normalizedPhone = hasRawPhone
    ? normalizePhoneLocal(admin.no_wa)
    : null;

  if (
    !admin ||
    typeof admin.id !== 'string' ||
    !UUID_PATTERN.test(admin.id) ||
    !isCanonicalAdminRole(admin.role) ||
    (hasRawPhone && !normalizedPhone) ||
    !Number.isSafeInteger(sessionVersion) ||
    sessionVersion < 1
  ) {
    throw new Error(
      'Data Admin tidak valid untuk penerbitan sesi.'
    );
  }

  return setSessionCookie(
    response,
    ADMIN_COOKIE_NAME,
    {
      type: 'admin',
      sub: admin.id,
      username: typeof admin.username === 'string' ? admin.username : null,
      no_wa: normalizedPhone,
      role: admin.role,
      nama_admin: admin.nama_admin,
      session_version: sessionVersion
    },
    ADMIN_SESSION_TTL_MS
  );
}

const ADMIN_PASSWORD_CHANGE_SESSION_TTL_MS = 15 * 60 * 1000;

/**
 * Sesi terbatas untuk first-login password change. Token ini tidak diterima
 * oleh requireAdminSession dan hanya dapat dipakai pada endpoint ubah password.
 */
export function setAdminPasswordChangeSessionCookie(response, admin) {
  const sessionVersion = Number(admin?.session_version);
  if (
    !admin ||
    typeof admin.id !== 'string' ||
    !UUID_PATTERN.test(admin.id) ||
    !Number.isSafeInteger(sessionVersion) ||
    sessionVersion < 1
  ) {
    throw new Error('Data Admin tidak valid untuk sesi perubahan password.');
  }

  return setSessionCookie(
    response,
    ADMIN_COOKIE_NAME,
    {
      type: 'admin_password_change',
      sub: admin.id,
      session_version: sessionVersion
    },
    ADMIN_PASSWORD_CHANGE_SESSION_TTL_MS
  );
}

export async function getUserSession(req) {
    const token = req.cookies.get(USER_COOKIE_NAME)?.value;
    const session = verifySessionToken(token);

    if (
        !session ||
        session.type !== 'user' ||
        typeof session.sub !== 'string' ||
        !UUID_PATTERN.test(session.sub) ||
        !normalizePhoneLocal(session.no_wa)
    ) {
        return null;
    }

    const supabase = getSupabaseAdmin();

    const {
        data: userRecord,
        error
    } = await supabase
        .from('pendaftar')
        .select('id, no_wa')
        .eq('id', session.sub)
        .maybeSingle();

    if (error) {
        console.error(
            '[-] Gagal memverifikasi sesi pengguna:',
            error.message
        );

        throw new Error('Gagal memverifikasi sesi pengguna.');
    }

    if (!userRecord) {
        return null;
    }

    const sessionPhone = normalizePhoneLocal(session.no_wa);
    const userPhone = normalizePhoneLocal(userRecord.no_wa);

    if (
        String(userRecord.id) !== session.sub ||
        !userPhone ||
        userPhone !== sessionPhone
    ) {
        return null;
    }

    return session;
}

export async function requireAdminSession(
  req,
  allowedRoles = null
) {
  const token = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  const session = verifySessionToken(token);

  const hasSessionPhone =
    session?.no_wa !== null &&
    session?.no_wa !== undefined &&
    String(session.no_wa).trim() !== '';
  const sessionPhone = hasSessionPhone
    ? normalizePhoneLocal(session.no_wa)
    : null;

  if (
    !session ||
    session.type !== 'admin' ||
    typeof session.sub !== 'string' ||
    !UUID_PATTERN.test(session.sub) ||
    (hasSessionPhone && !sessionPhone)
  ) {
    return {
      authorized: false,
      response: NextResponse.json(
        {
          success: false,
          message:
            'Sesi admin tidak ditemukan atau telah kedaluwarsa. Silakan login kembali.'
        },
        { status: 401 }
      )
    };
  }

  const supabase = getSupabaseAdmin();

  const {
    data: adminRecord,
    error
  } = await supabase
    .from('admins')
    .select(
      'id, username, email, no_wa, nama_admin, role, is_active, session_version, must_change_password'
    )
    .eq('id', session.sub)
    .maybeSingle();

  if (error) {
    console.error(
      '[-] Gagal memverifikasi admin:',
      error.message
    );

    return {
      authorized: false,
      response: NextResponse.json(
        {
          success: false,
          message: 'Gagal memverifikasi sesi admin.'
        },
        { status: 500 }
      )
    };
  }

  if (!adminRecord) {
    return {
      authorized: false,
      response: NextResponse.json(
        {
          success: false,
          message: 'Akun admin tidak ditemukan atau sudah tidak aktif.'
        },
        { status: 401 }
      )
    };
  }

  if (adminRecord.is_active !== true) {
    return {
      authorized: false,
      response: NextResponse.json(
        {
          success: false,
          message: 'Akun Admin sudah dinonaktifkan.'
        },
        { status: 401 }
      )
    };
  }

  if (adminRecord.must_change_password === true) {
    return {
      authorized: false,
      response: NextResponse.json(
        {
          success: false,
          code: 'ADMIN_PASSWORD_CHANGE_REQUIRED',
          message: 'Password awal wajib diganti sebelum menggunakan Portal Admin.'
        },
        { status: 401 }
      )
    };
  }

  if (!isCanonicalAdminRole(adminRecord.role)) {
    return {
      authorized: false,
      response: NextResponse.json(
        {
          success: false,
          message: 'Role akun Admin tidak valid. Akses ditolak.'
        },
        { status: 403 }
      )
    };
  }

  try {
    adminRecord.permissions = await getEffectiveAdminPermissions(getSupabaseAdmin(), adminRecord);
  } catch {
    return {
      authorized: false,
      response: NextResponse.json(
        { success: false, code: 'ADMIN_PERMISSION_STORE_UNAVAILABLE', message: 'Konfigurasi wewenang Admin belum tersedia. Akses ditolak sementara.' },
        { status: 503 }
      )
    };
  }

  const hasAdminPhone =
    adminRecord.no_wa !== null &&
    adminRecord.no_wa !== undefined &&
    String(adminRecord.no_wa).trim() !== '';
  const adminPhone = hasAdminPhone
    ? normalizePhoneLocal(adminRecord.no_wa)
    : null;

  if (
    String(adminRecord.id) !== session.sub ||
    (hasAdminPhone && !adminPhone) ||
    adminPhone !== sessionPhone
  ) {
    return {
      authorized: false,
      response: NextResponse.json(
        {
          success: false,
          message:
            'Sesi admin tidak lagi cocok dengan identitas akun. Silakan login kembali.'
        },
        { status: 401 }
      )
    };
  }

    const sessionVersion = Number(session.session_version);
    const currentSessionVersion =
        Number(adminRecord.session_version);

    if (
        !Number.isSafeInteger(sessionVersion) ||
        !Number.isSafeInteger(currentSessionVersion) ||
        sessionVersion < 1 ||
        currentSessionVersion < 1 ||
        sessionVersion !== currentSessionVersion
    ) {
        return {
            authorized: false,
            response: NextResponse.json(
                {
                    success: false,
                    message:
                        'Sesi Admin telah dicabut. Silakan login kembali.'
                },
                { status: 401 }
            )
        };
    }

    if (
        Array.isArray(allowedRoles) &&
        allowedRoles.length > 0 &&
        !allowedRoles.includes(adminRecord.role)
    ) {
        return {
            authorized: false,
            response: NextResponse.json(
                {
                    success: false,
                    message:
                        'Peran admin Anda tidak memiliki izin untuk aksi ini.'
                },
                { status: 403 }
            )
        };
    }

    return {
    authorized: true,
    admin: adminRecord
  };
}

/**
 * Enforcement RBAC terpusat berbasis permission (default-deny).
 * Selalu memverifikasi record Admin terbaru dari database melalui requireAdminSession.
 */
export async function requireAdminPermission(req, requiredPermission) {
  if (!isKnownAdminPermission(requiredPermission)) {
    return {
      authorized: false,
      response: NextResponse.json(
        {
          success: false,
          code: 'PERMISSION_NOT_REGISTERED',
          message: 'Izin akses tidak terdaftar pada sistem. Akses ditolak.'
        },
        { status: 403 }
      )
    };
  }

  const sessionCheck = await requireAdminSession(req);

  if (!sessionCheck.authorized) {
    return sessionCheck;
  }

  const { admin } = sessionCheck;

  if (!hasAdminPermission(admin, requiredPermission)) {
    return {
      authorized: false,
      response: NextResponse.json(
        {
          success: false,
          code: 'FORBIDDEN_ROLE_PERMISSION',
          message: 'Peran Admin Anda tidak memiliki izin untuk mengakses data atau aksi ini.'
        },
        { status: 403 }
      )
    };
  }

  return {
    authorized: true,
    admin,
    permission: requiredPermission
  };
}


/**
 * Verify and consume an OTP entirely inside one PostgreSQL transaction.
 * Failed-attempt counters and lockout state are shared by every Portal instance.
 * RPC/database failures fail closed; there is deliberately no in-memory fallback.
 */
export async function consumeOtpAtomically(supabase, rawPhone, rawOtp) {
    const normalizedPhone = normalizePhoneLocal(rawPhone);
    const cleanOtp = String(rawOtp || '').trim();

    if (!normalizedPhone || !/^\d{6}$/.test(cleanOtp)) {
        return {
            valid: false,
            status: 400,
            message: 'Format nomor WhatsApp atau kode OTP tidak valid.'
        };
    }

    try {
        const data = await executeAuthThrottleRpc(supabase, 'kdj_otp_verify_atomic', {
            p_phone_local: normalizedPhone,
            p_otp: cleanOtp,
            p_key_hash: createAuthThrottleKeyHash('customer-otp', normalizedPhone),
            p_max_failures: 5,
            p_failure_window_seconds: 600
        });

        if (data?.valid === true) {
            return { valid: true, normalizedPhone };
        }

        return {
            valid: false,
            status: Number(data?.status) || 400,
            message: data?.message || 'Kode OTP tidak dapat diverifikasi.',
            retryAfterSec: Number(data?.retry_after_sec) || 0
        };
    } catch (error) {
        console.error('[-] Gagal menjalankan verifikasi OTP durable:', error.message);
        return {
            valid: false,
            status: 500,
            message: 'Gagal memverifikasi kode OTP. Silakan coba lagi.'
        };
    }
}

/**
 * Memvalidasi struktur path Storage dan mengekstrak object path
 * dari path relatif atau URL objek Supabase pada project yang sama.
 */
export function extractStorageObjectPath(storedPathOrUrl) {
    if (
        !storedPathOrUrl ||
        typeof storedPathOrUrl !== 'string'
    ) {
        return null;
    }

    const trimmed = storedPathOrUrl.trim();

    if (!trimmed) {
        return null;
    }

    let objectPath = '';

    if (/^https?:\/\//i.test(trimmed)) {
        let sourceUrl;
        let configuredUrl;

        try {
            sourceUrl = new URL(trimmed);

            const supabaseUrl =
                process.env.NEXT_PUBLIC_SUPABASE_URL ||
                process.env.SUPABASE_URL;

            if (!supabaseUrl) {
                return null;
            }

            configuredUrl = new URL(supabaseUrl);
        } catch {
            return null;
        }

        // Hanya URL dari origin Supabase yang dikonfigurasi.
        if (sourceUrl.origin !== configuredUrl.origin) {
            return null;
        }

        const prefixes = [
            `/storage/v1/object/public/${STORAGE_BUCKET}/`,
            `/storage/v1/object/sign/${STORAGE_BUCKET}/`
        ];

        const matchedPrefix = prefixes.find((prefix) =>
            sourceUrl.pathname.startsWith(prefix)
        );

        if (!matchedPrefix) {
            return null;
        }

        const encodedPath =
            sourceUrl.pathname.slice(matchedPrefix.length);

        try {
            objectPath = decodeURIComponent(encodedPath);
        } catch {
            return null;
        }
    } else {
        // Jangan memperlakukan URL dengan protokol lain sebagai path relatif.
        if (trimmed.includes('://')) {
            return null;
        }

        objectPath = trimmed.replace(/^\/+/, '');
    }

    if (!objectPath) {
        return null;
    }

    const segments = objectPath.split('/');

    if (
        objectPath.includes('\\') ||
        segments.some(
            (segment) =>
                !segment ||
                segment === '.' ||
                segment === '..'
        ) ||
        /[\u0000-\u001F\u007F]/.test(objectPath)
    ) {
        return null;
    }

    return objectPath;
}

/**
 * Membuat signed URL untuk bucket privat.
 * Jika path tidak valid atau signing gagal, fungsi melempar error
 * dan tidak mengembalikan URL/path sumber sebagai fallback.
 */
export async function createSignedStorageUrl(
    supabase,
    storedPathOrUrl,
    expiresInSec = 3600
) {
    if (
        storedPathOrUrl === null ||
        storedPathOrUrl === undefined ||
        storedPathOrUrl === ''
    ) {
        return null;
    }

    if (
        !Number.isInteger(expiresInSec) ||
        expiresInSec < 1
    ) {
        throw new Error('Masa berlaku signed URL tidak valid.');
    }

    const objectPath = extractStorageObjectPath(
        storedPathOrUrl
    );

    if (!objectPath) {
        throw new Error(
            'Path dokumen tidak valid untuk Storage privat.'
        );
    }

    const {
        data,
        error
    } = await supabase.storage
        .from(STORAGE_BUCKET)
        .createSignedUrl(objectPath, expiresInSec);

    if (error) {
        console.error(
            '[-] Gagal membuat signed URL Storage:',
            error.message
        );

        throw new Error('Gagal membuat signed URL dokumen.');
    }

    if (!data?.signedUrl) {
        throw new Error(
            'Supabase tidak mengembalikan signed URL dokumen.'
        );
    }

    return data.signedUrl;
}

/**
 * Pemanggil terpusat API internal WhatsApp Bot.
 * API key wajib tersedia; request tanpa key tidak dikirim.
 */
export async function callWaBotApi(
    endpointPath,
    payload,
    options = {}
) {
    const timeoutMs = options.timeoutMs || 10000;

    const baseUrl = (
        process.env.WA_BOT_API_URL ||
        'http://127.0.0.1:3001'
    ).replace(/\/+$/, '');

    const apiKey =
        process.env.WA_BOT_API_KEY ||
        process.env.INTERNAL_API_KEY ||
        '';

    if (!apiKey) {
        throw new Error(
            'WA_BOT_API_KEY atau INTERNAL_API_KEY wajib dikonfigurasi pada Portal.'
        );
    }

    const correlationId =
        options.correlationId ||
        crypto.randomUUID();

    const timeBucket = Math.floor(Date.now() / 60000);

    const idempotencyKey =
        options.idempotencyKey ||
        crypto
            .createHash('sha256')
            .update(
                `${endpointPath}:${JSON.stringify(payload)}:${timeBucket}`
            )
            .digest('hex');

    const headers = {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'x-correlation-id': correlationId,
        'x-idempotency-key': idempotencyKey
    };

    const maxAttempts =
        options.retryOnNetworkError ? 2 : 1;

    let lastError = null;

    for (
        let attempt = 1;
        attempt <= maxAttempts;
        attempt++
    ) {
        try {
            const res = await fetch(
                `${baseUrl}${endpointPath}`,
                {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(payload),
                    signal: AbortSignal.timeout(timeoutMs)
                }
            );

            let data = {};

            try {
                data = await res.json();
            } catch {
                data = {
                    success: false,
                    message:
                        'Respons layanan WhatsApp Bot tidak valid.'
                };
            }

            const isSuccess =
                res.ok &&
                Boolean(data?.success);

            // Jangan retry respons 4xx atau 503.
            // Respons 5xx lainnya dapat dicoba ulang sesuai konfigurasi.
            if (
                isSuccess ||
                res.status < 500 ||
                res.status === 503 ||
                attempt === maxAttempts
            ) {
                return {
                    ok: isSuccess,
                    status: res.status,
                    correlationId,
                    idempotencyKey,
                    data
                };
            }
        } catch (err) {
            lastError = err;

            if (attempt === maxAttempts) {
                throw err;
            }
        }
    }

    throw (
        lastError ||
        new Error('Gagal menghubungi WhatsApp Bot.')
    );
}


// -----------------------------------------------------------------------------
// Email OTP identity, throttle and onboarding-token helpers.
// These helpers are intentionally independent from the existing WA OTP/session
// contract. In particular, the user session cookie payload remains unchanged.
// -----------------------------------------------------------------------------

const EMAIL_ONBOARDING_TOKEN_TTL_MS = 10 * 60 * 1000;
const EMAIL_NORMALIZED_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

function getEmailOtpPepper() {
    const configuredPepper = process.env.EMAIL_OTP_PEPPER;
    if (typeof configuredPepper === 'string' && configuredPepper.length >= 32) {
        return configuredPepper;
    }

    const sessionSecret = process.env.SESSION_SECRET;
    if (typeof sessionSecret === 'string' && sessionSecret.length >= 32) {
        return sessionSecret;
    }

    const error = new Error('EMAIL_OTP_PEPPER atau SESSION_SECRET tidak tersedia.');
    error.code = 'EMAIL_OTP_PEPPER_UNAVAILABLE';
    throw error;
}

function getEmailOnboardingSecret() {
    const secret = process.env.SESSION_SECRET;
    if (typeof secret !== 'string' || secret.length < 32) {
        throw new Error('SESSION_SECRET tidak tersedia untuk token onboarding email.');
    }
    return secret;
}

function createEmailOtpHmac(value) {
    return crypto.createHmac('sha256', getEmailOtpPepper())
        .update(value, 'utf8')
        .digest('hex');
}

export function hashEmailOtpIdentity(email) {
    if (typeof email !== 'string' || !email || email !== email.trim().toLowerCase()) {
        throw new Error('Identitas email OTP tidak valid.');
    }
    return createEmailOtpHmac('kdj-email-otp-addr-v1:' + email);
}

export function hashEmailOtpThrottleKey(scope, value) {
    const cleanScope = typeof scope === 'string' ? scope.trim() : '';
    const cleanValue = typeof value === 'string' ? value.trim() : '';
    if (!cleanScope || !cleanValue) {
        throw new Error('Kunci throttle email OTP tidak valid.');
    }
    return createEmailOtpHmac('kdj-email-otp-throttle-v1:' + cleanScope + ':' + cleanValue);
}

export function hashEmailOtpCode(email, otp) {
    if (
        typeof email !== 'string' ||
        !email ||
        email !== email.trim().toLowerCase() ||
        typeof otp !== 'string' ||
        !/^\d{6}$/.test(otp)
    ) {
        throw new Error('Kode OTP email tidak valid.');
    }
    return createEmailOtpHmac('kdj-email-otp-code-v1:' + email + ':' + otp);
}

function isNormalizedEmailForOnboarding(email) {
    return (
        typeof email === 'string' &&
        email === email.trim().toLowerCase() &&
        email.length >= 3 &&
        email.length <= 254 &&
        !/[\r\n]/.test(email) &&
        EMAIL_NORMALIZED_PATTERN.test(email)
    );
}

/**
 * Signed, short-lived onboarding proof. This is not a session token and must
 * never be placed in kdj_user_session.
 */
export function createEmailOnboardingToken(email) {
    if (!isNormalizedEmailForOnboarding(email)) {
        throw new Error('Email onboarding tidak valid.');
    }

    const now = Date.now();
    const payload = {
        type: 'email_verified_onboarding',
        email,
        iat: now,
        exp: now + EMAIL_ONBOARDING_TOKEN_TTL_MS
    };
    const encodedPayload = base64UrlEncode(JSON.stringify(payload));
    const signature = crypto.createHmac('sha256', getEmailOnboardingSecret())
        .update(encodedPayload, 'utf8')
        .digest('base64url');

    return encodedPayload + '.' + signature;
}

export function verifyEmailOnboardingToken(token) {
    if (typeof token !== 'string' || token.length > 2048) return null;
    const segments = token.split('.');
    if (segments.length !== 2 || !segments[0] || !segments[1]) return null;

    const [encodedPayload, signature] = segments;
    let expectedSignature;
    try {
        expectedSignature = crypto.createHmac('sha256', getEmailOnboardingSecret())
            .update(encodedPayload, 'utf8')
            .digest();
    } catch {
        return null;
    }

    let suppliedSignature;
    try {
        suppliedSignature = Buffer.from(signature, 'base64url');
    } catch {
        return null;
    }
    if (
        !/^[A-Za-z0-9_-]{43}$/.test(signature) ||
        suppliedSignature.length !== expectedSignature.length ||
        suppliedSignature.toString('base64url') !== signature ||
        !crypto.timingSafeEqual(suppliedSignature, expectedSignature)
    ) {
        return null;
    }

    try {
        const payload = JSON.parse(base64UrlDecode(encodedPayload));
        const now = Date.now();
        if (
            !payload ||
            typeof payload !== 'object' ||
            payload.type !== 'email_verified_onboarding' ||
            !isNormalizedEmailForOnboarding(payload.email) ||
            !Number.isFinite(payload.iat) ||
            !Number.isFinite(payload.exp) ||
            payload.iat > now + 30_000 ||
            payload.exp <= now ||
            payload.exp <= payload.iat ||
            payload.exp - payload.iat > EMAIL_ONBOARDING_TOKEN_TTL_MS
        ) {
            return null;
        }
        return payload;
    } catch {
        return null;
    }
}
