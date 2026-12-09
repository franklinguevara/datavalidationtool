import { getSessionCookie } from 'better-auth/cookies';
import { NextResponse, type NextRequest } from 'next/server';
import { testAuthEnabled } from '@/lib/auth/config';
import { isPublicPath } from '@/lib/auth/paths';

/**
 * P2 §3.5: every page and API route needs a session except /login, /login/admin, /api/auth/*
 * and /api/health. This is a cheap first gate (cookie present); the session itself, the user's
 * status and permissions are checked by getActor in each route and page (P2 §4).
 * Next 16 "proxy" = middleware, Node.js runtime (D-004).
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (isPublicPath(pathname)) return NextResponse.next();
  if (getSessionCookie(request)) return NextResponse.next();
  if (testAuthEnabled() && request.headers.get('x-dvt-test-user')) return NextResponse.next();

  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in required' } }, { status: 401 });
  }
  const login = new URL('/login', request.url);
  if (pathname !== '/') login.searchParams.set('next', `${pathname}${search}`);
  return NextResponse.redirect(login);
}

export const config = {
  // Static assets need no session: the sign-in page shows the favicon and manifest too.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|manifest.webmanifest|brand/).*)'],
};
