import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const TEMPLATE_NAME = /^[a-z0-9_]{1,120}$/;
const PHONE_NUMBER_ID = /^[0-9]{5,30}$/;
const LANGUAGE = /^[a-z]{2}(_[A-Z]{2})?$/;

function maskPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length < 8) return '***';
  return digits.slice(0, 4) + '*'.repeat(Math.max(2, digits.length - 7)) + digits.slice(-3);
}

function asText(value, max = 500) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export async function GET(req) {
  const auth = await requireAdminSession(req);
  if (!auth.authorized) return auth.response;
  if (auth.admin.role !== 'Super Admin') {
    return NextResponse.json({ success: false, message: 'Data FU hanya dapat diakses Super Admin.' }, { status: 403 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const [gateResult, jobsResult, profilesResult, qualificationResult, heartbeatResult, replyEventsResult, gateEventsResult] = await Promise.all([
      supabase.from('kdj_followup_delivery_gate')
        .select('delivery_enabled, compliance_status, approved_channel, approved_at, review_reference, approved_phone_number_id, approved_templates, approved_template_language')
        .eq('id', 1).maybeSingle(),
      supabase.from('kdj_followup_jobs')
        .select('id, phone_local, step, due_at, status, held_reason, attempt_count, stop_reason, created_at, sent_at, last_error, provider_message_id')
        .order('due_at', { ascending: true }).limit(150),
      supabase.from('kdj_followup_profiles')
        .select('profile_id, phone_local, consent_granted, consent_text_version, opted_out_at, last_inbound_at, sequence_status, stop_reason, admin_stopped_at, admin_stop_reason')
        .order('updated_at', { ascending: false }).limit(500),
      supabase.from('kdj_lead_qualifications')
        .select('phone_local, recommendation_category, recommendation_operational_status, qualification_status, confirmed_category, confirmed_operational_status')
        .limit(500),
      supabase.from('kdj_system_heartbeats')
        .select('status, observed_at, instance_id, details')
        .eq('component', 'followup_cloud_api')
        .order('observed_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('kdj_followup_cloud_reply_events')
        .select('id, phone_local, message_preview, is_opt_out, received_at')
        .order('received_at', { ascending: false }).limit(50),
      supabase.from('kdj_followup_delivery_gate_events')
        .select('id, action, reason, created_at, actor_admin_id')
        .order('created_at', { ascending: false }).limit(20)
    ]);

    for (const result of [gateResult, jobsResult, profilesResult, qualificationResult, heartbeatResult, replyEventsResult, gateEventsResult]) {
      if (result.error) throw result.error;
    }

    const gate = gateResult.data || { delivery_enabled: false, compliance_status: 'BLOCKED' };
    const jobs = jobsResult.data || [];
    const profiles = profilesResult.data || [];
    const qualificationByPhone = new Map((qualificationResult.data || []).map((row) => [row.phone_local, row]));
    const heartbeat = heartbeatResult.data;
    const workerHeartbeatFresh = Boolean(
      heartbeat?.status === 'OK'
      && Date.now() - new Date(heartbeat.observed_at).getTime() <= 90_000
    );
    const workerConfigReady = Boolean(
      heartbeat?.details?.provider === 'WHATSAPP_CLOUD_API'
      && heartbeat?.details?.templates_configured === true
      && heartbeat?.details?.webhook_configured === true
      && PHONE_NUMBER_ID.test(String(heartbeat?.details?.phone_number_id || ''))
      && TEMPLATE_NAME.test(String(heartbeat?.details?.template_h1 || ''))
      && TEMPLATE_NAME.test(String(heartbeat?.details?.template_h3 || ''))
      && TEMPLATE_NAME.test(String(heartbeat?.details?.template_h7 || ''))
      && LANGUAGE.test(String(heartbeat?.details?.template_language || ''))
    );
    const workerApprovalMatches = gate.delivery_enabled !== true || (
      heartbeat?.details?.phone_number_id === gate.approved_phone_number_id
      && heartbeat?.details?.template_h1 === gate.approved_templates?.H1
      && heartbeat?.details?.template_h3 === gate.approved_templates?.H3
      && heartbeat?.details?.template_h7 === gate.approved_templates?.H7
      && heartbeat?.details?.template_language === gate.approved_template_language
    );
    const workerReady = workerHeartbeatFresh && workerConfigReady && workerApprovalMatches;
    const dispatchEnabled = gate.delivery_enabled === true
      && gate.compliance_status === 'APPROVED'
      && gate.approved_channel === 'WHATSAPP_CLOUD_API'
      && workerReady;
    const counts = Object.fromEntries(
      ['HELD_COMPLIANCE', 'SCHEDULED', 'PROCESSING', 'SENT', 'FAILED', 'UNKNOWN', 'CANCELLED']
        .map((status) => [status, jobs.filter((job) => job.status === status).length])
    );

    return NextResponse.json({
      success: true,
      gate,
      worker: {
        ready: workerReady,
        status: heartbeat?.status || 'UNKNOWN',
        observed_at: heartbeat?.observed_at || null,
        instance_id: heartbeat?.instance_id || null
      },
      summary: {
        profiles: profiles.length,
        consented: profiles.filter((profile) => profile.consent_granted && ['KDJ-WA-FU-2.0', 'KDJ-WA-FU-3.0'].includes(profile.consent_text_version) && !profile.opted_out_at).length,
        opted_out: profiles.filter((profile) => Boolean(profile.opted_out_at)).length,
        jobs: jobs.length,
        jobs_by_status: counts
      },
      jobs: jobs.map((job) => ({
        ...job,
        phone_masked: maskPhone(job.phone_local),
        phone_local: undefined
      })),
      profiles: profiles.slice(0, 100).map((profile) => ({
        profile_id: profile.profile_id,
        phone_masked: maskPhone(profile.phone_local),
        consent_granted: profile.consent_granted && ['KDJ-WA-FU-2.0', 'KDJ-WA-FU-3.0'].includes(profile.consent_text_version),
        consent_text_version: profile.consent_text_version,
        opted_out: Boolean(profile.opted_out_at),
        last_inbound_at: profile.last_inbound_at,
        sequence_status: profile.sequence_status,
        stop_reason: profile.stop_reason,
        admin_stopped_at: profile.admin_stopped_at,
        admin_stop_reason: profile.admin_stop_reason,
        qualification: (() => {
          const q = qualificationByPhone.get(profile.phone_local);
          return q ? {
            recommendation_category: q.recommendation_category,
            recommendation_operational_status: q.recommendation_operational_status,
            qualification_status: q.qualification_status,
            confirmed_category: q.confirmed_category,
            confirmed_operational_status: q.confirmed_operational_status
          } : null;
        })()
      })),
      reply_events: (replyEventsResult.data || []).map((event) => ({
        id: event.id,
        phone_local: event.phone_local,
        phone_masked: maskPhone(event.phone_local),
        wa_link: 'https://wa.me/' + (event.phone_local.startsWith('08') ? '62' + event.phone_local.slice(1) : event.phone_local),
        message_preview: event.message_preview,
        is_opt_out: event.is_opt_out,
        received_at: event.received_at
      })),
      gate_events: gateEventsResult.data || [],
      dispatch_enabled: dispatchEnabled,
      note: dispatchEnabled
        ? 'Worker Cloud API sehat dan release gate disetujui. Pengiriman tetap mengikuti consent v2, template Meta yang disetujui, dan eligibility database.'
        : 'Pengiriman otomatis belum aktif penuh. Dibutuhkan worker Cloud API sehat, persetujuan gate Super Admin, dan template Meta yang disetujui.'
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[-] /api/admin/followups GET:', error?.message || error);
    return NextResponse.json({ success: false, message: 'Gagal memuat Follow Up. Pastikan migration FU sudah diterapkan.' }, { status: 503 });
  }
}

export async function POST(req) {
  const auth = await requireAdminSession(req);
  if (!auth.authorized) return auth.response;
  if (auth.admin.role !== 'Super Admin') {
    return NextResponse.json({ success: false, message: 'Kontrol FU hanya dapat dilakukan Super Admin.' }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ success: false, message: 'Payload kontrol FU tidak valid.' }, { status: 400 });
  }

  try {
    const supabase = getSupabaseAdmin();

    if (body.action === 'GATE_APPROVE' || body.action === 'GATE_BLOCK') {
      const reason = asText(body.reason, 500);
      if (reason.length < 5) {
        return NextResponse.json({ success: false, message: 'Alasan perubahan gate minimal 5 karakter.' }, { status: 422 });
      }

      const enable = body.action === 'GATE_APPROVE';
      if (enable) {
        const phoneNumberId = asText(body.phone_number_id, 30);
        const templateH1 = asText(body.template_h1, 120);
        const templateH3 = asText(body.template_h3, 120);
        const templateH7 = asText(body.template_h7, 120);
        const language = asText(body.template_language, 20);
        const reviewReference = asText(body.review_reference, 300);

        if (
          body.confirmation !== true
          || !PHONE_NUMBER_ID.test(phoneNumberId)
          || !TEMPLATE_NAME.test(templateH1)
          || !TEMPLATE_NAME.test(templateH3)
          || !TEMPLATE_NAME.test(templateH7)
          || !LANGUAGE.test(language)
          || reviewReference.length < 8
        ) {
          return NextResponse.json({ success: false, message: 'Nomor Cloud API, tiga template yang sudah disetujui Meta, bahasa, referensi approval, dan konfirmasi wajib valid.' }, { status: 422 });
        }

        const { data, error } = await supabase.rpc('kdj_admin_set_followup_delivery_gate', {
          p_actor_admin_id: auth.admin.id,
          p_enable: true,
          p_phone_number_id: phoneNumberId,
          p_templates: { H1: templateH1, H3: templateH3, H7: templateH7 },
          p_template_language: language,
          p_review_reference: reviewReference,
          p_reason: reason
        });
        if (error) {
          if (error.code === '42501') return NextResponse.json({ success: false, message: 'Role Admin tidak berwenang.' }, { status: 403 });
          if (error.message?.includes('FOLLOWUP_GATE_APPROVAL_DETAILS_REQUIRED')) {
            return NextResponse.json({ success: false, message: 'Worker Cloud API belum melaporkan heartbeat sehat atau detail approval belum valid.' }, { status: 409 });
          }
          throw error;
        }
        return NextResponse.json({ success: true, result: data, message: 'Release gate FU Cloud API disetujui dan dibuka.' });
      }

      const { data, error } = await supabase.rpc('kdj_admin_set_followup_delivery_gate', {
        p_actor_admin_id: auth.admin.id,
        p_enable: false,
        p_reason: reason
      });
      if (error) throw error;
      return NextResponse.json({ success: true, result: data, message: 'Release gate FU diblokir. Sequence aktif dan job tertunda dihentikan.' });
    }

    const profileId = String(body.profile_id || '');
    const reason = asText(body.reason, 1000);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(profileId)) {
      return NextResponse.json({ success: false, message: 'ID profil FU tidak valid.' }, { status: 400 });
    }
    if (reason.length < 5) {
      return NextResponse.json({ success: false, message: 'Alasan penghentian wajib 5–1000 karakter.' }, { status: 422 });
    }

    const { data, error } = await supabase.rpc('kdj_admin_stop_followup', {
      p_profile_id: profileId,
      p_actor_admin_id: auth.admin.id,
      p_reason: reason
    });
    if (error) {
      if (error.code === 'P0002' || error.message?.includes('FOLLOWUP_PROFILE_NOT_FOUND')) {
        return NextResponse.json({ success: false, message: 'Profil FU tidak ditemukan.' }, { status: 404 });
      }
      throw error;
    }
    return NextResponse.json({ success: true, result: data, message: 'Sequence FU berhasil dihentikan oleh Super Admin.' });
  } catch (error) {
    console.error('[-] /api/admin/followups POST:', error?.message || error);
    return NextResponse.json({ success: false, message: 'Perubahan Follow Up gagal disimpan.' }, { status: 503 });
  }
}
