import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptsDir = path.join(root, 'scripts');

// These opt-in integration tests load local environment files and/or mutate
// remote Staging fixtures. They are intentionally not part of local CI.
const excluded = new Map([
  ['test-otp-concurrency-staging.mjs', 'requires Supabase Staging credentials and explicit mutation opt-in'],
  ['test-payment-concurrency-pg.mjs', 'performs writes against dedicated remote PostgreSQL Staging fixtures']
]);

const tests = fs.readdirSync(scriptsDir)
  .filter((name) => /^test.*\.mjs$/.test(name))
  .sort();

const selected = tests.filter((name) => !excluded.has(name));
console.log(`[INFO] Running ${selected.length} local-safe test files.`);
for (const [name, reason] of excluded) {
  if (tests.includes(name)) console.log(`[SKIP] ${name}: ${reason}`);
}

const failures = [];
for (const name of selected) {
  console.log(`\n[TEST] ${name}`);
  const result = spawnSync(process.execPath, [path.join(scriptsDir, name)], {
    cwd: root,
    env: process.env,
    stdio: 'inherit'
  });

  if (result.error) {
    console.error(`[ERROR] ${name}: ${result.error.message}`);
    failures.push(name);
  } else if (result.status !== 0) {
    console.error(`[FAIL] ${name}: exit ${result.status ?? 'null'}`);
    failures.push(name);
  }
}

if (failures.length > 0) {
  console.error(`\n[RESULT] ${failures.length} test file(s) failed:`);
  for (const name of failures) console.error(` - ${name}`);
  process.exitCode = 1;
} else {
  console.log(`\n[RESULT] PASS: all ${selected.length} local-safe test files completed.`);
}
