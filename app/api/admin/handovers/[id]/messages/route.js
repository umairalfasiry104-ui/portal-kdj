import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminPermission } from '@/lib/security';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jsonError(message, status = 500) {
  return NextResponse.json({ success: false, message }, { status });
}

export async function GET(req, context) {
  const auth = await requireAdminPermission(req, 'handover.read');
  if (!auth.authorized) return auth.response;
  const { id } = await context.params;
  if (!UUID.test(String(id || ''))) return jsonError('ID handover tidak valid.', 400);

  try {
    const supabase = getSupabaseAdmin();
    const { data: episode, error: episodeError } = await supabase
      .from('kdj_handover_sessions')
      .select('id, pendaftar_id, phone_local, status')
      .eq('id', id)
      .maybeSingle();
    if (episodeError) throw episodeError;
    if (!episode) return jsonError('Episode handover tidak ditemukan.', 404);

    const { data, error } = await supabase
      .from('kdj_conversation_messages')
      .select('id, handover_session_id, direction, sender_role, sender_admin_id, body_text, message_type, delivery_status, occurred_at, created_at, provider_message_id')
      .eq('pendaftar_id', episode.pendaftar_id)
      .order('occurred_at', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(500);
    if (error) throw error;
    return NextResponse.json({
      success: true,
      episode,
      messages: data || [],
      limitation: 'Pesan Admin yang diketik langsung melalui aplikasi WhatsApp di HP berada di luar histori Portal bila event fromMe tidak diterima oleh worker.'
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[-] /api/admin/handovers/[id]/messages GET:', error?.message || error);
    return jsonError('Gagal memuat histori percakapan.', 503);
  }
}

export async function POST(req, context) {
  const auth = await requireAdminPermission(req, 'handover.manage');
  if (!auth.authorized) return auth.response;
  const { id } = await context.params;
  if (!UUID.test(String(id || ''))) return jsonError('ID handover tidak valid.', 400);

  const body = await req.json().catch(() => null);
  const note = typeof body?.body_text === 'string' ? body.body_text.trim() : '';
  if (note.length < 1 || note.length > 3000) return jsonError('Catatan internal wajib 1–3000 karakter.', 422);

  try {
    const supabase = getSupabaseAdmin();
    const { data: episode, error: episodeError } = await supabase
      .from('kdj_handover_sessions')
      .select('id, pendaftar_id, phone_local')
      .eq('id', id)
      .maybeSingle();
    if (episodeError) throw episodeError;
    if (!episode) return jsonError('Episode handover tidak ditemukan.', 404);

    const { data, error } = await supabase.rpc('kdj_record_conversation_message', {
      p_pendaftar_id: episode.pendaftar_id,
      p_handover_session_id: episode.id,
      p_phone_local: episode.phone_local,
      p_direction: 'INTERNAL_NOTE',
      p_sender_role: 'ADMIN',
      p_sender_admin_id: auth.admin.id,
      p_provider_message_id: null,
      p_body_text: note,
      p_message_type: 'NOTE',
      p_delivery_status: 'NOT_APPLICABLE'
    });
    if (error) throw error;
    return NextResponse.json({ success: true, message: data, note: 'Catatan internal Portal tersimpan; tidak ada pesan WhatsApp yang dikirim.' });
  } catch (error) {
    if (error?.code === '42501') return jsonError('Role Admin tidak berwenang menambahkan catatan.', 403);
    console.error('[-] /api/admin/handovers/[id]/messages POST:', error?.message || error);
    return jsonError('Catatan internal gagal disimpan.', 503);
  }
}
