import 'server-only';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Secrets at rest (SPEC §9.2): AES-256-GCM, stored as `v1:{iv}:{authTag}:{ciphertext}` (base64 parts).
 * Errors never include plaintext, ciphertext or key material.
 */

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export function parseKey(base64: string): Buffer {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32) throw new Error('DVT_ENCRYPTION_KEY must decode (base64) to exactly 32 bytes');
  return key;
}

let cached: { raw: string; key: Buffer } | undefined;

function defaultKey(): Buffer {
  const raw = process.env.DVT_ENCRYPTION_KEY;
  if (!raw) throw new Error('DVT_ENCRYPTION_KEY is not set');
  if (cached?.raw !== raw) cached = { raw, key: parseKey(raw) };
  return cached.key;
}

export function encrypt(plaintext: string, key: Buffer = defaultKey()): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':');
}

export function decrypt(value: string, key: Buffer = defaultKey()): string {
  const parts = value.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('Failed to decrypt secret: unsupported format');
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('Failed to decrypt secret: unsupported format');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Failed to decrypt secret: wrong key or corrupted value');
  }
}

export function encryptOptional(plaintext: string | null | undefined, key?: Buffer): string | null {
  return plaintext === null || plaintext === undefined ? null : encrypt(plaintext, key);
}

export function decryptOptional(value: string | null | undefined, key?: Buffer): string | null {
  return value === null || value === undefined ? null : decrypt(value, key);
}
