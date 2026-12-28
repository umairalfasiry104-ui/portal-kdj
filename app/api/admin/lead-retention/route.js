import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONFIRMATION_PHRASE = 'HAPUS DATA';
const STORAGE_BATCH_LIMIT = 100;

function fail(message, status = 400, code = 'INVALID_LEAD_RETENTION_REQUEST') {
  return NextResponse.json({ success: false, code, message }, { status });
}

function maskPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length < 8) return '***';
  return digits.slice(0, 4) + '*'.repeat(Math.max(2, digits.length - 7)) + digits.slice(-3);
}

async function authorize(req) {
  const auth = await requireAdminSession(req);
  if (!auth.authorized) return { ok: false, response: auth.response };
  if (auth.admin?.role !== 'Super Admin' || auth.admin?.is_active === false) {
    return { ok: false, response: fail('Fitur retensi dan penghapusan data hanya dapat digunakan Super Admin aktif.', 403, 'LEAD_RETENTION_FORBIDDEN') };
  }
  return { ok: true, admin: auth.admin };
}

function mapRpcError(error) {
  const message = String(error?.message || '');
  if (error?.code === '42501' || message.includes('LEAD_RETENTION_FORBIDDEN')) {
    return fail('Aksi ditolak oleh otorisasi Super Admin.', 403, 'LEAD_RETENTION_FORBIDDEN');
  }
  if (error?.code === 'P0002' || message.includes('NOT_FOUND') || message.includes('NOT_APPROVABLE') || message.includes('NOT_EXECUTABLE')) {
    return fail('Batch atau item retensi tidak ditemukan, kedaluwarsa, atau statusnya tidak lagi sesuai. Refresh preview sebelum melanjutkan.', 409, 'LEAD_RETENTION_STALE');
  }
  if (error?.code === '55000' || message.includes('APPROVED_BATCH_EXISTS')) {
    return fail('Masih ada batch yang sudah disetujui. Selesaikan atau biarkan kedaluwarsa sebelum membuat preview baru.', 409, 'LEAD_RETENTION_APPROVED_BATCH_EXISTS');
  }
  if (error?.code === '22023') {
    return fail('Permintaan retensi tidak valid atau tidak memiliki kandidat yang dapat diproses.', 422, 'LEAD_RETENTION_VALIDATION_FAILED');
  }
  return null;
}

async function readBatchSnapshot(supabase, batchId, offset = 0, pageSize = 200) {
  const { data: batch, error: batchError } = await supabase
    .from('kdj_lead_retention_batches')
    .select('id,status,retention_months,cutoff_at,total_items,eligible_items,blocked_items,preview_summary,created_by_type,created_at,approved_at,approval_reason,executed_at,execution_reason,execution_summary')
    .eq('id', batchId)
    .maybeSingle();
  if (batchError) throw batchError;
  if (!batch) return null;

  const { data: items, error: itemError, count: itemsCount } = await supabase
    .from('kdj_lead_retention_batch_items')
    .select('id,entity_type,pendaftar_id,profile_id,last_activity_at,status,block_reason,created_at', { count: 'exact' })
    .eq('batch_id', batchId)
    .order('last_activity_at', { ascending: true })
    .range(offset, offset + pageSize - 1);
  if (itemError) throw itemError;

  const pendaftarIds = [...new Set((items || []).map((item) => item.pendaftar_id).filter(Boolean))];
  const profileIds = [...new Set((items || []).map((item) => item.profile_id).filter(Boolean))];
  const statuses = ['ELIGIBLE', 'BLOCKED', 'DELETED', 'STALE'];
  const [pendaftarResult, profilesResult, storageResult, logResult, ...statusResults] = await Promise.all([
    pendaftarIds.length
      ? supabase.from('pendaftar').select('id,no_wa,phone').in('id', pendaftarIds)
      : Promise.resolve({ data: [], error: null }),
    profileIds.length
      ? supabase.from('kdj_followup_profiles').select('profile_id,phone_local,opted_out_at').in('profile_id', profileIds)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('kdj_lead_retention_storage_queue').select('id,status').eq('batch_id', batchId),
    supabase.from('kdj_lead_retention_deletion_log')
      .select('id,source_entity_type,source_ref_hash,retained_as_suppression,deleted_tables,storage_objects_queued,deleted_at')
      .eq('batch_id', batchId).order('deleted_at', { ascending: false }).limit(100),
    ...statuses.map((status) => supabase
      .from('kdj_lead_retention_batch_items')
      .select('id', { count: 'exact', head: true })
      .eq('batch_id', batchId)
      .eq('status', status))
  ]);
  if (pendaftarResult.error) throw pendaftarResult.error;
  if (profilesResult.error) throw profilesResult.error;
  if (storageResult.error) throw storageResult.error;
  if (logResult.error) throw logResult.error;
  for (const statusResult of statusResults) {
    if (statusResult.error) throw statusResult.error;
  }

  const statusCounts = Object.fromEntries(statuses.map((status, index) => [
    status.toLowerCase(),
    statusResults[index].count || 0
  ]));
  const pendaftarById = new Map((pendaftarResult.data || []).map((row) => [row.id, row]));
  const profileById = new Map((profilesResult.data || []).map((row) => [row.profile_id, row]));
  const storageRows = storageResult.data || [];

  return {
    batch,
    items_count: itemsCount || 0,
    items_offset: offset,
    status_counts: statusCounts,
    items_page_size: pageSize,
    items: (items || []).map((item) => {
      const pendaftar = item.pendaftar_id ? pendaftarById.get(item.pendaftar_id) : null;
      const profile = item.profile_id ? profileById.get(item.profile_id) : null;
      return {
        id: item.id,
        entity_type: item.entity_type,
        last_activity_at: item.last_activity_at,
        status: item.status,
        block_reason: item.block_reason,
        phone_masked: maskPhone(profile?.phone_local || pendaftar?.no_wa || pendaftar?.phone),
        opt_out: Boolean(profile?.opted_out_at)
      };
    }),
    storage: {
      pending: storageRows.filter((row) => row.status === 'PENDING').length,
      failed: storageRows.filter((row) => row.status === 'FAILED').length,
      done: storageRows.filter((row) => row.status === 'DONE').length
    },
    deletion_logs: logResult.data || []
  };
}

