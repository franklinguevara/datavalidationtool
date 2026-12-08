import { describe, expect, it } from 'vitest';
import { isAllowedAuthPath, isPublicPath } from './paths';

describe('auth path allowlist', () => {
  it('allows only the endpoints DVT uses', () => {
    for (const p of ['/sign-in/social', '/callback/:id', '/sign-in/username', '/two-factor/verify-totp', '/two-factor/disable', '/sign-out', '/get-session']) {
      expect(isAllowedAuthPath(p)).toBe(true);
    }
    for (const p of ['/sign-up/email', '/sign-in/email', '/update-user', '/delete-user', '/link-social', '/reset-password', '/two-factor/send-otp', '/two-factor/verify-backup-code', '/list-accounts', undefined]) {
      expect(isAllowedAuthPath(p)).toBe(false);
    }
  });
});

describe('public paths (P2 §3.5)', () => {
  it('are exactly /login, /login/admin, /api/auth/* and /api/health', () => {
    for (const p of ['/login', '/login/admin', '/api/health', '/api/auth/sign-in/social', '/api/auth/callback/microsoft']) {
      expect(isPublicPath(p)).toBe(true);
    }
    for (const p of ['/', '/no-access', '/login/admin/x', '/api/healthz', '/api/projects', '/api/authx', '/bu/default/projects']) {
      expect(isPublicPath(p)).toBe(false);
    }
  });
});
