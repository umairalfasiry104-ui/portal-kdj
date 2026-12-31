import { CANONICAL_PENDAFTAR_STATUSES } from './pendaftar-completeness.js';

const LABELS = Object.freeze({
  Draft: CANONICAL_PENDAFTAR_STATUSES[1].label,
  draft_berkas: CANONICAL_PENDAFTAR_STATUSES[1].label,
  Submitted: CANONICAL_PENDAFTAR_STATUSES[4].label,
  Approved: CANONICAL_PENDAFTAR_STATUSES[5].label,
  Rejected: CANONICAL_PENDAFTAR_STATUSES[6].label,
  'Revisi Diajukan': CANONICAL_PENDAFTAR_STATUSES[7].label,
  Lunas: CANONICAL_PENDAFTAR_STATUSES[3].label,
  PAID: CANONICAL_PENDAFTAR_STATUSES[3].label,
  'Menunggu Verifikasi': CANONICAL_PENDAFTAR_STATUSES[2].label,
  Ditolak: 'Pembayaran pendaftaran perlu diperbaiki',
  REVISION_REQUIRED: 'Pembayaran pendaftaran perlu diperbaiki',
  'CICILAN DIVERIFIKASI': CANONICAL_PENDAFTAR_STATUSES[8].label,
  'PAKET KEBERANGKATAN LUNAS 100%': CANONICAL_PENDAFTAR_STATUSES[9].label,
  'BUKTI CICILAN PERLU REVISI': 'Bukti cicilan paket keberangkatan perlu diperbaiki',
  WAITING_DEPARTURE: CANONICAL_PENDAFTAR_STATUSES[11].label,
  DEPARTED: CANONICAL_PENDAFTAR_STATUSES[12].label
});

export function getRegistrationStatusEmailLabel(status) {
  const key = typeof status === 'string' ? status.trim() : '';
  return LABELS[key] || 'Status pendaftaran diperbarui';
}

export function escapeRegistrationEmailHtml(value) {
  return String(value ?? '').replace(/[&<>"']/gu, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

export function buildRegistrationStatusEmailMessage({ applicantName, statusLabel, campus, note } = {}) {
  const name = String(applicantName ?? '').trim() || 'Calon Mahasiswa';
  const status = String(statusLabel ?? '').trim() || 'Status pendaftaran diperbarui';
  const cleanCampus = String(campus ?? '').trim();
  const cleanNote = String(note ?? '').trim();
  const safeName = escapeRegistrationEmailHtml(name);
  const safeStatus = escapeRegistrationEmailHtml(status);
  const safeCampus = escapeRegistrationEmailHtml(cleanCampus);
  const safeNote = escapeRegistrationEmailHtml(cleanNote).replace(/\r?\n/gu, '<br>');
  const subjectStatus = status.replace(/[\r\n\t]+/gu, ' ').replace(/\s{2,}/gu, ' ').trim().slice(0, 120);
  const text = [
    'Assalamu’alaikum warahmatullahi wabarakatuh,', '', 'Yth. ' + name + ',', '',
    'Terdapat pembaruan pada status pendaftaran Kuliah di Jordan.',
    'Status terbaru: ' + status,
    cleanCampus ? 'Pilihan kampus: ' + cleanCampus : '',
    cleanNote ? 'Catatan / alasan: ' + cleanNote : '', '',
    'Silakan buka Portal KDJ untuk melihat perkembangan pendaftaran Anda:',
    'https://pendaftaran.kuliahdijordan.com', '',
    'Wassalamu’alaikum warahmatullahi wabarakatuh.', 'Tim Kuliah di Jordan'
  ].filter((line) => line !== '').join('\n');
  const html = [
    '<div style="font-family:Arial,sans-serif;color:#0f172a;line-height:1.7;max-width:620px;margin:0 auto">',
    '<h2 style="color:#06315b">Pembaruan Status Pendaftaran</h2>',
    '<p>Assalamu’alaikum warahmatullahi wabarakatuh,</p>',
    '<p>Yth. ' + safeName + ',</p>',
    '<p>Terdapat pembaruan pada status pendaftaran Kuliah di Jordan.</p>',
    '<p>Status terbaru: <strong>' + safeStatus + '</strong></p>',
    cleanCampus ? '<p>Pilihan kampus: ' + safeCampus + '</p>' : '',
    cleanNote ? '<p>Catatan / alasan:<br>' + safeNote + '</p>' : '',
    '<p><a href="https://pendaftaran.kuliahdijordan.com">Buka Portal KDJ</a></p>',
    '<p>Wassalamu’alaikum warahmatullahi wabarakatuh.</p>',
    '<p><strong>Tim Kuliah di Jordan</strong></p>', '</div>'
  ].filter(Boolean).join('');
  return { subject: 'Pembaruan Status Pendaftaran - ' + subjectStatus, text, html };
}
