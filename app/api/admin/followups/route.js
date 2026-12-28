import { NextResponse } from 'next/server';
import { callWaBotApi, getSupabaseAdmin, requireAdminSession } from '@/lib/security';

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

function jakartaBusinessDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

export async function GET(req) {
  const auth = await requireAdminSession(req);
  if (!auth.authorized) return auth.response;
  if (auth.admin.role !== 'Super Admin') {
    return NextResponse.json({ success: false, message: 'Data FU hanya dapat diakses Super Admin.' }, { status: 403 });
  }

  try {
    const supabase = getSupabaseAdmin();
    const businessDate = jakartaBusinessDate();
    const [gateResult, jobsResult, profilesResult, qualificationResult, heartbeatResult, replyEventsResult, gateEventsResult, wwebGateResult, dailyCounterResult, holidaysResult] = await Promise.all([
      supabase.from('kdj_followup_delivery_gate')
        .select('delivery_enabled, compliance_status, approved_channel, approved_at, review_reference, approved_phone_number_id, approved_templates, approved_template_language')
        .eq('id', 1).maybeSingle(),
      supabase.from('kdj_followup_jobs')
        .select('id, phone_local, step, due_at, status, held_reason, attempt_count, stop_reason, created_at, sent_at, last_error, last_error_code, last_error_message, provider_message_id, dispatch_lane, send_started_at, reconciled_by_admin_id, reconciled_at, reconcile_note')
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
        .order('created_at', { ascending: false }).limit(20),
      supabase.from('kdj_followup_wweb_gate')
        .select('delivery_enabled, daily_fu_limit, daily_total_outbound_limit, min_delay_seconds, max_delay_seconds, consecutive_failures, circuit_breaker_threshold, circuit_breaker_tripped_at, circuit_breaker_reason, updated_at')
        .eq('id', 1).maybeSingle(),
      supabase.from('kdj_outbound_daily_counters')
        .select('business_date, fu_campaign_sent, scheduled_outbound_sent, fu_campaign_reserved, scheduled_outbound_reserved, updated_at')
        .eq('business_date', businessDate).maybeSingle(),
      supabase.from('kdj_holiday_calendar')
        .select('holiday_date, label, is_active, created_at, updated_at')
        .order('holiday_date', { ascending: true }).limit(250)
    ]);

    for (const result of [gateResult, jobsResult, profilesResult, qualificationResult, heartbeatResult, replyEventsResult, gateEventsResult, wwebGateResult, dailyCounterResult, holidaysResult]) {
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
      wweb: {
        gate: wwebGateResult.data || { delivery_enabled: false, daily_fu_limit: 15, daily_total_outbound_limit: 60, min_delay_seconds: 15, max_delay_seconds: 60, consecutive_failures: 0, circuit_breaker_threshold: 3, circuit_breaker_tripped_at: null },
        counters: dailyCounterResult.data || { business_date: businessDate, fu_campaign_sent: 0, scheduled_outbound_sent: 0, fu_campaign_reserved: 0, scheduled_outbound_reserved: 0 },
        business_date: businessDate,
        holidays: holidaysResult.data || []
      },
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
        : 'Cloud API tetap terpisah dan tidak diaktifkan oleh konfigurasi WWeb. Gate WWeb juga memerlukan flag worker Bot dan persetujuan manual Super Admin.'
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

    if (body.action === 'WWEB_GATE_UPDATE') {
      const reason = asText(body.reason, 500);
      const enabled = body.delivery_enabled === true;
      const dailyLimit = Number(body.daily_fu_limit);
      const resetCircuitBreaker = body.reset_circuit_breaker === true;
      if (reason.length < 3 || !Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 30) {
        return NextResponse.json({ success: false, message: 'Alasan wajib minimal 3 karakter dan batas harian FU harus 1–30.' }, { status: 422 });
      }
      const { data, error } = await supabase.rpc('kdj_admin_update_followup_wweb_gate', {
        p_actor_admin_id: auth.admin.id,
        p_delivery_enabled: enabled,
        p_daily_fu_limit: dailyLimit,
        p_reset_circuit_breaker: resetCircuitBreaker,
        p_reason: reason
      });
      if (error) {
        if (error.code === '42501') return NextResponse.json({ success: false, message: 'Hanya Super Admin yang dapat mengubah gate WWeb.' }, { status: 403 });
        if (error.message?.includes('CIRCUIT_BREAKER_RESET_REQUIRED') || error.message?.includes('INVALID_WWEB_GATE_UPDATE')) {
          return NextResponse.json({ success: false, message: 'Circuit breaker masih aktif. Reset wajib disertai alasan sebelum gate dapat dibuka.' }, { status: 409 });
        }
        throw error;
      }
      return NextResponse.json({ success: true, result: data, message: enabled ? 'Gate WWeb diaktifkan. Worker tetap mensyaratkan flag lingkungan Bot.' : 'Gate WWeb dinonaktifkan.' });
    }

    if (body.action === 'HOLIDAY_UPSERT' || body.action === 'HOLIDAY_DELETE') {
      const holidayDate = asText(body.holiday_date, 10);
      const label = asText(body.label, 160);
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(holidayDate) || (body.action === 'HOLIDAY_UPSERT' && !label)) {
        return NextResponse.json({ success: false, message: 'Tanggal libur harus YYYY-MM-DD dan label wajib diisi.' }, { status: 422 });
      }
      const { data, error } = await supabase.rpc('kdj_admin_upsert_holiday_calendar', {
        p_actor_admin_id: auth.admin.id,
        p_action: body.action === 'HOLIDAY_DELETE' ? 'DELETE' : 'UPSERT',
        p_holiday_date: holidayDate,
        p_label: body.action === 'HOLIDAY_UPSERT' ? label : null,
        p_is_active: body.is_active !== false
      });
      if (error) {
        if (error.code === '42501') return NextResponse.json({ success: false, message: 'Hanya Super Admin yang dapat mengelola kalender libur.' }, { status: 403 });
        throw error;
      }
      return NextResponse.json({ success: true, result: data, message: body.action === 'HOLIDAY_DELETE' ? 'Hari libur dihapus.' : 'Hari libur disimpan.' });
    }

    if (body.action === 'MANUAL_SEND') {
      const jobId = String(body.job_id || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)) {
        return NextResponse.json({ success: false, message: 'ID job Follow Up tidak valid.' }, { status: 400 });
      }
      const { data, error } = await supabase.rpc('kdj_admin_followup_manual_send', {
        p_job_id: jobId,
        p_actor_admin_id: auth.admin.id
      });
      if (error) {
        if (error.code === '42501') return NextResponse.json({ success: false, message: 'Hanya Super Admin yang dapat mengirim manual.' }, { status: 403 });
        throw error;
      }
      if (data?.success !== true || !data?.job) {
        return NextResponse.json({ success: false, result: data, message: 'Job tidak eligible, gate tertutup, atau kuota harian penuh.' }, { status: 409 });
      }
      try {
        const botResult = await callWaBotApi(
          '/process-followup-wweb-manual',
          { job: data.job },
          { timeoutMs: 75_000, retryOnNetworkError: false, idempotencyKey: 'followup-manual:' + jobId + ':' + data.job.claim_token }
        );
        if (botResult.ok && botResult.data?.success === true) {
          return NextResponse.json({ success: true, result: botResult.data, message: 'Follow Up manual berhasil dikirim.' });
        }
        return NextResponse.json({ success: false, pending_reconciliation: true, result: botResult.data, message: 'Hasil pengiriman belum dapat dikonfirmasi. Jangan kirim ulang; periksa status job.' }, { status: 202 });
      } catch (botError) {
        console.error('[-] Manual follow-up send request outcome is uncertain:', botError?.message || botError);
        return NextResponse.json({ success: false, pending_reconciliation: true, message: 'Koneksi Bot terputus setelah job direservasi. Jangan kirim ulang; tunggu rekonsiliasi lease.' }, { status: 202 });
      }
    }

    if (body.action === 'RECONCILE_JOB') {
      const jobId = String(body.job_id || '');
      const action = asText(body.reconcile_action, 40);
      const reason = asText(body.reason, 1000);
      const providerMessageId = asText(body.provider_message_id, 240);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)
          || !['MARK_SENT', 'MARK_FAILED_RETRYABLE', 'CANCEL_SEQUENCE'].includes(action)
          || reason.length < 3
          || (action === 'MARK_SENT' && !providerMessageId)) {
        return NextResponse.json({ success: false, message: 'ID job, aksi, alasan (minimal 3 karakter), dan provider ID untuk MARK_SENT wajib valid.' }, { status: 422 });
      }
      const { data, error } = await supabase.rpc('kdj_admin_reconcile_followup_job', {
        p_job_id: jobId,
        p_actor_admin_id: auth.admin.id,
        p_action: action,
        p_reason: reason,
        p_provider_message_id: action === 'MARK_SENT' ? providerMessageId : null
      });
      if (error) {
        if (error.code === '42501') return NextResponse.json({ success: false, message: 'Hanya Super Admin yang dapat merekonsiliasi job.' }, { status: 403 });
        throw error;
      }
      if (data?.success !== true) return NextResponse.json({ success: false, result: data, message: 'Job tidak lagi berstatus UNKNOWN.' }, { status: 409 });
      return NextResponse.json({ success: true, result: data, message: 'Rekonsiliasi Follow Up tersimpan.' });
    }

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
