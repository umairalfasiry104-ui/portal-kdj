import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase', 'migrations', '20261212220000_kdj_followup_consent_prompt_idle_v3.sql'), 'utf8').split(String.fromCharCode(13) + String.fromCharCode(10)).join(String.fromCharCode(10));
const db = new PGlite();

async function query(sql, params = []) {
    return db.query(sql, params);
}
async function scalar(sql, params = []) {
    const result = await query(sql, params);
    return result.rows[0]?.value;
}

await db.exec(`
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA private;

CREATE TABLE public.kdj_system_controls(
    id smallint PRIMARY KEY DEFAULT 1,
    global_safe_mode boolean NOT NULL DEFAULT false,
    paused_modules text[] NOT NULL DEFAULT ARRAY[]::text[]
);
INSERT INTO public.kdj_system_controls(id,global_safe_mode,paused_modules)
VALUES(1,false,ARRAY[]::text[]);

CREATE TABLE public.kdj_followup_profiles(
    profile_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_local text NOT NULL UNIQUE,
    consent_granted boolean NOT NULL DEFAULT false,
    consent_source text,
    consent_text_version text,
    consented_at timestamptz,
    consent_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
    opted_out_at timestamptz,
    last_inbound_at timestamptz,
    last_inbound_message_id text,
    sequence_id uuid,
    sequence_status text NOT NULL DEFAULT 'AWAITING_CONSENT',
    stop_reason text,
    admin_stopped_at timestamptz,
    admin_stopped_by uuid,
    admin_stop_reason text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    first_inbound_at timestamptz,
    consent_prompt_claimed_at timestamptz,
    consent_prompted_at timestamptz,
    consent_prompt_version text,
    consent_prompt_message_id text
);
CREATE TABLE public.kdj_lead_qualifications(
    phone_local text PRIMARY KEY,
    qualification_status text NOT NULL DEFAULT 'PENDING_REVIEW',
    confirmed_category text,
    confirmed_operational_status text,
    confirmed_at timestamptz
);
CREATE TABLE public.kdj_followup_conversation_state(
    phone_local text PRIMARY KEY,
    conversation_status text NOT NULL DEFAULT 'ACTIVE',
    session_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
    last_inbound_at timestamptz,
    last_inbound_message_id text,
    last_activity_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.pendaftar(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    no_wa text NOT NULL,
    chat_handler text NOT NULL DEFAULT 'BOT',
    status_pendaftaran text NOT NULL DEFAULT 'Leads Baru',
    nama_lengkap text,
    pilihan_kampus text,
    pilihan_jurusan text,
    no_paspor text,
    tempat_lahir text,
    tanggal_lahir date,
    alamat_lengkap text,
    asal_sekolah text,
    tahun_lulus integer
);
CREATE TABLE public.dokumen_pendaftar(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), pendaftar_id uuid NOT NULL);
CREATE TABLE public.jadwal_konsultasi(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    no_wa text NOT NULL,
    status text NOT NULL DEFAULT 'Terjadwal',
    jadwal_pilihan timestamptz NOT NULL
);
CREATE TABLE public.kdj_followup_jobs(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_local text NOT NULL,
    status text NOT NULL,
    stop_reason text,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.kdj_followup_consent_events(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_local text NOT NULL,
    action text NOT NULL,
    source text NOT NULL,
    text_version text NOT NULL,
    consent_text text NOT NULL,
    evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION private.kdj_supported_phone_aliases(p_phone text)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
    SELECT ARRAY[p_phone, CASE WHEN p_phone LIKE '08%' THEN '62'||substr(p_phone,2) ELSE p_phone END]::text[]
$$;
`);

await db.exec(migration);

const lastInbound = "2026-12-11T23:00:00.000Z";
const sequenceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
await query(`
INSERT INTO public.kdj_followup_profiles(phone_local,last_inbound_at,last_inbound_message_id,sequence_id,sequence_status)
VALUES('081234567890', now()-interval '23 hours 50 minutes','wamid.DINGIN', $1::uuid,'AWAITING_CONSENT')
`, [sequenceId]);
await query(`
INSERT INTO public.kdj_lead_qualifications(phone_local,qualification_status,confirmed_category,confirmed_operational_status,confirmed_at)
VALUES('081234567890','CONFIRMED','DINGIN','NORMAL',now()-interval '1 day')
`);
await query(`
INSERT INTO public.kdj_followup_conversation_state(phone_local,conversation_status,session_snapshot,last_inbound_at,last_inbound_message_id,last_activity_at)
SELECT phone_local,'ACTIVE','{"state":"ai_mode"}'::jsonb,last_inbound_at,last_inbound_message_id,last_inbound_at
FROM public.kdj_followup_profiles WHERE phone_local='081234567890'
`);

const claimed = (await query(
    `SELECT public.kdj_claim_followup_consent_prompts(10,120) AS value`
)).rows[0].value;
assert.equal(claimed.success, true);
assert.equal(claimed.claimed, 1);
assert.equal(claimed.deliveries[0].phone_local, '081234567890');
assert.ok(claimed.deliveries[0].claim_token);
assert.equal(claimed.deliveries[0].sequence_id, sequenceId);

