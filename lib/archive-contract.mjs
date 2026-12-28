export const ARCHIVE_DEFAULT_LIMIT = 50;
export const ARCHIVE_MAX_LIMIT = 100;
export const ARCHIVE_PREVIEW_LIMIT = 100;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidArchiveInactiveDays(value) {
  return Number.isSafeInteger(value) && value >= 30;
}

export function isValidArchiveLimit(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= ARCHIVE_MAX_LIMIT;
}

export function isValidArchivePage(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 100000;
}

export function isValidArchiveReason(value) {
  return typeof value === 'string'
    && value.trim().length >= 3
    && value.trim().length <= 1000;
}

export function isArchiveRunConfirmed(payload) {
  return payload?.confirm === true;
}

export function isValidArchivePendaftarId(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function isSameOriginRequest(req) {
  const origin = req?.headers?.get('origin');
  const referer = req?.headers?.get('referer');
  const source = origin || referer;

  if (!source || source === 'null') return false;

  try {
    return new URL(source).origin === new URL(req.url).origin;
  } catch {
    return false;
  }
}