async function processStorageQueue(supabase, actorAdminId, batchId) {
  const { data: queue, error: queueError } = await supabase
    .from('kdj_lead_retention_storage_queue')
    .select('id,bucket_id,object_path')
    .eq('batch_id', batchId)
    .in('status', ['PENDING', 'FAILED'])
    .not('object_path', 'is', null)
    .order('created_at', { ascending: true })
    .limit(STORAGE_BATCH_LIMIT);
  if (queueError) throw queueError;

  const groups = new Map();
  for (const entry of queue || []) {
    const group = groups.get(entry.bucket_id) || [];
    group.push(entry);
    groups.set(entry.bucket_id, group);
  }

  let completed = 0;
  let failed = 0;
  for (const [bucketId, entries] of groups.entries()) {
    const { error: storageError } = await supabase.storage
      .from(bucketId)
      .remove(entries.map((entry) => entry.object_path));

    const { data: recorded, error: recordError } = await supabase.rpc('kdj_admin_record_lead_retention_storage_result', {
      p_actor_admin_id: actorAdminId,
      p_queue_ids: entries.map((entry) => entry.id),
      p_success: !storageError,
      p_error_code: storageError ? 'STORAGE_DELETE_FAILED' : null
    });
    if (recordError) throw recordError;
    const updated = Number(recorded?.updated || 0);
    if (storageError) failed += updated;
    else completed += updated;
  }

  const { data: remaining, error: remainingError } = await supabase
    .from('kdj_lead_retention_storage_queue')
    .select('id,status')
    .eq('batch_id', batchId)
    .in('status', ['PENDING', 'FAILED']);
  if (remainingError) throw remainingError;

  return {
    attempted: (queue || []).length,
    completed,
    failed,
    remaining: (remaining || []).length,
    limit_reached: (queue || []).length === STORAGE_BATCH_LIMIT
  };
}

export async function GET(req) {
  const auth = await authorize(req);
  if (!auth.ok) return auth.response;

  try {
    const supabase = getSupabaseAdmin();
    const { searchParams } = new URL(req.url);
    const requestedBatchId = searchParams.get('batch_id');
    const offset = Number(searchParams.get('offset') || 0);
    if (requestedBatchId && !UUID.test(requestedBatchId)) {
      return fail('ID batch retensi tidak valid.', 400, 'INVALID_BATCH_ID');
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 50000) {
      return fail('Posisi halaman retensi tidak valid.', 400, 'INVALID_RETENTION_OFFSET');
    }

    const { data: batches, error } = await supabase
      .from('kdj_lead_retention_batches')
      .select('id,status,retention_months,cutoff_at,total_items,eligible_items,blocked_items,preview_summary,created_by_type,created_at,approved_at,executed_at')
      .order('created_at', { ascending: false })
      .limit(10);
    if (error) throw error;

    const selectedBatchId = requestedBatchId || batches?.[0]?.id || null;
    const snapshot = selectedBatchId ? await readBatchSnapshot(supabase, selectedBatchId, offset, 200) : null;
    return NextResponse.json({ success: true, batches: batches || [], snapshot }, {
      headers: { 'Cache-Control': 'no-store' }
    });
  } catch (error) {
    console.error('[-] /api/admin/lead-retention GET:', error?.message || error);
    return fail('Data retensi lead gagal dimuat.', 503, 'LEAD_RETENTION_READ_FAILED');
  }
}

