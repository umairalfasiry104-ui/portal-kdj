import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminPermission } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_PATTERN = /^\d{4}-\d{2}-01$/;
const TIERS = new Set(['PERMANENT', 'TEMPORARY']);
const STATUSES = new Set(['DRAFT', 'REVIEW', 'PUBLISHED', 'EXPIRED', 'ARCHIVED']);
const MONTHLY_KNOWLEDGE_PERMISSION = 'monthly_knowledge.manage';

function isCalendarDate(value) {
    if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
    const parsed = new Date(value + 'T00:00:00.000Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function currentJakartaDate() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return values.year && values.month && values.day
        ? values.year + '-' + values.month + '-' + values.day
        : null;
}

function getEffectiveStatus(record, today) {
    if (record.status !== 'PUBLISHED') return record.status;
    if (record.knowledge_tier === 'PERMANENT') return 'PUBLISHED';
    if (record.ends_on && record.ends_on < today) return 'EXPIRED';
    if (record.starts_on && record.starts_on > today) return 'SCHEDULED';
    return 'ACTIVE';
}

function mapRpcError(error) {
    if (error?.code === '42501') return 403;
    if (error?.code === 'P0002') return 404;
    if (['22023', '22007', '22P02', '23514'].includes(error?.code)) return 409;
    return 500;
}

async function authorize(req) {
    const auth = await requireAdminPermission(req, MONTHLY_KNOWLEDGE_PERMISSION);
    if (!auth.authorized) return { ok: false, response: auth.response };
    return { ok: true, admin: auth.admin };
}

function validatePayload(body) {
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    const tier = typeof body.knowledge_tier === 'string' ? body.knowledge_tier : 'TEMPORARY';
    const startsOn = body.starts_on || null;
    const endsOn = body.ends_on || null;
    const departureMonth = body.target_departure_month || null;
    const discountRaw = body.discount_amount_idr;

    if (!title || title.length > 160) {
        return { valid: false, message: 'Judul wajib diisi dan maksimal 160 karakter.' };
    }
    if (!content || content.length > 30000) {
        return { valid: false, message: 'Isi knowledge wajib diisi dan maksimal 30.000 karakter.' };
    }
    if (!TIERS.has(tier)) {
        return { valid: false, message: 'Tier knowledge tidak dikenal.' };
    }
    if (tier === 'TEMPORARY') {
        if (!isCalendarDate(startsOn) || !isCalendarDate(endsOn) || endsOn < startsOn) {
            return { valid: false, message: 'Knowledge TEMPORARY wajib memiliki periode valid.' };
        }
    } else if (!(
        (startsOn === null && endsOn === null)
        || (isCalendarDate(startsOn) && isCalendarDate(endsOn) && endsOn >= startsOn)
    )) {
        return { valid: false, message: 'Knowledge PERMANENT harus tanpa periode atau memakai periode lengkap yang valid.' };
    }

    if (departureMonth && (!MONTH_PATTERN.test(departureMonth) || !isCalendarDate(departureMonth))) {
        return { valid: false, message: 'Bulan target keberangkatan tidak valid.' };
    }

    let discountAmount = null;
    if (discountRaw !== '' && discountRaw !== null && discountRaw !== undefined) {
        discountAmount = Number(discountRaw);
        if (!Number.isSafeInteger(discountAmount) || discountAmount < 0) {
            return { valid: false, message: 'Nominal potongan harus berupa bilangan rupiah yang valid.' };
        }
    }

    return {
        valid: true,
        payload: {
            title,
            content,
            knowledge_tier: tier,
            starts_on: startsOn,
            ends_on: endsOn,
            target_departure_month: departureMonth,
            discount_amount_idr: discountAmount
        }
    };
}

function rpcFailure(error, action) {
    const status = mapRpcError(error);
    console.error('[-] Monthly knowledge RPC failed:', action, error?.code);
    return NextResponse.json({
        success: false,
        code: error?.code || 'MONTHLY_KNOWLEDGE_RPC_FAILED',
        message: status === 403
            ? 'Aksi ini hanya dapat dilakukan Super Admin.'
            : 'Perubahan knowledge tidak dapat diproses.'
    }, { status });
}

export async function GET(req) {
    const auth = await authorize(req);
    if (!auth.ok) return auth.response;

    try {
        const { searchParams } = new URL(req.url);
        const knowledgeId = searchParams.get('knowledge_id');
        const tierFilter = searchParams.get('knowledge_tier');
        const statusFilter = searchParams.get('status');

        if (knowledgeId && !UUID_PATTERN.test(knowledgeId)) {
            return NextResponse.json({ success: false, message: 'knowledge_id tidak valid.' }, { status: 400 });
        }
        if (tierFilter && tierFilter !== 'ALL' && !TIERS.has(tierFilter)) {
            return NextResponse.json({ success: false, message: 'Filter tier tidak valid.' }, { status: 400 });
        }
        if (statusFilter && statusFilter !== 'ALL' && !STATUSES.has(statusFilter)) {
            return NextResponse.json({ success: false, message: 'Filter status tidak valid.' }, { status: 400 });
        }

        const supabase = getSupabaseAdmin();
        const { error: sweepError } = await supabase.rpc('kdj_expire_temporary_knowledge');
        if (sweepError) throw sweepError;

        let query = supabase.from('kdj_monthly_knowledge')
            .select('id, title, starts_on, ends_on, target_departure_month, discount_amount_idr, content, status, knowledge_tier, version_number, snapshot_hash, published_at, created_by_admin_id, updated_by_admin_id, created_at, updated_at')
            .order('created_at', { ascending: false })
            .limit(200);

        if (tierFilter && tierFilter !== 'ALL') query = query.eq('knowledge_tier', tierFilter);
        if (statusFilter && statusFilter !== 'ALL') query = query.eq('status', statusFilter);

        const { data, error } = await query;
        if (error) throw error;

        let events = [];
        let versions = [];
        if (knowledgeId) {
            const [{ data: eventRows, error: eventError }, { data: versionRows, error: versionError }] = await Promise.all([
                supabase.from('kdj_monthly_knowledge_events')
                    .select('id, knowledge_id, actor_admin_id, actor_type, event_type, previous_snapshot, new_snapshot, created_at')
                    .eq('knowledge_id', knowledgeId)
                    .order('created_at', { ascending: false })
                    .limit(100),
                supabase.from('kdj_knowledge_versions')
                    .select('id, knowledge_id, version_number, snapshot, snapshot_hash, change_type, actor_type, actor_admin_id, created_at')
                    .eq('knowledge_id', knowledgeId)
                    .order('version_number', { ascending: false })
                    .limit(100)
            ]);
            if (eventError) throw eventError;
            if (versionError) throw versionError;
            events = eventRows || [];
            versions = versionRows || [];
        }

        const today = currentJakartaDate();
        const knowledge = (data || []).map((record) => ({
            ...record,
            effective_status: today ? getEffectiveStatus(record, today) : 'UNAVAILABLE'
        }));

        return NextResponse.json({ success: true, today, knowledge, events, versions });
    } catch (error) {
        console.error('[-] GET /api/admin/monthly-knowledge:', error?.code, error?.message);
        return NextResponse.json({ success: false, message: 'Gagal memuat knowledge.' }, { status: 500 });
    }
}

export async function POST(req) {
    const auth = await authorize(req);
    if (!auth.ok) return auth.response;

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.action !== 'string') {
        return NextResponse.json({ success: false, message: 'Payload pengelolaan knowledge tidak valid.' }, { status: 400 });
    }

    const action = body.action;
    if (!['CREATE', 'UPDATE', 'REVIEW', 'PUBLISH', 'ARCHIVE', 'ROLLBACK'].includes(action)) {
        return NextResponse.json({ success: false, message: 'Aksi pengelolaan knowledge tidak dikenal.' }, { status: 400 });
    }

    const knowledgeId = body.knowledge_id || null;
    if ((action === 'CREATE' && knowledgeId !== null)
        || (action !== 'CREATE' && (typeof knowledgeId !== 'string' || !UUID_PATTERN.test(knowledgeId)))) {
        return NextResponse.json({ success: false, message: 'ID knowledge tidak valid.' }, { status: 400 });
    }

    if (action === 'ROLLBACK') {
        const targetVersion = Number(body.version_number);
        if (!Number.isInteger(targetVersion) || targetVersion < 1) {
            return NextResponse.json({ success: false, message: 'Nomor versi rollback tidak valid.' }, { status: 400 });
        }
    }

    let payload = {};
    if (action === 'CREATE' || action === 'UPDATE') {
        const validated = validatePayload(body);
        if (!validated.valid) {
            return NextResponse.json({ success: false, message: validated.message }, { status: 400 });
        }
        payload = validated.payload;
    }

    try {
        const supabase = getSupabaseAdmin();
        let data;
        let error;

        if (action === 'CREATE' || action === 'UPDATE') {
            ({ data, error } = await supabase.rpc('kdj_save_monthly_knowledge', {
                p_action: action,
                p_knowledge_id: knowledgeId,
                p_payload: payload,
                p_actor_admin_id: auth.admin.id
            }));
        } else if (action === 'ROLLBACK') {
            ({ data, error } = await supabase.rpc('kdj_rollback_knowledge_version', {
                p_knowledge_id: knowledgeId,
                p_target_version_number: Number(body.version_number),
                p_actor_admin_id: auth.admin.id
            }));
        } else {
            ({ data, error } = await supabase.rpc('kdj_transition_knowledge_status', {
                p_knowledge_id: knowledgeId,
                p_target_status: action === 'REVIEW' ? 'REVIEW' : action === 'PUBLISH' ? 'PUBLISHED' : 'ARCHIVED',
                p_actor_admin_id: auth.admin.id
            }));
        }

        if (error) return rpcFailure(error, action);
        const knowledge = data?.knowledge || null;
        if (data?.success !== true || !knowledge?.id) {
            return NextResponse.json({ success: false, message: 'Database belum mengonfirmasi perubahan knowledge.' }, { status: 409 });
        }

        return NextResponse.json({
            success: true,
            knowledge,
            restored_from_version: data.restored_from_version || null
        });
    } catch (error) {
        console.error('[-] POST /api/admin/monthly-knowledge:', error?.code, error?.message);
        return NextResponse.json({ success: false, message: 'Gagal menyimpan perubahan knowledge.' }, { status: 500 });
    }
}
