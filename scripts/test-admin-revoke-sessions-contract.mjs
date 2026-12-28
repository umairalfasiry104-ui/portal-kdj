import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261227160000_kdj_admin_lifecycle_security_v1.sql'), 'utf8');
const revokeRoute = fs.readFileSync(path.join(root, 'app/api/admin/auth/revoke-sessions/route.js'), 'utf8');
const unlockRoute = fs.readFileSync(path.join(root, 'app/api/admin/auth/unlock/route.js'), 'utf8');
const panel = fs.readFileSync(path.join(root, 'app/admin/components/AdminAccountSecurityPanel.jsx'), 'utf8');

assert.match(revokeRoute, /requireAdminSession\(req, \['Super Admin'\]\)/);
assert.match(revokeRoute, /kdj_admin_revoke_sessions/);
assert.match(revokeRoute, /targetAdminId === authCheck\.admin\.id/);
assert.match(revokeRoute, /clearSessionCookie\(response, ADMIN_COOKIE_NAME\)/);
assert.match(migration, /v_next_session_version := v_target\.session_version \+ 1/);
assert.match(migration, /'admin_sessions_revoked'/);
assert.match(migration, /v_actor\.role <> 'Super Admin'/);

assert.match(unlockRoute, /requireAdminSession\(req, \['Super Admin'\]\)/);
assert.match(unlockRoute, /getAdminLoginThrottleKeys\(target, null\)/);
assert.match(unlockRoute, /kdj_admin_login_unlock/);
assert.match(migration, /'admin_login_unlocked'/);
assert.match(panel, /Revoke Sessions/);
assert.match(panel, /Unlock/);

console.log('PASS: Super Admin-only session revocation/unlock routes, self-revoke cookie clearing, and security panel.');
