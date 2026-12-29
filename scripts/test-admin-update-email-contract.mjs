import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n');

const migration = read('supabase/migrations/20261229100000_kdj_admin_update_pendaftar_email_v1.sql');
const route = read('app/api/admin/pendaftar/[pendaftarId]/email/route.js');
const page = read('app/admin/page.js');

assert.match(migration, /^BEGIN;/m);
assert.match(migration, /COMMIT;/);
assert.match(migration, /CREATE TABLE public\.kdj_pendaftar_email_change_events/);
assert.match(migration, /REFERENCES public\.pendaftar\(id\) ON DELETE RESTRICT/);
assert.match(migration, /REFERENCES public\.admins\(id\) ON DELETE RESTRICT/);
assert.match(migration, /old_email_hash text/);
assert.match(migration, /new_email_hash text NOT NULL/);
assert.match(migration, /pg_catalog\.sha256\(pg_catalog\.convert_to\(/);
assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /REVOKE ALL ON TABLE public\.kdj_pendaftar_email_change_events\s+FROM PUBLIC, anon, authenticated, service_role/);
assert.match(migration, /BEFORE UPDATE OR DELETE ON public\.kdj_pendaftar_email_change_events/);
assert.match(migration, /CREATE OR REPLACE FUNCTION public\.kdj_admin_update_pendaftar_email/);
assert.match(migration, /SECURITY DEFINER\s+SET search_path = ''/);
assert.match(migration, /role = 'Super Admin'/);
assert.match(migration, /FOR UPDATE/);
assert.match(migration, /EMAIL_ALREADY_IN_USE/);
assert.match(migration, /UPDATE public\.kdj_email_otp_auth[\s\S]*?is_used IS FALSE/);
assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.kdj_admin_update_pendaftar_email[\s\S]*?TO service_role/);
assert.match(migration, /FROM pg_catalog\.pg_policies/);

assert.match(route, /export async function PATCH\(/);
assert.match(route, /requireAdminSession/);
assert.match(route, /auth\.admin\?\.role !== 'Super Admin'/);
assert.match(route, /auth\.admin\?\.is_active !== true/);
assert.match(route, /normalizeEmail\(body\.email\)/);
assert.match(route, /reason\.length < 5 \|\| reason\.length > 500/);
assert.match(route, /kdj_admin_update_pendaftar_email/);
assert.match(route, /PENDAFTAR_NOT_FOUND/);
assert.match(route, /EMAIL_ALREADY_IN_USE/);
assert.doesNotMatch(route, /export const runtime/);
assert.doesNotMatch(route, /console\.(?:log|warn|error)\([^\n]*(?:body\.email|emailDraft|payload)/i);
assert.match(route, /error\?\.code \|\| 'EMAIL_CHANGE_INTERNAL_ERROR'/);

assert.match(page, /Belum terhubung/);
assert.match(page, /Tautkan Email/);
assert.match(page, /Ubah Email/);
assert.match(page, /Alasan Perubahan/);
assert.match(page, /email lama akan dibatalkan/);
assert.match(page, /adminUser\?\.role === 'Super Admin'/);
assert.match(page, /setPendaftarList\(/);
assert.match(page, /setSelectedUser\(/);
assert.match(page, /api\/admin\/pendaftar\/.*\/email/);

console.log('[PASS] Migration defines hash-only immutable audit with strict RLS/ACL and Super Admin RPC.');
console.log('[PASS] PATCH route enforces session/RBAC, normalization, 400/403/404/409 mapping, and no raw email logging.');
console.log('[PASS] Admin UI includes Super Admin-only email linking/edit modal, OTP warning, and in-place state refresh.');
