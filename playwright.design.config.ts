import { defineConfig } from '@playwright/test';
import base from './playwright.config';

/**
 * Design screenshots (DESIGN_SPEC §9): the E2E server with seeded demo data, defects capped at 5
 * per check (to show the "capped" state with fixture data). `SHOTS=before|after npx playwright test -c playwright.design.config.ts`.
 */
export default defineConfig({
  ...base,
  testDir: 'e2e/design',
  testIgnore: undefined,
  timeout: 600_000,
  webServer: { ...base.webServer!, env: { ...(base.webServer as { env: Record<string, string> }).env, DVT_MAX_DEFECTS_STORED_PER_CHECK: '5' } } as never,
});
