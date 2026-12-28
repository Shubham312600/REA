import crypto from 'node:crypto';

const CIPHERTEXT_PREFIX = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

const globalCryptoState = globalThis as typeof globalThis & {
  __reaEphemeralSessionKey?: Buffer;
};

export function isPersistentEncryptionKeyConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env['REA_SESSION_ENCRYPTION_KEY'];
  return typeof raw === 'string' && raw.trim().length > 0;
}

export function deriveEncryptionKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

function getActiveEncryptionKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const raw = env['REA_SESSION_ENCRYPTION_KEY'];
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return deriveEncryptionKey(raw.trim());
  }
  if (!globalCryptoState.__reaEphemeralSessionKey) {
    globalCryptoState.__reaEphemeralSessionKey = crypto.randomBytes(32);
  }
  return globalCryptoState.__reaEphemeralSessionKey;
}

/**
 * Encrypts a session or provider token using AES-256-GCM.
 * Returns a versioned string: `v1:<iv_b64>:<authTag_b64>:<ciphertext_b64>`.
 */
export function encryptSessionToken(plaintext: string, keyOverride?: Buffer): string {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new Error('Cannot encrypt an empty session token.');
  }
  const key = keyOverride ?? getActiveEncryptionKey();
  if (key.length !== 32) {
    throw new Error('Session encryption key must be 32 bytes.');
  }
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    CIPHERTEXT_PREFIX,
    iv.toString('base64'),
    authTag.toString('base64'),
    encrypted.toString('base64'),
  ].join(':');
}

/**
 * Decrypts a versioned AES-256-GCM token envelope and verifies its authentication tag.
 */
export function decryptSessionToken(envelope: string, keyOverride?: Buffer): string {
  if (typeof envelope !== 'string' || envelope.length === 0) {
    throw new Error('Encrypted session token is empty.');
  }
  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== CIPHERTEXT_PREFIX) {
    throw new Error('Unsupported encrypted session token format.');
  }
  const iv = Buffer.from(parts[1]!, 'base64');
  const authTag = Buffer.from(parts[2]!, 'base64');
  const ciphertext = Buffer.from(parts[3]!, 'base64');

  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES || ciphertext.length === 0) {
    throw new Error('Invalid encrypted session token envelope.');
  }

  const key = keyOverride ?? getActiveEncryptionKey();
  if (key.length !== 32) {
    throw new Error('Session encryption key must be 32 bytes.');
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}
