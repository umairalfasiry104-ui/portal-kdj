import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminPermission } from '@/lib/security';

function jsonError(message, status = 500) {
  return NextResponse.json({ success: false, message }, { status });
}

export async function GET(req) {
  const auth = await requireAdminPermission(req, 'handover.read');
  if (!auth.authorized) return auth.response;

  try {
    const supabase = getSupabaseAdmin();
    const reminderClaim = await supabase.rpc('kdj_trigger_due_handover_reminders');
    if (reminderClaim.error) throw reminderClaim.error;

    const { data: sessions, error } = await supabase
      .from('kdj_handover_sessions')
      .select('id, pendaftar_id, phone_local, status, reason, summary, trigger_source, assigned_admin_id, assigned_role, started_at, reminder_due_at, reminder_triggered_at, resumed_by_admin_id, resumed_by_role, resumed_at, resume_note, escalation_delivery_status, escalation_provider_message_id, escalation_last_error, created_at, updated_at')
      .order('started_at', { ascending: false })
      .limit(300);
    if (error) throw error;

    const applicantIds = [...new Set((sessions || []).map((row) => row.pendaftar_id).filter(Boolean))];
    const [applicantsResult, botChatsResult] = await Promise.all([
      applicantIds.length
        ? supabase.from('pendaftar')
            .select('id, nama_lengkap, nama_leads, chat_handler')
            .in('id', applicantIds)
        : Promise.resolve({ data: [], error: null }),
      supabase.from('pendaftar')
        .select('id, nama_lengkap, nama_leads, no_wa, chat_handler, last_message, updated_at')
        .eq('chat_handler', 'BOT')
        .is('archived_at', null)
        .not('no_wa', 'is', null)
        .order('updated_at', { ascending: false })
        .limit(100)
    ]);
    if (applicantsResult.error) throw applicantsResult.error;
    if (botChatsResult.error) throw botChatsResult.error;

    const applicantMap = new Map((applicantsResult.data || []).map((row) => [row.id, row]));
    const activeEpisodeApplicants = new Set((sessions || [])
      .filter((row) => ['OPEN', 'PAUSED'].includes(row.status))
      .map((row) => row.pendaftar_id));
    const botChats = (botChatsResult.data || [])
      .filter((row) => !activeEpisodeApplicants.has(row.id))
      .map((row) => ({
        id: row.id,
        applicant_name: row.nama_leads || row.nama_lengkap || 'Pendaftar',
        phone_local: row.no_wa,
        chat_handler: row.chat_handler,
        last_message: row.last_message || '',
        updated_at: row.updated_at
      }));
    const now = Date.now();
    const handovers = (sessions || []).map((row) => {
      const applicant = applicantMap.get(row.pendaftar_id) || {};
      const dueAt = Date.parse(row.reminder_due_at);
      return {
        ...row,
        applicant_name: applicant.nama_leads || applicant.nama_lengkap || 'Pendaftar',
        chat_handler: applicant.chat_handler || 'UNKNOWN',
        reminder_due: row.status === 'OPEN'
          && row.reminder_triggered_at !== null
          && Number.isFinite(dueAt)
          && dueAt <= now,
        escalation_needs_reconciliation: ['UNKNOWN', 'SEND_STARTED'].includes(row.escalation_delivery_status)
      };
    });

    return NextResponse.json({
      success: true,
      handovers,
      bot_chats: botChats,
      reminders_claimed: Array.isArray(reminderClaim.data) ? reminderClaim.data.length : 0,
      generated_at: new Date().toISOString(),
      limitations: [
        'Pengingat 2 jam hanya menandai episode satu kali di Portal; endpoint ini tidak mengirim WhatsApp.',
        'Status SEND_STARTED/UNKNOWN tidak diulang otomatis dan harus direkonsiliasi oleh Super Admin atau Admin Konsultan.'
      ]
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[-] /api/admin/handovers GET:', error?.message || error);
    return jsonError('Gagal memuat histori handover. Pastikan migrasi D-05b sudah diterapkan.', 503);
  }
}
