import { readFileSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';
import { BASE_URL, E2E_PORT, e2eDatabaseUrl } from './e2e/env';

const directory = JSON.parse(readFileSync('e2e/directory.json', 'utf8')) as { tenantId: string };

/**
 * P2 §12 end-to-end journeys against a production build (`next start`, see D-081) with the test-only auth
 * bypass (NODE_ENV=test + DVT_TEST_AUTH=true, header x-dvt-test-user), a fresh `<db>_e2e`
 * database (e2e/start-server.mjs), the docker-compose fixture databases, and a fake Graph (e2e/graph-mock.mjs).
 */
export default defineConfig({
  testDir: 'e2e',
  testIgnore: 'design/**',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: { baseURL: BASE_URL, trace: 'retain-on-failure', ...devices['Desktop Chrome'] },
  webServer: {
    command: 'node e2e/start-server.mjs',
    url: `http://127.0.0.1:${E2E_PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
    env: {
      NODE_ENV: 'test',
      PORT: String(E2E_PORT),
      HOSTNAME: '127.0.0.1',
      DVT_TEST_AUTH: 'true',
      DATABASE_URL: e2eDatabaseUrl(),
      BETTER_AUTH_URL: BASE_URL,
      DVT_PUBLIC_URL: BASE_URL,
      ENTRA_TENANT_ID: directory.tenantId,
      ENTRA_CLIENT_ID: '00000000-0000-4000-8000-0000000c11e2',
      ENTRA_CLIENT_SECRET: 'e2e-secret-not-real',
      DVT_BREAKGLASS_INITIAL_PASSWORD: '',
      DVT_BOOTSTRAP_SYSTEM_ADMIN_OID: '',
      DVT_WORKER_ENABLED: 'true',
      LOG_LEVEL: 'warn',
    },
  },
});
