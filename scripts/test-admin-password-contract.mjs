import assert from 'node:assert/strict';
import {
  hashAdminPassword,
  verifyAdminPassword,
  isValidAdminPassword
} from '../lib/admin-password.mjs';

const password = 'KDJ-Test-Password-2026-Strong!';
const otherPassword = 'KDJ-Another-Password-2026-Strong!';

assert.equal(isValidAdminPassword(password), true);
assert.equal(isValidAdminPassword('short'), false);
assert.equal(isValidAdminPassword('x'.repeat(129)), false);

const hash = await hashAdminPassword(password);
assert.match(hash, /^kdj\$scrypt\$131072\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
assert.equal(await verifyAdminPassword(password, hash), true);
assert.equal(await verifyAdminPassword(otherPassword, hash), false);
assert.equal(await verifyAdminPassword(password, null), false);
assert.equal(await verifyAdminPassword('', hash), false);

const secondHash = await hashAdminPassword(password);
assert.notEqual(secondHash, hash, 'Each password hash must use a unique salt');
assert.equal(await verifyAdminPassword(password, secondHash), true);

const migration = await import('node:fs').then(({ default: fs }) =>
  fs.readFileSync(new URL('../supabase/migrations/20261227160000_kdj_admin_lifecycle_security_v1.sql', import.meta.url), 'utf8')
);
const passwordRoute = await import('node:fs').then(({ default: fs }) =>
  fs.readFileSync(new URL('../app/api/admin/auth/change-password/route.js', import.meta.url), 'utf8')
);
assert.match(migration, /p_expected_session_version integer/);
assert.match(migration, /p_expected_password_hash text/);
assert.match(migration, /p_expected_must_change_password boolean/);
assert.match(migration, /session_version = v_admin\.session_version \+ 1/);
assert.match(migration, /password_hash = p_new_password_hash,[\s\S]*must_change_password = false/);
assert.match(migration, /admin_password_changed/);
assert.match(passwordRoute, /kdj_admin_change_password_audited/);
assert.match(passwordRoute, /p_password_change_key_hash: getAdminPasswordChangeThrottleKeyHash\(admin\.id\)/);

console.log('PASS: Admin password policy, scrypt hashing, verification, optimistic concurrency, first-login state, single session-version increment, and audited password change.');
