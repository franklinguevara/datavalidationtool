/**
 * P2 §3, §10, §11: authentication configuration checks. Pure (no I/O): used by env parsing at boot
 * and unit-tested directly. Messages name variables, never values.
 */

export interface AuthConfigInput {
  nodeEnv: 'development' | 'production' | 'test';
  betterAuthSecret?: string;
  betterAuthUrl?: string;
  entraTenantId?: string;
  entraClientId?: string;
  entraClientSecret?: string;
  breakGlassUsername?: string;
  breakGlassInitialPassword?: string;
  testAuth?: string;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MIN_LOCAL_PASSWORD_LENGTH = 16;

/** Every configuration problem, or an empty list. */
export function authConfigProblems(c: AuthConfigInput): string[] {
  const problems: string[] = [];
  const production = c.nodeEnv === 'production';

  // P2 §10: the test-only bypass can never be switched on outside tests.
  if (c.testAuth && c.nodeEnv !== 'test') {
    problems.push('DVT_TEST_AUTH is only allowed when NODE_ENV=test; remove it');
  }

  if (!c.betterAuthSecret) problems.push('BETTER_AUTH_SECRET is required (at least 32 random bytes: `openssl rand -base64 32`)');
  else if (c.betterAuthSecret.length < 32) problems.push('BETTER_AUTH_SECRET must be at least 32 characters');

  if (!c.betterAuthUrl) problems.push('BETTER_AUTH_URL is required (the public base URL, e.g. https://dvt.example.com)');
  else if (production && !c.betterAuthUrl.startsWith('https://') && !isLocalhostUrl(c.betterAuthUrl)) {
    problems.push('BETTER_AUTH_URL must use https:// in production (secure cookies and the Entra redirect URI)');
  }

  const entra = [c.entraTenantId, c.entraClientId, c.entraClientSecret];
  const entraSet = entra.filter(Boolean).length;
  if (entraSet > 0 && entraSet < 3) {
    problems.push('Set all of ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET (or none outside production)');
  } else if (entraSet === 0 && production) {
    problems.push('ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET are required in production');
  }
  if (c.entraTenantId && !GUID.test(c.entraTenantId)) problems.push('ENTRA_TENANT_ID must be the directory (tenant) ID, a GUID');
  if (c.entraClientId && !GUID.test(c.entraClientId)) problems.push('ENTRA_CLIENT_ID must be the application (client) ID, a GUID');

  if (production && !c.breakGlassUsername) problems.push('DVT_BREAKGLASS_USERNAME is required in production');
  if (c.breakGlassUsername && !/^[a-zA-Z0-9_.-]{3,30}$/.test(c.breakGlassUsername)) {
    problems.push('DVT_BREAKGLASS_USERNAME must be 3–30 characters: letters, digits, "_", "." or "-"');
  }
  if (c.breakGlassInitialPassword && c.breakGlassInitialPassword.length < MIN_LOCAL_PASSWORD_LENGTH) {
    problems.push(`DVT_BREAKGLASS_INITIAL_PASSWORD must be at least ${MIN_LOCAL_PASSWORD_LENGTH} characters`);
  }
  return problems;
}

/** Browsers treat http://localhost as a secure context, so Secure cookies still work there (local image tests). */
function isLocalhostUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

/** True when the test-only bypass is active (P2 §10). */
export function testAuthEnabled(e: Record<string, string | undefined> = process.env): boolean {
  return e.NODE_ENV === 'test' && e.DVT_TEST_AUTH === 'true';
}
