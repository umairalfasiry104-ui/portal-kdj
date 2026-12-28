import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  timingSafeEqual
} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MAGIC = Buffer.from('KDJBKUP1', 'ascii');
const HKDF_INFO = Buffer.from('KDJ application backup X25519 AES-256-GCM v1', 'utf8');

function usage() {
  console.error('Usage: node kdj-backup-crypto.mjs encrypt <input> <output> <recipient-public.pem>');
  console.error('   or: node kdj-backup-crypto.mjs decrypt <input> <output> <recipient-private.pem>');
  process.exitCode = 2;
}

function deriveKey(privateKey, publicKey, salt) {
  const sharedSecret = diffieHellman({ privateKey, publicKey });
  try {
    return Buffer.from(hkdfSync('sha256', sharedSecret, salt, HKDF_INFO, 32));
  } finally {
    sharedSecret.fill(0);
  }
}

async function encrypt(inputPath, outputPath, publicKeyPath) {
  const [plaintext, publicPem] = await Promise.all([
    fs.readFile(inputPath),
    fs.readFile(publicKeyPath)
  ]);
  const recipientPublic = createPublicKey(publicPem);
  if (recipientPublic.asymmetricKeyType !== 'x25519') {
    throw new Error('Backup recipient public key must be X25519.');
  }

  const { publicKey: ephemeralPublic, privateKey: ephemeralPrivate } = generateKeyPairSync('x25519');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(ephemeralPrivate, recipientPublic, salt);
  const ephemeralDer = ephemeralPublic.export({ type: 'spki', format: 'der' });
  if (ephemeralDer.length > 65535) throw new Error('Invalid ephemeral public key length.');

  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.concat([MAGIC, salt, iv, Buffer.from([ephemeralDer.length >> 8, ephemeralDer.length & 255]), ephemeralDer]));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const header = Buffer.concat([
    MAGIC,
    salt,
    iv,
    Buffer.from([ephemeralDer.length >> 8, ephemeralDer.length & 255]),
    ephemeralDer,
    tag
  ]);
  const encrypted = Buffer.concat([header, ciphertext]);

  key.fill(0);
  await fs.mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  const tempPath = outputPath + '.tmp';
  await fs.writeFile(tempPath, encrypted, { flag: 'wx' });
  await fs.rename(tempPath, outputPath);

  console.log(JSON.stringify({
    status: 'ENCRYPTED',
    input_bytes: plaintext.length,
    output_bytes: encrypted.length,
    algorithm: 'X25519 + HKDF-SHA256 + AES-256-GCM',
    format: 'KDJBKUP1'
  }));
}

async function decrypt(inputPath, outputPath, privateKeyPath) {
  const [encrypted, privatePem] = await Promise.all([
    fs.readFile(inputPath),
    fs.readFile(privateKeyPath)
  ]);
  const privateKey = createPrivateKey(privatePem);
  if (privateKey.asymmetricKeyType !== 'x25519') {
    throw new Error('Backup recipient private key must be X25519.');
  }

  const minimumSize = MAGIC.length + 16 + 12 + 2 + 1 + 16;
  if (encrypted.length < minimumSize || !timingSafeEqual(encrypted.subarray(0, MAGIC.length), MAGIC)) {
    throw new Error('Backup envelope is invalid or unsupported.');
  }

  let offset = MAGIC.length;
  const salt = encrypted.subarray(offset, offset + 16); offset += 16;
  const iv = encrypted.subarray(offset, offset + 12); offset += 12;
  const keyLength = encrypted.readUInt16BE(offset); offset += 2;
  if (keyLength < 1 || offset + keyLength + 16 > encrypted.length) {
    throw new Error('Backup envelope header is malformed.');
  }
  const ephemeralDer = encrypted.subarray(offset, offset + keyLength); offset += keyLength;
  const tag = encrypted.subarray(offset, offset + 16); offset += 16;
  const ciphertext = encrypted.subarray(offset);
  const ephemeralPublic = createPublicKey({ key: ephemeralDer, type: 'spki', format: 'der' });
  const key = deriveKey(privateKey, ephemeralPublic, salt);
  const aad = Buffer.concat([
    MAGIC,
    salt,
    iv,
    Buffer.from([keyLength >> 8, keyLength & 255]),
    ephemeralDer
  ]);

  let plaintext;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } finally {
    key.fill(0);
  }

  await fs.mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  const tempPath = outputPath + '.tmp';
  await fs.writeFile(tempPath, plaintext, { flag: 'wx' });
  await fs.rename(tempPath, outputPath);
  console.log(JSON.stringify({
    status: 'DECRYPTED_AND_AUTHENTICATED',
    output_bytes: plaintext.length,
    algorithm: 'X25519 + HKDF-SHA256 + AES-256-GCM'
  }));
}

const [command, inputPath, outputPath, keyPath] = process.argv.slice(2);
if (!['encrypt', 'decrypt'].includes(command) || !inputPath || !outputPath || !keyPath) {
  usage();
} else if (command === 'encrypt') {
  encrypt(inputPath, outputPath, keyPath).catch((error) => {
    console.error('Backup encryption failed: ' + error.message);
    process.exitCode = 1;
  });
} else {
  decrypt(inputPath, outputPath, keyPath).catch((error) => {
    console.error('Backup decryption failed: ' + error.message);
    process.exitCode = 1;
  });
}
