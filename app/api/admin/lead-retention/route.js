import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONFIRMATION_PHRASE = 'HAPUS DATA';
const STORAGE_BATCH_LIMIT = 100;

function fail(message, status = 400, code = 'INVALID_LEAD_RETENTION_REQUEST') {
  return NextResponse.json({ success: false, code, message }, { status });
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

async function readBatchSnapshot(supabase, actorAdminId, batchId, offset = 0, pageSize = 200) {
  const { data, error } = await supabase.rpc('kdj_admin_get_lead_retention_batch_snapshot', {
    p_actor_admin_id: actorAdminId,
    p_batch_id: batchId,
    p_offset: offset,
    p_page_size: pageSize
  });
  if (error) throw error;
  return data || null;
}

async function processStorageQueue(supabase, actorAdminId, batchId) {
  const { data: queue, error: queueError } = await supabase.rpc('kdj_admin_get_lead_retention_storage_queue', {
    p_actor_admin_id: actorAdminId,
    p_batch_id: batchId,
    p_limit: STORAGE_BATCH_LIMIT
  });
  if (queueError) throw queueError;

  const entries = Array.isArray(queue) ? queue : [];
  const groups = new Map();
  for (const entry of entries) {
    const group = groups.get(entry.bucket_id) || [];
    group.push(entry);
    groups.set(entry.bucket_id, group);
  }

  let completed = 0;
  let failed = 0;
  for (const [bucketId, bucketEntries] of groups.entries()) {
    const { error: storageError } = await supabase.storage
      .from(bucketId)
      .remove(bucketEntries.map((entry) => entry.object_path));

    const { data: recorded, error: recordError } = await supabase.rpc('kdj_admin_record_lead_retention_storage_result', {
      p_actor_admin_id: actorAdminId,
      p_queue_ids: bucketEntries.map((entry) => entry.id),
      p_success: !storageError,
      p_error_code: storageError ? 'STORAGE_DELETE_FAILED' : null
    });
    if (recordError) throw recordError;

    const updated = Number(recorded?.updated || 0);
    if (storageError) failed += updated;
    else completed += updated;
  }

  const { data: counts, error: countsError } = await supabase.rpc('kdj_admin_get_lead_retention_storage_counts', {
    p_actor_admin_id: actorAdminId,
    p_batch_id: batchId
  });
  if (countsError) throw countsError;

  const remaining = Number(counts?.pending || 0) + Number(counts?.failed || 0);
  return {
    attempted: entries.length,
    completed,
    failed,
    remaining,
    limit_reached: entries.length === STORAGE_BATCH_LIMIT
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

    const { data, error } = await supabase.rpc('kdj_admin_get_lead_retention_batches', {
      p_actor_admin_id: auth.admin.id
    });
    if (error) {
      const mapped = mapRpcError(error);
      if (mapped) return mapped;
      throw error;
    }

    const batches = Array.isArray(data?.batches) ? data.batches : [];
    const selectedBatchId = requestedBatchId || batches?.[0]?.id || null;
    const snapshot = selectedBatchId
      ? await readBatchSnapshot(supabase, auth.admin.id, selectedBatchId, offset, 200)
      : null;

    return NextResponse.json({ success: true, batches, snapshot }, {
      headers: { 'Cache-Control': 'no-store' }
    });
  } catch (error) {
    const mapped = mapRpcError(error);
    if (mapped) return mapped;
    console.error('[-] /api/admin/lead-retention GET failed.');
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
    return fail('Alasan tindakan wajib 5?500 karakter.', 422, 'INVALID_RETENTION_REASON');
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
      return NextResponse.json({ success: true, action, storage }, {
        headers: { 'Cache-Control': 'no-store' }
      });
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
    const mapped = mapRpcError(error);
    if (mapped) return mapped;
    console.error('[-] /api/admin/lead-retention POST failed.');
    return fail('Tindakan retensi gagal diproses. Periksa status batch sebelum mencoba ulang.', 503, 'LEAD_RETENTION_ACTION_FAILED');
  }
}
