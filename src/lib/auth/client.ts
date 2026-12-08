'use client';
import { twoFactorClient, usernameClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

/** Browser client for /api/auth (same origin). */
export const authClient = createAuthClient({
  basePath: '/api/auth',
  plugins: [usernameClient(), twoFactorClient()],
});
