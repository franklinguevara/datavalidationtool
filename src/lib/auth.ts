/**
 * HTTP Basic Auth (SPEC §9.1). No `server-only` import: used by `src/proxy.ts` (Node runtime).
 * Pure apart from node:crypto, so it is unit-tested directly.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

export interface AuthSettings {
  user?: string;
  password?: string;
  disabled: boolean;
  production: boolean;
}

export type AuthMode = 'basic' | 'off' | 'misconfigured';

/** basic: credentials set; off: dev without credentials, or explicit opt-out; misconfigured: prod without either. */
export function authMode(s: AuthSettings): AuthMode {
  if (s.user && s.password) return 'basic';
  if (s.user || s.password) return 'misconfigured'; // only one of the two set
  if (s.disabled || !s.production) return 'off';
  return 'misconfigured';
}

/** Startup guard message, or null when the configuration is acceptable. */
export function authConfigProblem(s: AuthSettings): string | null {
  if (Boolean(s.user) !== Boolean(s.password)) return 'Set both DVT_AUTH_USER and DVT_AUTH_PASSWORD (or neither)';
  if (authMode(s) === 'misconfigured') {
    return 'Authentication is not configured: set DVT_AUTH_USER and DVT_AUTH_PASSWORD, or DVT_AUTH_DISABLED=true when another layer (e.g. ALB OIDC) authenticates users';
  }
  return null;
}

export function authSettingsFromEnv(e: Record<string, string | undefined>): AuthSettings {
  return {
    user: e.DVT_AUTH_USER || undefined,
    password: e.DVT_AUTH_PASSWORD || undefined,
    disabled: e.DVT_AUTH_DISABLED === 'true' || e.DVT_AUTH_DISABLED === '1',
    production: e.NODE_ENV === 'production',
  };
}

/** Constant-time comparison: both sides are hashed first, so length differences leak nothing. */
function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

/** True when the `Authorization` header carries the expected Basic credentials. */
export function checkBasicAuth(header: string | null, user: string, password: string): boolean {
  if (!header) return false;
  const m = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header);
  if (!m) return false;
  const decoded = Buffer.from(m[1], 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  if (i < 0) return false;
  // Evaluate both comparisons (no short-circuit) to keep timing uniform.
  const userOk = safeEqual(decoded.slice(0, i), user);
  const passOk = safeEqual(decoded.slice(i + 1), password);
  return userOk && passOk;
}

/** Paths reachable without credentials (SPEC §9.1: only the health check). */
export const isPublicPath = (pathname: string) => pathname === '/api/health' || pathname === '/api/health/';
