/** Only same-site relative paths are allowed as post-sign-in destinations (no open redirects). */
export function safeNextPath(v: unknown): string {
  if (typeof v !== 'string' || !v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\')) return '/';
  if (v.startsWith('/login') || v.startsWith('/api/')) return '/';
  return v.slice(0, 2048);
}
