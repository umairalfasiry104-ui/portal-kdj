import { NextResponse } from 'next/server';
import { getSupabaseAdmin, requireAdminSession } from '@/lib/security';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUPER_ADMIN = 'Super Admin';
const FINANCE = 'Admin Keuangan';
const SPECIAL_PACKAGE_MESSAGE = 'Paket khusus untuk pilihan kampus/jurusan Anda sedang disiapkan oleh Admin.';

async function authorize(req, { mutate = false } = {}) {
    const auth = await requireAdminSession(req);
    if (!auth.authorized) return { ok: false, response: auth.response };
    const role = auth.admin?.role;
    const allowed = mutate ? role === SUPER_ADMIN : [SUPER_ADMIN, FINANCE].includes(role);
    if (!allowed) {
        return {
            ok: false,
            response: NextResponse.json({
                success: false,
                code: mutate ? 'PACKAGE_MASTER_SUPER_ADMIN_REQUIRED' : 'DEPARTURE_PACKAGE_READ_FORBIDDEN',
                message: mutate
                    ? 'Hanya Super Admin yang dapat mengubah Master Paket Keberangkatan.'
                    : 'Akses Master Paket Keberangkatan tidak diizinkan untuk peran Admin ini.'
            }, { status: 403 })
        };
    }
    return { ok: true, admin: auth.admin };
}

function normalizeMajor(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isEligible(rules, campus, major) {
    const normalizedMajor = normalizeMajor(major);
    if (!campus || (!normalizedMajor && campus !== 'Markaz Lughah (WISE University)') || (normalizedMajor || '').toLowerCase() === 'umum') return false;
    return rules.some((rule) => rule.campus === campus && (
        rule.all_majors === true ||
        (rule.all_majors !== true && normalizeMajor(rule.major) === normalizeMajor(major))
    ));
}

function validatePayload(body, action) {
    const packageId = typeof body.id === 'string' ? body.id.trim() : '';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const basePrice = Number(body.base_price_idr);
    const sortOrder = Number(body.sort_order ?? 100);
    const eligibility = body.eligibility;

    if (!/^[A-Z0-9][A-Z0-9_]{1,63}$/.test(packageId)) {
        return { valid: false, message: action === 'CREATE'
            ? 'Kode paket wajib 2–64 karakter, huruf kapital, angka, atau garis bawah.'
            : 'Kode paket tidak valid.' };
    }
    if (name.length < 3 || name.length > 160) return { valid: false, message: 'Nama paket wajib 3–160 karakter.' };
    if (!Number.isSafeInteger(basePrice) || basePrice <= 0) return { valid: false, message: 'Harga paket harus bilangan bulat lebih besar dari Rp0.' };
    if (description.length > 2000) return { valid: false, message: 'Deskripsi maksimal 2.000 karakter.' };
    if (typeof body.includes_ticket_visa !== 'boolean') return { valid: false, message: 'Flag tiket dan visa wajib ditentukan.' };
    if (typeof body.is_platinum !== 'boolean') return { valid: false, message: 'Status Platinum wajib ditentukan.' };
    if (typeof body.is_active !== 'boolean') return { valid: false, message: 'Status aktif paket wajib ditentukan.' };
    if (!Number.isSafeInteger(sortOrder) || sortOrder < 0) return { valid: false, message: 'Urutan tampil harus bilangan bulat nol atau lebih.' };
    if (!Array.isArray(eligibility) || eligibility.length < 1 || eligibility.length > 100) {
        return { valid: false, message: 'Pilih minimal satu aturan eligibility kampus/jurusan.' };
    }

    const normalized = [];
    for (const rule of eligibility) {
        if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
            return { valid: false, message: 'Aturan eligibility tidak valid.' };
        }
        const campus = typeof rule.campus === 'string' ? rule.campus.trim() : '';
        const major = normalizeMajor(rule.major);
        const allMajors = rule.all_majors === true;
        if (!campus) return { valid: false, message: 'Kampus eligibility wajib dipilih.' };
        if (major?.toLowerCase() === 'umum') return { valid: false, message: 'Jurusan Umum tidak dapat diberi eligibility paket.' };
        normalized.push({ campus, major, all_majors: allMajors });
    }
    const ruleKeys = normalized.map((rule) => rule.campus + '\u0000' + (rule.all_majors ? '*' : (rule.major || '<NULL>')));
    if (new Set(ruleKeys).size !== ruleKeys.length) return { valid: false, message: 'Aturan eligibility duplikat.' };

    return {
        valid: true,
        payload: {
            id: packageId,
            name,
            base_price_idr: basePrice,
            description,
            includes_ticket_visa: body.includes_ticket_visa,
            is_platinum: body.is_platinum,
            is_active: body.is_active,
            sort_order: sortOrder,
            eligibility: normalized
        }
    };
}

function rpcStatus(error) {
    if (error?.code === '42501') return 403;
    if (error?.code === '23505') return 409;
    if (['22023', '23514', '22P02'].includes(error?.code)) return 400;
    return 500;
}

