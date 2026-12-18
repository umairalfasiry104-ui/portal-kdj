/**
 * Dashboard navigation follows the effective permissions returned by the
 * server, while retaining role-string fallbacks for legacy callers/tests.
 */
function getRole(subject) {
  return typeof subject === 'string' ? subject : subject?.role;
}

function hasPermission(subject, permission, fallbackRoles) {
  const role = getRole(subject);
  if (role === 'Super Admin') return true;
  if (subject && typeof subject === 'object' && Array.isArray(subject.permissions)) {
    return subject.permissions.includes(permission);
  }
  return fallbackRoles.includes(role);
}

export function canAccessPendaftarTab(subject) {
  return (
    hasPermission(subject, 'pendaftar.verification.read', ['Admin Verifikator', 'Admin Viewer']) ||
    hasPermission(subject, 'pendaftar.finance.read', ['Admin Keuangan'])
  );
}

export function canAccessJadwalTab(subject) {
  return hasPermission(subject, 'booking.read', ['Admin Konsultan', 'Admin Viewer']);
}

export function canAccessAdminsTab(subject) {
  return getRole(subject) === 'Super Admin' ||
    hasPermission(subject, 'admin.accounts.manage', []);
}

export function canAccessLeadQualificationTab(subject) {
  return hasPermission(subject, 'lead.qualification.read', ['Admin Konsultan', 'Admin Viewer']);
}

export function canViewDeparturePayments(subject) {
  return hasPermission(subject, 'pendaftar.finance.read', ['Admin Keuangan']);
}

export function canReviewDeparturePayments(subject) {
  return hasPermission(subject, 'pendaftar.finance.write', ['Admin Keuangan']);
}

export function getDefaultTabForRole(subject) {
  if (canAccessPendaftarTab(subject)) return 'pendaftar';
  if (canAccessJadwalTab(subject)) return 'jadwal';
  if (canAccessLeadQualificationTab(subject)) return 'lead-qualification';
  if (canViewDeparturePayments(subject)) return 'departure-followups';
  return 'pendaftar';
}
