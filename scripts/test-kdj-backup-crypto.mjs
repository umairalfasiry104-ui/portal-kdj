import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cryptoScript = path.join(root, 'scripts', 'backup', 'kdj-backup-crypto.mjs');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'kdj-backup-crypto-test-'));
const inputPath = path.join(temp, 'sample.tar.gz');
const encryptedPath = path.join(temp, 'sample.kdjenc');
const decryptedPath = path.join(temp, 'sample-restored.tar.gz');
const tamperedPath = path.join(temp, 'sample-tampered.kdjenc');
const tamperedOutputPath = path.join(temp, 'must-not-exist.tar.gz');
const publicPath = path.join(temp, 'recipient-public.pem');
const privatePath = path.join(temp, 'recipient-private.pem');

function hash(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

try {
  const { publicKey, privateKey } = generateKeyPairSync('x25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  await fs.writeFile(publicPath, publicKey, 'utf8');
  await fs.writeFile(privatePath, privateKey, { mode: 0o600 });
  const sample = Buffer.concat([
    Buffer.from('KDJ backup format verification\n'),
    Buffer.from(Array.from({ length: 32768 }, (_, index) => index % 251))
  ]);
  await fs.writeFile(inputPath, sample);

  execFileSync(process.execPath, [cryptoScript, 'encrypt', inputPath, encryptedPath, publicPath], { stdio: 'pipe' });
  const encrypted = await fs.readFile(encryptedPath);
  assert.ok(encrypted.subarray(0, 8).equals(Buffer.from('KDJBKUP1')));
  assert.notEqual(hash(encrypted), hash(sample));

  execFileSync(process.execPath, [cryptoScript, 'decrypt', encryptedPath, decryptedPath, privatePath], { stdio: 'pipe' });
  const decrypted = await fs.readFile(decryptedPath);
  assert.equal(hash(decrypted), hash(sample));

  const tampered = Buffer.from(encrypted);
  tampered[tampered.length - 1] ^= 0x01;
  await fs.writeFile(tamperedPath, tampered);
  assert.throws(() => execFileSync(process.execPath, [cryptoScript, 'decrypt', tamperedPath, tamperedOutputPath, privatePath], { stdio: 'pipe' }));
  await assert.rejects(fs.access(tamperedOutputPath));

  console.log('PASS: X25519/HKDF-SHA256/AES-256-GCM backup envelope encrypts, decrypts, matches SHA-256, and rejects tampering.');
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
