import { describe, expect, it } from 'vitest';
import { authConfigProblem, authMode, authSettingsFromEnv, checkBasicAuth, isPublicPath } from './auth';

const basic = (s: string) => `Basic ${Buffer.from(s).toString('base64')}`;

describe('basic auth', () => {
  it('accepts only the exact credentials', () => {
    expect(checkBasicAuth(basic('admin:s3cret:with:colons'), 'admin', 's3cret:with:colons')).toBe(true);
    expect(checkBasicAuth(basic('admin:wrong'), 'admin', 's3cret')).toBe(false);
    expect(checkBasicAuth(basic('Admin:s3cret'), 'admin', 's3cret')).toBe(false);
    expect(checkBasicAuth(basic('admin:s3cret'), 'admin', 's3cret')).toBe(true);
    expect(checkBasicAuth('basic   ' + Buffer.from('admin:s3cret').toString('base64'), 'admin', 's3cret')).toBe(true);
  });

  it('rejects missing, malformed and non-Basic headers', () => {
    for (const h of [null, '', 'Bearer abc', 'Basic', 'Basic !!!', basic('no-colon')]) {
      expect(checkBasicAuth(h, 'admin', 's3cret')).toBe(false);
    }
  });

  it('only /api/health is public', () => {
    expect(isPublicPath('/api/health')).toBe(true);
    expect(isPublicPath('/api/healthz')).toBe(false);
    expect(isPublicPath('/api/health/../projects')).toBe(false);
    expect(isPublicPath('/')).toBe(false);
  });
});

describe('auth configuration (startup guard)', () => {
  const prod = { production: true, disabled: false };
  it('production requires credentials or an explicit opt-out', () => {
    expect(authMode(prod)).toBe('misconfigured');
    expect(authConfigProblem(prod)).toMatch(/DVT_AUTH_DISABLED=true/);
    expect(authMode({ ...prod, disabled: true })).toBe('off');
    expect(authMode({ ...prod, user: 'a', password: 'b' })).toBe('basic');
    expect(authConfigProblem({ ...prod, user: 'a', password: 'b' })).toBeNull();
  });

  it('development without credentials is open; half-configured credentials are always an error', () => {
    expect(authMode({ production: false, disabled: false })).toBe('off');
    expect(authConfigProblem({ production: false, disabled: false, user: 'a' })).toMatch(/both/);
    expect(authMode({ production: false, disabled: true, password: 'b' })).toBe('misconfigured');
  });

  it('reads env, treating empty strings as unset', () => {
    expect(authSettingsFromEnv({ NODE_ENV: 'production', DVT_AUTH_USER: '', DVT_AUTH_DISABLED: '1' })).toEqual({
      user: undefined,
      password: undefined,
      disabled: true,
      production: true,
    });
  });
});
