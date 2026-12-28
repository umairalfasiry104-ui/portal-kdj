import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminPermission } from '@/lib/security';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIONS = new Set(['ACTIVATE_BOT', 'TAKE_OVER', 'PAUSE_BOT', 'MARK_UNKNOWN', 'RECONCILE_UNKNOWN']);

function jsonError(message, status = 500) {
  return NextResponse.json({ success: false, message }, { status });
}

export async function POST(req, context) {
  const auth = await requireAdminPermission(req, 'handover.manage');
  if (!auth.authorized) return auth.response;

  const { id } = await context.params;
  if (!UUID.test(String(id || ''))) return jsonError('ID handover tidak valid.', 400);
  const body = await req.json().catch(() => null);
  const action = String(body?.action || '').toUpperCase();
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (!body || !ACTIONS.has(action)) return jsonError('Aksi handover tidak dikenal.', 400);
  const minimumReasonLength = action === 'MARK_UNKNOWN' ? 5 : 3;
  if (action !== 'RECONCILE_UNKNOWN' && reason.length < minimumReasonLength) {
    return jsonError('Alasan/catatan wajib minimal ' + minimumReasonLength + ' karakter.', 422);
  }

  const supabase = getSupabaseAdmin();
  try {
    const { data: episode, error: episodeError } = await supabase
      .from('kdj_handover_sessions')
      .select('id, pendaftar_id, escalation_delivery_status')
      .eq('id', id)
      .maybeSingle();
    if (episodeError) throw episodeError;

    let result;
    if (!episode && ['TAKE_OVER', 'PAUSE_BOT'].includes(action)) {
      const { data: applicant, error: applicantError } = await supabase
        .from('pendaftar')
        .select('id')
        .eq('id', id)
        .maybeSingle();
      if (applicantError) throw applicantError;
      if (!applicant) return jsonError('Pendaftar tidak ditemukan.', 404);
      const { data, error } = await supabase.rpc('kdj_admin_transition_chat_handler', {
        p_pendaftar_id: applicant.id,
        p_action: action,
        p_admin_id: auth.admin.id,
        p_admin_role: auth.admin.role,
        p_reason: reason,
        p_resume_note: null
      });
      if (error) throw error;
      result = data;
    } else if (!episode) {
      return jsonError('Episode handover tidak ditemukan.', 404);
    } else if (action === 'RECONCILE_UNKNOWN') {
      const resolution = String(body.resolution || '').toUpperCase();
      const note = typeof body.note === 'string' ? body.note.trim() : '';
      if (!['SENT', 'FAILED'].includes(resolution)) return jsonError('Resolusi eskalasi harus SENT atau FAILED.', 422);
      if (note.length < 5 || note.length > 1000) return jsonError('Catatan rekonsiliasi wajib 5–1000 karakter.', 422);
      const { data, error } = await supabase.rpc('kdj_admin_reconcile_handover_escalation', {
        p_session_id: id,
        p_admin_id: auth.admin.id,
        p_admin_role: auth.admin.role,
        p_resolution: resolution,
        p_note: note,
        p_provider_message_id: typeof body.provider_message_id === 'string' ? body.provider_message_id.trim().slice(0, 200) || null : null
      });
      if (error) throw error;
      result = data;
    } else if (action === 'MARK_UNKNOWN') {
      if (episode.escalation_delivery_status !== 'SEND_STARTED') {
        return jsonError('Hanya eskalasi SEND_STARTED yang dapat ditandai UNKNOWN secara manual.', 409);
      }
      const { data, error } = await supabase.rpc('kdj_admin_reconcile_handover_escalation', {
        p_session_id: id,
        p_admin_id: auth.admin.id,
        p_admin_role: auth.admin.role,
        p_resolution: 'UNKNOWN',
        p_note: reason,
        p_provider_message_id: null
      });
      if (error) throw error;
      result = data;
    } else {
      const { data, error } = await supabase.rpc('kdj_admin_transition_chat_handler', {
        p_pendaftar_id: episode.pendaftar_id,
        p_action: action,
        p_admin_id: auth.admin.id,
        p_admin_role: auth.admin.role,
        p_reason: reason,
        p_resume_note: action === 'ACTIVATE_BOT'
          ? (typeof body.resume_note === 'string' ? body.resume_note.trim() : '')
          : null
      });
      if (error) throw error;
      result = data;
    }

    return NextResponse.json({ success: true, result });
  } catch (error) {
    const code = error?.code;
    const message = String(error?.message || '');
    if (code === '42501' || message.includes('HANDOVER_ADMIN_ROLE_FORBIDDEN')) return jsonError('Hanya Super Admin dan Admin Konsultan aktif yang dapat mengubah handover.', 403);
    if (code === 'P0002' || message.includes('HANDOVER_SESSION_NOT_FOUND') || message.includes('HANDOVER_APPLICANT_NOT_FOUND')) return jsonError('Episode handover tidak ditemukan.', 404);
    if (code === '55000' || message.includes('TRANSITION_REJECTED') || message.includes('REQUIRES_') || message.includes('RECONCILIATION_STATE_MISMATCH')) return jsonError('Transisi tidak sesuai dengan status percakapan saat ini. Refresh data lalu coba lagi.', 409);
    console.error('[-] /api/admin/handovers/[id]/transition POST:', code, message);
    return jsonError('Perubahan status handover gagal disimpan.', 503);
  }
}
