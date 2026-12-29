const REQUIRED_TEXT_FIELDS = Object.freeze([
  'nama_lengkap',
  'tempat_lahir',
  'nama_orang_tua_wali',
  'no_wa_orang_tua_wali',
  'alamat_lengkap',
  'asal_sekolah',
  'pilihan_kampus'
]);

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INTERNATIONAL_PHONE_PATTERN = /^(?:\+?[1-9]\d{7,14}|0\d{8,14})$/;
const GENDER_VALUES = new Set(['Laki-laki', 'Perempuan']);
const PASSPORT_VALUES = new Set(['SUDAH_ADA', 'BELUM_ADA']);
const MARKAZ_LUGHAH = 'Markaz Lughah (WISE University)';

function jakartaTodayParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day)
  };
}

function isValidBirthDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  const today = jakartaTodayParts();
  const todayIso = [today.year, String(today.month).padStart(2, '0'), String(today.day).padStart(2, '0')].join('-');
  return parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day
    && value <= todayIso;
}

function isMinorOnJakartaDate(birthDate) {
  if (!isValidBirthDate(birthDate)) return false;
  const [birthYear, birthMonth, birthDay] = birthDate.split('-').map(Number);
  const today = jakartaTodayParts();
  let age = today.year - birthYear;
  if (today.month < birthMonth || (today.month === birthMonth && today.day < birthDay)) age -= 1;
  return age < 18;
}

export function isCalonMahasiswaBiodataComplete(pendaftar) {
  if (!pendaftar || typeof pendaftar !== 'object') return false;
  for (const field of REQUIRED_TEXT_FIELDS) {
    if (typeof pendaftar[field] !== 'string' || !pendaftar[field].trim()) return false;
  }

  const email = typeof pendaftar.email === 'string' ? pendaftar.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) return false;
  const parentPhone = String(pendaftar.no_wa_orang_tua_wali || '').replace(/[\s().-]/g, '');
  if (!INTERNATIONAL_PHONE_PATTERN.test(parentPhone)) return false;
  if (!isValidBirthDate(pendaftar.tanggal_lahir)) return false;
  if (!GENDER_VALUES.has(pendaftar.jenis_kelamin)) return false;

  const graduationYear = Number(String(pendaftar.tahun_lulus ?? '').trim());
  const jakartaYear = jakartaTodayParts().year;
  if (!Number.isInteger(graduationYear) || graduationYear < 1990 || graduationYear > jakartaYear + 2) return false;

  if (!PASSPORT_VALUES.has(pendaftar.passport_status)) return false;
  if (pendaftar.passport_status === 'SUDAH_ADA'
      && (typeof pendaftar.no_paspor !== 'string' || !pendaftar.no_paspor.trim())) return false;
  if (pendaftar.pilihan_kampus !== MARKAZ_LUGHAH
      && (typeof pendaftar.pilihan_jurusan !== 'string' || !pendaftar.pilihan_jurusan.trim())) return false;

  const requiresGuardianConsent = pendaftar.is_minor === true || isMinorOnJakartaDate(pendaftar.tanggal_lahir);
  if (requiresGuardianConsent && pendaftar.parent_consent_granted !== true) return false;
  return true;
}

/**
 * A financial record is an explicit completeness exception for the admin
 * partition. Otherwise, the exact Phase 1 biodata contract is evaluated.
 */
export function isCompleteCalonMahasiswa(pendaftar, hasFinancialRecord = false) {
  if (hasFinancialRecord === true || pendaftar?.has_financial_record === true) return true;
  if (typeof pendaftar?.biodata_complete === 'boolean') return pendaftar.biodata_complete;
  return isCalonMahasiswaBiodataComplete(pendaftar);
}
