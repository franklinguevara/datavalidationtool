import { describe, expect, it } from 'vitest';
import { parseEnv } from './env';

const KEY = Buffer.alloc(32, 7).toString('base64');

describe('parseEnv', () => {
  it('applies defaults', () => {
    const env = parseEnv({ DATABASE_URL: 'postgresql://x', DVT_ENCRYPTION_KEY: KEY });
    expect(env.DVT_DEFAULT_TIMEZONE).toBe('UTC');
    expect(env.DVT_WORKER_ENABLED).toBe(true);
    expect(env.DVT_MAX_ROWS_PER_CHECK).toBe(500_000);
    expect(env.DVT_MAX_DEFECTS_STORED_PER_CHECK).toBe(10_000);
  });

  it('fails fast on a missing DATABASE_URL', () => {
    expect(() => parseEnv({ DVT_ENCRYPTION_KEY: KEY })).toThrow(/DATABASE_URL/);
  });

  it('fails on a missing or wrong-size encryption key without echoing it', () => {
    expect(() => parseEnv({ DATABASE_URL: 'x' })).toThrow(/DVT_ENCRYPTION_KEY/);
    const bad = Buffer.alloc(16, 1).toString('base64');
    try {
      parseEnv({ DATABASE_URL: 'x', DVT_ENCRYPTION_KEY: bad });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toMatch(/32 bytes/);
      expect((e as Error).message).not.toContain(bad);
    }
  });

  it('rejects an invalid timezone and parses booleans', () => {
    expect(() =>
      parseEnv({ DATABASE_URL: 'x', DVT_ENCRYPTION_KEY: KEY, DVT_DEFAULT_TIMEZONE: 'Mars/Olympus' }),
    ).toThrow(/timezone/);
    const env = parseEnv({ DATABASE_URL: 'x', DVT_ENCRYPTION_KEY: KEY, DVT_WORKER_ENABLED: 'false' });
    expect(env.DVT_WORKER_ENABLED).toBe(false);
  });

  it('refuses to start in production without auth unless explicitly disabled (SPEC §9.1)', () => {
    const base = { DATABASE_URL: 'postgresql://x', DVT_ENCRYPTION_KEY: KEY, NODE_ENV: 'production' };
    expect(() => parseEnv(base)).toThrow(/DVT_AUTH_DISABLED=true/);
    expect(parseEnv({ ...base, DVT_AUTH_DISABLED: 'true' }).DVT_AUTH_DISABLED).toBe(true);
    expect(parseEnv({ ...base, DVT_AUTH_USER: 'admin', DVT_AUTH_PASSWORD: 'pw-123' }).DVT_AUTH_USER).toBe('admin');
    expect(() => parseEnv({ ...base, DVT_AUTH_USER: 'admin' })).toThrow(/both/);
    expect(() => parseEnv({ ...base, DVT_AUTH_PASSWORD: 'pw-123' })).toThrow(/both/);
    expect(() => parseEnv({ ...base, DVT_AUTH_PASSWORD: 'pw-123' })).not.toThrow(/pw-123/);
    expect(parseEnv({ ...base, NODE_ENV: 'development' }).NODE_ENV).toBe('development');
  });
});
