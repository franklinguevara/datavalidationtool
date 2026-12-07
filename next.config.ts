import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  output: 'standalone',
  // DVT pages are fully dynamic admin screens; see docs/decisions.md.
  cacheComponents: false,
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
