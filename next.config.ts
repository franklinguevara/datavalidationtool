import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV === 'development';

/**
 * P2 §10 security headers. The CSP allows only this origin; sign-in leaves the site through a
 * top-level redirect to login.microsoftonline.com (form-action covers the OAuth POST-back).
 * Inline scripts/styles are needed by Next.js hydration and Tailwind; dev also needs eval (HMR).
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? ' ws: wss:' : ''}`,
  "form-action 'self' https://login.microsoftonline.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  ...(dev ? [] : [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]),
];

const nextConfig: NextConfig = {
  output: 'standalone',
  // DVT pages are fully dynamic admin screens; see docs/decisions.md.
  cacheComponents: false,
  poweredByHeader: false,
  // forbidden() renders src/app/forbidden.tsx with HTTP 403 (P2 §4 rule 3: 403 when visible but not allowed).
  experimental: { authInterrupts: true },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  // Native/Node-only drivers must not be bundled (SPEC §4.1).
  serverExternalPackages: ['ssh2', 'pg', 'mysql2', 'mssql', 'snowflake-sdk', 'oracledb', 'pg-boss', 'pino'],
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
};

export default nextConfig;
