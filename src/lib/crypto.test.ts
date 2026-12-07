import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decrypt, decryptOptional, encrypt, encryptOptional, parseKey } from './crypto';

const key = randomBytes(32);
const otherKey = randomBytes(32);

describe('crypto (AES-256-GCM, v1 format)', () => {
  it('round-trips text, including unicode and empty strings', () => {
    for (const plain of [
      's3cr3t!',
      '',
      'contraseña 🔑',
      '-----BEGIN PRIVATE KEY-----\nMIIE…\n-----END PRIVATE KEY-----\n',
    ]) {
      expect(decrypt(encrypt(plain, key), key)).toBe(plain);
    }
  });

  it('uses the v1:{iv}:{authTag}:{ciphertext} format with base64 parts and a fresh IV', () => {
    const a = encrypt('pw', key);
    const b = encrypt('pw', key);
    expect(a).not.toBe(b);
    const parts = a.split(':');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('v1');
    expect(Buffer.from(parts[1], 'base64')).toHaveLength(12);
    expect(Buffer.from(parts[2], 'base64')).toHaveLength(16);
    expect(a).not.toContain('pw');
  });

  it('fails on tampered ciphertext, IV or tag', () => {
    const enc = encrypt('hello world', key);
    const [v, iv, tag, ct] = enc.split(':');
    const flip = (b64: string) => {
      const buf = Buffer.from(b64, 'base64');
      buf[0] ^= 0xff;
      return buf.toString('base64');
    };
    for (const bad of [
      [v, iv, tag, flip(ct)],
      [v, flip(iv), tag, ct],
      [v, iv, flip(tag), ct],
    ]) {
      expect(() => decrypt(bad.join(':'), key)).toThrow(/decrypt/i);
    }
  });

  it('fails with the wrong key', () => {
    expect(() => decrypt(encrypt('pw', key), otherKey)).toThrow(/decrypt/i);
  });

  it('rejects malformed or unknown-version values without echoing them', () => {
    for (const bad of ['plain-password', 'v2:a:b:c', 'v1:a:b', '']) {
      try {
        decrypt(bad, key);
        expect.unreachable();
      } catch (e) {
        expect((e as Error).message).toMatch(/decrypt/i);
        if (bad) expect((e as Error).message).not.toContain(bad);
      }
    }
  });

  it('handles optional values', () => {
    expect(encryptOptional(null, key)).toBeNull();
    expect(encryptOptional(undefined, key)).toBeNull();
    expect(decryptOptional(null, key)).toBeNull();
    expect(decryptOptional(encryptOptional('x', key), key)).toBe('x');
  });

  it('parses a base64 key and refuses the wrong length', () => {
    expect(parseKey(key.toString('base64'))).toEqual(key);
    expect(() => parseKey(randomBytes(16).toString('base64'))).toThrow(/32 bytes/);
  });

  it('uses DVT_ENCRYPTION_KEY from the environment by default', () => {
    const prev = process.env.DVT_ENCRYPTION_KEY;
    process.env.DVT_ENCRYPTION_KEY = key.toString('base64');
    try {
      expect(decrypt(encrypt('env-key'), key)).toBe('env-key');
    } finally {
      process.env.DVT_ENCRYPTION_KEY = prev;
    }
  });
});
