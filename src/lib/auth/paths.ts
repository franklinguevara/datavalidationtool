/**
 * Better Auth endpoints DVT exposes under /api/auth (allowlist; everything else answers 404).
 * Pure module, unit-tested.
 */
export const ALLOWED_AUTH_PATHS: ReadonlySet<string> = new Set([
  '/ok',
  '/error',
  '/get-session',
  '/sign-out',
  // Microsoft Entra ID (P2 §3.1)
  '/sign-in/social',
  '/callback/microsoft',
  // Break-glass (P2 §3.2): password, forced change, TOTP enrollment and verification
  '/sign-in/username',
  '/change-password',
  '/two-factor/enable',
  '/two-factor/get-totp-uri',
  '/two-factor/verify-totp',
  // Break-glass TOTP re-enrollment from Admin → Emergency account (D-079)
  '/two-factor/disable',
]);

/** Endpoints that only serve the break-glass account; 404 when DVT_BREAKGLASS_ENABLED=false. */
export const BREAK_GLASS_PATHS: ReadonlySet<string> = new Set([
  '/sign-in/username',
  '/change-password',
  '/two-factor/enable',
  '/two-factor/get-totp-uri',
  '/two-factor/verify-totp',
  '/two-factor/disable',
]);

/** `path` is Better Auth's endpoint path, e.g. "/callback/:id" for the OAuth callback. */
export function isAllowedAuthPath(path: string | undefined): boolean {
  if (!path) return false;
  if (path === '/callback/:id') return true; // only the configured provider (microsoft) exists
  return ALLOWED_AUTH_PATHS.has(path);
}

/** Pages and API paths reachable without a session (P2 §3.5). */
export function isPublicPath(pathname: string): boolean {
  return (
    pathname === '/login' ||
    pathname === '/login/admin' ||
    pathname === '/api/health' ||
    pathname === '/api/auth' ||
    pathname.startsWith('/api/auth/')
  );
}