export async function POST(req) {
  const auth = await authorize(req);
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return fail('Payload tindakan retensi tidak valid.');
  }

  const action = String(body.action || '').trim().toUpperCase();
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  const batchId = body.batch_id == null ? null : String(body.batch_id);
  const itemId = body.batch_item_id == null ? null : String(body.batch_item_id);

  if (!['REFRESH', 'APPROVE', 'EXECUTE', 'HOLD', 'RELEASE_HOLD', 'RETRY_STORAGE'].includes(action)) {
    return fail('Aksi retensi tidak dikenal.');
  }
  if (reason.length < 5 || reason.length > 500) {
    return fail('Alasan tindakan wajib 5–500 karakter.', 422, 'INVALID_RETENTION_REASON');
  }
  if (['APPROVE', 'EXECUTE', 'RETRY_STORAGE'].includes(action) && (!batchId || !UUID.test(batchId))) {
    return fail('ID batch retensi tidak valid.', 400, 'INVALID_BATCH_ID');
  }
  if (['HOLD', 'RELEASE_HOLD'].includes(action) && (!itemId || !UUID.test(itemId))) {
    return fail('ID item retensi tidak valid.', 400, 'INVALID_BATCH_ITEM_ID');
  }
  if (action === 'EXECUTE' && body.confirmation !== CONFIRMATION_PHRASE) {
    return fail('Ketik "HAPUS DATA" untuk mengonfirmasi eksekusi penghapusan.', 422, 'RETENTION_EXECUTION_CONFIRMATION_REQUIRED');
  }

  const supabase = getSupabaseAdmin();
  try {
    let rpcName;
    let rpcArgs;
    if (action === 'REFRESH') {
      rpcName = 'kdj_admin_refresh_lead_retention_batch';
      rpcArgs = { p_actor_admin_id: auth.admin.id, p_reason: reason };
    } else if (action === 'APPROVE') {
      rpcName = 'kdj_admin_approve_lead_retention_batch';
      rpcArgs = { p_actor_admin_id: auth.admin.id, p_batch_id: batchId, p_reason: reason };
    } else if (action === 'EXECUTE') {
      rpcName = 'kdj_admin_execute_lead_retention_batch';
      rpcArgs = { p_actor_admin_id: auth.admin.id, p_batch_id: batchId, p_reason: reason };
    } else if (action === 'HOLD' || action === 'RELEASE_HOLD') {
      rpcName = 'kdj_admin_set_lead_retention_hold';
      rpcArgs = {
        p_actor_admin_id: auth.admin.id,
        p_batch_item_id: itemId,
        p_hold: action === 'HOLD',
        p_reason: reason
      };
    } else {
      const storage = await processStorageQueue(supabase, auth.admin.id, batchId);
      return NextResponse.json({ success: true, action, storage });
    }

    const { data, error } = await supabase.rpc(rpcName, rpcArgs);
    if (error) {
      const mapped = mapRpcError(error);
      if (mapped) return mapped;
      throw error;
    }

    let storage = null;
    if (action === 'EXECUTE') {
      storage = await processStorageQueue(supabase, auth.admin.id, batchId);
    }

    return NextResponse.json({
      success: true,
      action,
      result: data,
      storage,
      message: action === 'EXECUTE'
        ? 'Data lead yang memenuhi syarat telah diproses. Periksa status pembersihan Storage sebelum menyatakan seluruh penghapusan selesai.'
        : 'Tindakan retensi berhasil diproses.'
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[-] /api/admin/lead-retention POST:', error?.message || error);
    return fail('Tindakan retensi gagal diproses. Periksa status batch sebelum mencoba ulang.', 503, 'LEAD_RETENTION_ACTION_FAILED');
  }
}