const secondClaim = (await query(
    `SELECT public.kdj_claim_followup_consent_prompts(10,120) AS value`
)).rows[0].value;
assert.equal(secondClaim.claimed, 0, 'A lease must prevent concurrent duplicate prompt claims.');

const wrongToken = (await query(
    `SELECT public.kdj_mark_followup_consent_prompt_send_started($1,$2,$3,$4) AS value`,
    ['081234567890', sequenceId, 'wamid.DINGIN', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']
)).rows[0].value;
assert.equal(wrongToken.started, false);

const token = claimed.deliveries[0].claim_token;
const started = (await query(
    `SELECT public.kdj_mark_followup_consent_prompt_send_started($1,$2,$3,$4) AS value`,
    ['081234567890', sequenceId, 'wamid.DINGIN', token]
)).rows[0].value;
assert.equal(started.started, true);

const secondStart = (await query(
    `SELECT public.kdj_mark_followup_consent_prompt_send_started($1,$2,$3,$4) AS value`,
    ['081234567890', sequenceId, 'wamid.DINGIN', token]
)).rows[0].value;
assert.equal(secondStart.started, false, 'A send-started prompt may not be claimed a second time.');

const finished = (await query(
    `SELECT public.kdj_finish_followup_consent_prompt_v3($1,$2,'SENT',$3,NULL) AS value`,
    ['081234567890', token, 'wamid.CONSENT']
)).rows[0].value;
assert.equal(finished.updated, true);
assert.equal(await scalar(`SELECT consent_prompt_version AS value FROM public.kdj_followup_profiles WHERE phone_local='081234567890'`), 'KDJ-WA-FU-3.0');
assert.ok(await scalar(`SELECT consent_prompted_at AS value FROM public.kdj_followup_profiles WHERE phone_local='081234567890'`));
assert.equal(await scalar(`SELECT consent_prompt_outcome AS value FROM public.kdj_followup_profiles WHERE phone_local='081234567890'`), 'SENT');

const promptText = [
    '*Persetujuan Pesan Tindak Lanjut KDJ (Opsional)*',
    '',
    'Apakah Kakak bersedia menerima maksimal 3 pesan tindak lanjut WhatsApp dari Kuliah di Jordan (KDJ) terkait pertanyaan Kakak sebelumnya, sekitar H+1, H+3, dan H+7 setelah percakapan?',
    '',
    'Balas *SETUJU FU* jika bersedia. Jika tidak, abaikan pesan ini; tindak lanjut tidak akan dikirim tanpa persetujuan. Kakak dapat berhenti kapan saja dengan membalas *STOP*.'
].join('\n');
const consent = (await query(
    `SELECT public.kdj_set_followup_consent($1,true,'WHATSAPP','KDJ-WA-FU-3.0',$2,$3::jsonb) AS value`,
    ['081234567890',promptText,JSON.stringify({channel:'WHATSAPP',message_id:'wamid.ACCEPT'})]
)).rows[0].value;
assert.equal(consent.success,true);
assert.equal(await scalar(`SELECT consent_granted AS value FROM public.kdj_followup_profiles WHERE phone_local='081234567890'`),true);

const scenarios = [
    { phone:'081234567891', category:'PROSPEK', age:'23 hours 50 minutes', blocked:true },
    { phone:'081234567892', category:'DINGIN', age:'24 hours 1 minute', blocked:true },
    { phone:'081234567893', category:'DINGIN', age:'23 hours 30 minutes', blocked:true },
    { phone:'081234567894', category:'DINGIN', age:'23 hours 50 minutes', blocked:true }
];
for (let index=0; index<scenarios.length; index++) {
    const scenario=scenarios[index];
    const seq='cccccccc-cccc-4ccc-8ccc-'+String(index).padStart(12,'0');
    await query(
        `INSERT INTO public.kdj_followup_profiles(phone_local,last_inbound_at,last_inbound_message_id,sequence_id,sequence_status)
         VALUES($1,now()-($2::interval),'wamid.TEST',$3::uuid,'AWAITING_CONSENT')`,
        [scenario.phone,scenario.age,seq]
    );
    await query(
        `INSERT INTO public.kdj_lead_qualifications(phone_local,qualification_status,confirmed_category,confirmed_operational_status)
         VALUES($1,'CONFIRMED',$2,'NORMAL')`,
        [scenario.phone,scenario.category]
    );
    await query(
        `INSERT INTO public.kdj_followup_conversation_state(phone_local,conversation_status,session_snapshot,last_inbound_at,last_inbound_message_id)
         SELECT phone_local,'ACTIVE','{"state":"ai_mode"}'::jsonb,last_inbound_at,last_inbound_message_id
         FROM public.kdj_followup_profiles WHERE phone_local=$1`,
        [scenario.phone]
    );
}
await query(`
INSERT INTO public.pendaftar(no_wa,status_pendaftaran,chat_handler)
VALUES('081234567894','Pendaftaran','BOT')
`);

for (const scenario of [
    { phone:'081234567895', sequence:'dddddddd-dddd-4ddd-8ddd-000000000001' },
    { phone:'081234567896', sequence:'dddddddd-dddd-4ddd-8ddd-000000000002' }
]) {
    await query("INSERT INTO public.kdj_followup_profiles(phone_local,last_inbound_at,last_inbound_message_id,sequence_id,sequence_status) VALUES($1,now()-interval '23 hours 50 minutes','wamid.BLOCKED',$2::uuid,'AWAITING_CONSENT')", [scenario.phone, scenario.sequence]);
    await query("INSERT INTO public.kdj_lead_qualifications(phone_local,qualification_status,confirmed_category,confirmed_operational_status) VALUES($1,'CONFIRMED','DINGIN','NORMAL')", [scenario.phone]);
    await query("INSERT INTO public.kdj_followup_conversation_state(phone_local,conversation_status,session_snapshot,last_inbound_at,last_inbound_message_id) SELECT phone_local,'ACTIVE','{\"state\":\"ai_mode\"}'::jsonb,last_inbound_at,last_inbound_message_id FROM public.kdj_followup_profiles WHERE phone_local=$1", [scenario.phone]);
}
await query("INSERT INTO public.pendaftar(no_wa,chat_handler,status_pendaftaran) VALUES('081234567895','HUMAN','Leads Baru')");
await query("INSERT INTO public.jadwal_konsultasi(no_wa,status,jadwal_pilihan) VALUES('081234567896','Terjadwal',now()+interval '2 days')");
const blocked = (await query(`SELECT public.kdj_claim_followup_consent_prompts(10,120) AS value`)).rows[0].value;
assert.equal(blocked.deliveries.length,0,
    'PROSPEK, outside-window, too-early, and active-registration profiles must not receive consent prompts.');

await query(`UPDATE public.kdj_system_controls SET paused_modules=ARRAY['followup'] WHERE id=1`);
const paused = (await query(`SELECT public.kdj_claim_followup_consent_prompts(10,120) AS value`)).rows[0].value;
assert.equal(paused.paused,true);
assert.equal(paused.deliveries.length,0);

const legacyPortalConsentText = 'Saya setuju menerima maksimal 3 pesan tindak lanjut WhatsApp dari Kuliah di Jordan (KDJ) terkait pertanyaan saya sebelumnya, pada sekitar H+1, H+3, dan H+7 setelah percakapan. Saya dapat menghentikannya kapan saja dengan membalas STOP.';
await query("INSERT INTO public.kdj_followup_profiles(phone_local) VALUES('081234567897')");
const legacyPortalConsent = (await query(
    "SELECT public.kdj_set_followup_consent($1,true,'PORTAL','KDJ-WA-FU-2.0',$2,$3::jsonb) AS value",
    ['081234567897', legacyPortalConsentText, JSON.stringify({ channel:'PORTAL' })]
)).rows[0].value;
assert.equal(legacyPortalConsent.success, true, 'Existing Portal v2 consent must remain compatible.');
const stopProfilePhone = '081234567890';
await query("INSERT INTO public.kdj_followup_jobs(phone_local,status) VALUES($1,'HELD_COMPLIANCE')", [stopProfilePhone]);
const stopResult = (await query(
    "SELECT public.kdj_set_followup_consent($1,false,'WHATSAPP','KDJ-WA-OPT-OUT-1.0',$2,$3::jsonb) AS value",
    [stopProfilePhone,'Penerima meminta penghentian pesan tindak lanjut melalui WhatsApp.',JSON.stringify({channel:'WHATSAPP',trigger:'EXPLICIT_OPT_OUT_KEYWORD'})]
)).rows[0].value;
assert.equal(stopResult.success,true,'Explicit WhatsApp STOP must continue to withdraw v3 or legacy consent.');
assert.equal(await scalar("SELECT consent_granted AS value FROM public.kdj_followup_profiles WHERE phone_local=$1",[stopProfilePhone]),false);
assert.equal(await scalar("SELECT sequence_status AS value FROM public.kdj_followup_profiles WHERE phone_local=$1",[stopProfilePhone]),'STOPPED');
assert.equal(await scalar("SELECT status AS value FROM public.kdj_followup_jobs WHERE phone_local=$1",[stopProfilePhone]),'CANCELLED');
assert.equal(await scalar("SELECT conversation_status AS value FROM public.kdj_followup_conversation_state WHERE phone_local=$1",[stopProfilePhone]),'CLOSED');
console.log('PASS: migration applies; 23h45-24h DINGIN/NORMAL eligibility, PROSPEK/HUMAN/booking exclusion, window bounds, lock/lease, at-most-once send-start, prompt finish, explicit consent, STOP withdrawal and safe-mode gate.');
await db.close();
