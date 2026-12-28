import { getSupabaseAdmin } from '@/lib/security';
import {
  ARCHIVE_DEFAULT_LIMIT,
  isValidArchiveLimit,
  isValidArchivePage
} from '@/lib/archive-contract.mjs';
import {
  authorizeArchiveRequest,
  noStore
} from './_shared';

const ARCHIVE_COLUMNS = [
  'id',
  'no_wa',
  'status_pendaftaran',
  'status_pembayaran',
  'created_at',
  'last_login_at',
  'last_activity_at',
  'archived_at',
  'archive_source',
  'archive_reason'
].join(', ');

export async function GET(req) {
  const auth = await authorizeArchiveRequest(req);
  if (!auth.authorized) return auth.response;

  const url = new URL(req.url);
  const pageValue = url.searchParams.has('page') ? Number(url.searchParams.get('page')) : 1;
  const limitValue = url.searchParams.has('limit')
    ? Number(url.searchParams.get('limit'))
    : ARCHIVE_DEFAULT_LIMIT;

  if (!isValidArchivePage(pageValue) || !isValidArchiveLimit(limitValue)) {
    return noStore({
      success: false,
      message: 'Nomor halaman atau limit arsip tidak valid.'
    }, 400);
  }

  const from = (pageValue - 1) * limitValue;
  const to = from + limitValue - 1;

  try {
    const supabase = getSupabaseAdmin();
    const { data: applicants, count, error } = await supabase
      .from('pendaftar')
      .select(ARCHIVE_COLUMNS, { count: 'exact' })
      .not('archived_at', 'is', null)
      .order('archived_at', { ascending: false })
      .range(from, to);

    if (error) throw error;

    const ids = (applicants || []).map((row) => row.id);
    let events = [];

    if (ids.length > 0) {
      const { data, error: eventsError } = await supabase
        .from('kdj_pendaftar_archive_events')
        .select('id, pendaftar_id, action, source, actor_role, reason, created_at')
        .in('pendaftar_id', ids)
        .order('created_at', { ascending: false })
        .limit(1000);

      if (eventsError) throw eventsError;
      events = data || [];
    }

    const eventsByApplicant = new Map();
    for (const event of events) {
      const current = eventsByApplicant.get(event.pendaftar_id) || [];
      current.push({
        id: event.id,
        action: event.action,
        source: event.source,
        actor_role: event.actor_role,
        reason: event.reason,
        created_at: event.created_at
      });
      eventsByApplicant.set(event.pendaftar_id, current);
    }

    const rows = (applicants || []).map((row) => ({
      ...row,
      audit_events: eventsByApplicant.get(row.id) || []
    }));
    const total = Number(count) || 0;

    return noStore({
      success: true,
      data: rows,
      pagination: {
        page: pageValue,
        limit: limitValue,
        total,
        total_pages: Math.max(1, Math.ceil(total / limitValue))
      }
    });
  } catch (error) {
    console.error('[-] GET /api/admin/archive:', error?.code || 'DB_ERROR');
    return noStore({
      success: false,
      message: 'Gagal memuat daftar arsip dan histori audit.'
    }, 500);
  }
}