export async function GET(req) {
    const auth = await authorize(req);
    if (!auth.ok) return auth.response;

    try {
        const supabase = getSupabaseAdmin();
        const isSuperAdmin = auth.admin.role === SUPER_ADMIN;
        const url = new URL(req.url);
        const applicantId = url.searchParams.get('pendaftar_id');
        if (applicantId && !UUID_PATTERN.test(applicantId)) {
            return NextResponse.json({ success: false, message: 'ID pendaftar tidak valid.' }, { status: 400 });
        }

        let packageQuery = supabase
            .from('kdj_departure_packages')
            .select('id, name, base_price_idr, description, includes_ticket_visa, is_platinum, is_active, sort_order, updated_by_admin_id, updated_at, created_at')
            .order('sort_order', { ascending: true })
            .order('name', { ascending: true });
        if (!isSuperAdmin) packageQuery = packageQuery.eq('is_active', true);

        const { data: packageRows, error: packageError } = await packageQuery;
        if (packageError) throw packageError;
        const packages = packageRows || [];
        const packageIds = packages.map((item) => item.id);

        let eligibility = [];
        if (packageIds.length) {
            const { data, error } = await supabase
                .from('kdj_departure_package_eligibility')
                .select('package_id, campus, major, all_majors, updated_by_admin_id, updated_at')
                .in('package_id', packageIds)
                .order('campus', { ascending: true });
            if (error) throw error;
            eligibility = data || [];
        }

        let orderCounts = {};
        if (isSuperAdmin && packageIds.length) {
            const countRows = await Promise.all(packages.map(async (item) => {
                const { count, error } = await supabase
                    .from('kdj_departure_orders')
                    .select('id', { count: 'exact', head: true })
                    .eq('package_id', item.id);
                if (error) throw error;
                return [item.id, count || 0];
            }));
            orderCounts = Object.fromEntries(countRows);
        }

        let campus = null;
        let major = null;
        if (applicantId) {
            const { data: applicant, error } = await supabase
                .from('pendaftar')
                .select('pilihan_kampus, pilihan_jurusan')
                .eq('id', applicantId)
                .maybeSingle();
            if (error) throw error;
            if (!applicant) return NextResponse.json({ success: false, message: 'Data pendaftar tidak ditemukan.' }, { status: 404 });
            campus = applicant.pilihan_kampus;
            major = applicant.pilihan_jurusan;
        }

        const eligibilityByPackage = new Map();
        for (const rule of eligibility) {
            const rules = eligibilityByPackage.get(rule.package_id) || [];
            rules.push(rule);
            eligibilityByPackage.set(rule.package_id, rules);
        }

        const mappedPackages = packages.map((item) => ({
            ...item,
            eligibility: eligibilityByPackage.get(item.id) || [],
            order_count: orderCounts[item.id] || 0
        }));
        const applicantPackages = applicantId
            ? mappedPackages.filter((item) => item.is_active === true && isEligible(item.eligibility, campus, major))
            : mappedPackages;

        return NextResponse.json({
            success: true,
            packages: applicantPackages,
            all_packages: isSuperAdmin ? mappedPackages : undefined,
            eligibility,
            applicant: applicantId ? { pilihan_kampus: campus, pilihan_jurusan: major } : undefined,
            package_selection_blocked: Boolean(applicantId && applicantPackages.length === 0),
            package_message: applicantId && applicantPackages.length === 0 ? SPECIAL_PACKAGE_MESSAGE : null
        }, { headers: { 'Cache-Control': 'no-store, private' } });
    } catch (error) {
        console.error('[-] GET /api/admin/departure-packages:', error?.code || 'DB_ERROR');
        return NextResponse.json({ success: false, message: 'Gagal memuat Master Paket Keberangkatan.' }, { status: 500 });
    }
}

async function save(req, action) {
    const auth = await authorize(req, { mutate: true });
    if (!auth.ok) return auth.response;
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return NextResponse.json({ success: false, message: 'Payload Master Paket tidak valid.' }, { status: 400 });
    }
    const validated = validatePayload(body, action);
    if (!validated.valid) return NextResponse.json({ success: false, message: validated.message }, { status: 400 });

    try {
        const { data, error } = await getSupabaseAdmin().rpc('kdj_admin_upsert_departure_package', {
            p_package_id: validated.payload.id,
            p_name: validated.payload.name,
            p_base_price_idr: validated.payload.base_price_idr,
            p_description: validated.payload.description,
            p_includes_ticket_visa: validated.payload.includes_ticket_visa,
            p_is_platinum: validated.payload.is_platinum,
            p_is_active: validated.payload.is_active,
            p_sort_order: validated.payload.sort_order,
            p_eligibility: validated.payload.eligibility,
            p_actor_admin_id: auth.admin.id
        });
        if (error) {
            const status = rpcStatus(error);
            const message = error.code === '23505' || error.message?.includes('PACKAGE_NAME_ALREADY_EXISTS')
                ? 'Kode atau nama paket sudah digunakan.'
                : error.message?.includes('BLOCKED_UMUM_CONSULTATION')
                    ? 'Jurusan Umum tidak dapat diberi eligibility paket.'
                    : status === 403
                        ? 'Hanya Super Admin yang dapat mengelola Master Paket.'
                        : 'Perubahan Master Paket ditolak oleh database.';
            console.error('[-] Master package RPC failed:', error?.code || 'DB_ERROR');
            return NextResponse.json({ success: false, code: error.code || 'PACKAGE_MASTER_RPC_FAILED', message }, { status });
        }
        if (data?.success !== true || !data?.package?.id) {
            return NextResponse.json({ success: false, message: 'Database belum mengonfirmasi perubahan Master Paket.' }, { status: 409 });
        }
        return NextResponse.json({ success: true, ...data });
    } catch (error) {
        console.error('[-] POST/PATCH /api/admin/departure-packages:', error?.code || 'DB_ERROR');
        return NextResponse.json({ success: false, message: 'Gagal menyimpan Master Paket.' }, { status: 500 });
    }
}

export async function POST(req) {
    return save(req, 'CREATE');
}

export async function PATCH(req) {
    return save(req, 'UPDATE');
}
