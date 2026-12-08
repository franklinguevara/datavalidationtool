import { describe, expect, it } from 'vitest';
import { parseEnv } from './env';

const KEY = Buffer.alloc(32, 7).toString('base64');
const AUTH = { BETTER_AUTH_SECRET: 's'.repeat(40), BETTER_AUTH_URL: 'http://localhost:3000' };

describe('parseEnv', () => {
  it('applies defaults', () => {
    const env = parseEnv({ DATABASE_URL: 'postgresql://x', DVT_ENCRYPTION_KEY: KEY, ...AUTH });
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
      parseEnv({ DATABASE_URL: 'x', DVT_ENCRYPTION_KEY: KEY, ...AUTH, DVT_DEFAULT_TIMEZONE: 'Mars/Olympus' }),
    ).toThrow(/timezone/);
    const env = parseEnv({ DATABASE_URL: 'x', DVT_ENCRYPTION_KEY: KEY, ...AUTH, DVT_WORKER_ENABLED: 'false' });
    expect(env.DVT_WORKER_ENABLED).toBe(false);
  });

  it('applies the Phase 2 session and retention defaults', () => {
    const env = parseEnv({ DATABASE_URL: 'x', DVT_ENCRYPTION_KEY: KEY, ...AUTH });
    expect(env.DVT_SESSION_MAX_HOURS).toBe(12);
    expect(env.DVT_SESSION_IDLE_MINUTES).toBe(60);
    expect(env.DVT_ENTRA_SYNC_CRON).toBe('15 2 * * *');
    expect(env.DVT_AUDIT_RETENTION_DAYS).toBe(365);
    expect(env.DVT_DELETED_REPORT_RETENTION_DAYS).toBe(30);
    expect(env.DVT_BREAKGLASS_ENABLED).toBe(true);
  });

  it('requires the sign-in secret and URL in every environment (P2 §11)', () => {
    const base = { DATABASE_URL: 'x', DVT_ENCRYPTION_KEY: KEY };
    expect(() => parseEnv(base)).toThrow(/BETTER_AUTH_SECRET is required/);
    expect(() => parseEnv(base)).toThrow(/BETTER_AUTH_URL is required/);
    expect(() => parseEnv({ ...base, ...AUTH, BETTER_AUTH_SECRET: 'short' })).toThrow(/at least 32/);
  });

  it('refuses to start in production without Entra, break-glass and HTTPS (P2 §3, §11)', () => {
    const base = { DATABASE_URL: 'x', DVT_ENCRYPTION_KEY: KEY, NODE_ENV: 'production', ...AUTH };
    expect(() => parseEnv(base)).toThrow(/ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET are required/);
    expect(() => parseEnv(base)).toThrow(/DVT_BREAKGLASS_USERNAME is required/);
    expect(() => parseEnv({ ...base, BETTER_AUTH_URL: 'http://dvt.example.com' })).toThrow(/https/);
    expect(() => parseEnv({ ...base, BETTER_AUTH_URL: 'http://localhost:3000' })).not.toThrow(/https/);
    const ok = {
      ...base,
      BETTER_AUTH_URL: 'https://dvt.example.com',
      ENTRA_TENANT_ID: '11111111-2222-3333-4444-555555555555',
      ENTRA_CLIENT_ID: '66666666-7777-8888-9999-000000000000',
      ENTRA_CLIENT_SECRET: 'entra-secret-value',
      DVT_BREAKGLASS_USERNAME: 'breakglass',
    };
    expect(parseEnv(ok).NODE_ENV).toBe('production');
    expect(() => parseEnv({ ...ok, ENTRA_CLIENT_SECRET: '' })).toThrow(/Set all of ENTRA_TENANT_ID/);
    expect(() => parseEnv({ ...ok, ENTRA_TENANT_ID: 'contoso' })).toThrow(/GUID/);
    expect(() => parseEnv({ ...ok, DVT_BREAKGLASS_INITIAL_PASSWORD: 'too-short' })).toThrow(/at least 16/);
  });

  it('never echoes secret values in configuration errors', () => {
    const secret = 'super-secret-but-too-short';
    try {
      parseEnv({ DATABASE_URL: 'x', DVT_ENCRYPTION_KEY: KEY, ...AUTH, BETTER_AUTH_SECRET: secret.slice(0, 10), DVT_BREAKGLASS_INITIAL_PASSWORD: 'pw-12345' });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain(secret.slice(0, 10));
      expect((e as Error).message).not.toContain('pw-12345');
    }
  });

  it('refuses the test auth bypass outside NODE_ENV=test (P2 §10)', () => {
    const base = { DATABASE_URL: 'x', DVT_ENCRYPTION_KEY: KEY, ...AUTH, DVT_TEST_AUTH: 'true' };
    expect(() => parseEnv({ ...base, NODE_ENV: 'development' })).toThrow(/DVT_TEST_AUTH is only allowed/);
    expect(() => parseEnv({ ...base, NODE_ENV: 'production' })).toThrow(/DVT_TEST_AUTH is only allowed/);
    expect(() => parseEnv({ ...base, DVT_TEST_AUTH: 'false', NODE_ENV: 'production' })).toThrow(/DVT_TEST_AUTH is only allowed/);
    expect(parseEnv({ ...base, NODE_ENV: 'test' }).NODE_ENV).toBe('test');
  });
});
