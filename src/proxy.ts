import { NextResponse, type NextRequest } from 'next/server';
import { authMode, authSettingsFromEnv, checkBasicAuth, isPublicPath } from '@/lib/auth';

/**
 * SPEC §9.1: HTTP Basic Auth on every route except /api/health (D-004: Next 16 "proxy" = middleware).
 * Runs in the Node.js runtime, so env is read per request and node:crypto is available.
 */
export function proxy(request: NextRequest) {
  if (isPublicPath(request.nextUrl.pathname)) return NextResponse.next();
  const settings = authSettingsFromEnv(process.env);
  const mode = authMode(settings);
  if (mode === 'off') return NextResponse.next();
  if (mode === 'misconfigured') {
    // The server refuses to boot in this state (instrumentation); this is a second line of defense.
    return NextResponse.json(
      { error: { code: 'AUTH_NOT_CONFIGURED', message: 'Authentication is not configured on this server' } },
      { status: 503 },
    );
  }
  if (checkBasicAuth(request.headers.get('authorization'), settings.user!, settings.password!)) return NextResponse.next();
  return new NextResponse(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }), {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="Data Validation Tool", charset="UTF-8"', 'Content-Type': 'application/json' },
  });
}
