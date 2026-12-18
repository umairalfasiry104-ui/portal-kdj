import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n?/g, '\n');
const permission = 'pendaftar.finance.h45_exception.approve';
const migration = read('supabase/migrations/20261218170323_kdj_admin_h45_exception_permission.sql');
const security = read('lib/security.js');
const finance = security.match(/'Admin Keuangan': Object\.freeze\(\[([\s\S]*?)\]\)/)?.[1] || '';

assert.match(migration, /kdj_admin_lifecycle_manage\(uuid, integer, text, uuid, jsonb\)/);
assert.match(migration, /KDJ_ADMIN_H45_PERMISSION_CEILING_SOURCE_MISMATCH/);
assert.match(migration, /v_old constant text/);
assert.match(migration, /v_new constant text/);
assert.match(migration, /pendaftar\.registration_payment\.review/);
assert.match(migration, /pendaftar\.finance\.h45_exception\.approve/);
assert.match(migration, /v_occurrences <> 1/);
assert.match(finance, /pendaftar\.finance\.h45_exception\.approve/);

console.log('[PASS] Finance role exposes H-45 exception permission in the Portal registry.');
console.log('[PASS] Forward migration patches only the expected Admin lifecycle role ceiling and fails closed on source drift.');
