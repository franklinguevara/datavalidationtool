import { randomUUID } from 'node:crypto';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { hashPassword } from 'better-auth/crypto';
import { expect, test } from '@playwright/test';
import { sql } from './support';

/**
 * P2 §3.2 in a real browser: the break-glass first sign-in goes credentials → forced password
 * change → TOTP enrollment → app. Regression: the form used to stay on the credentials step after
 * a successful sign-in because it ignored the refreshed `setup` prop.
 */
const USERNAME = 'breakglass';
const INITIAL = 'e2e-initial-password-0123456789';
const NEW_PASSWORD = 'e2e-new-password-9876543210abcdef';

test.beforeAll(async () => {
  // The e2e server starts without a break-glass account (DVT_BREAKGLASS_INITIAL_PASSWORD is empty);
  // create one the way src/lib/auth/bootstrap.ts does. Only one LOCAL account may exist (D-046).
  await sql(`DELETE FROM "user" WHERE "authType" = 'LOCAL'`);
  const id = randomUUID();
  await sql(
    `INSERT INTO "user" (id, name, email, "emailVerified", username, "displayUsername", "authType", status, "isSystemAdmin", "mustChangePassword", "createdAt", "updatedAt")
     VALUES ($1, 'Emergency admin', $2, true, $3, $3, 'LOCAL', 'ACTIVE', true, true, now(), now())`,
    [id, `${USERNAME}@breakglass.dvt.invalid`, USERNAME],
  );
  await sql(
    `INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt") VALUES ($1, $2, 'credential', $2, $3, now(), now())`,
    [randomUUID(), id, await hashPassword(INITIAL)],
  );
});

test('break-glass first sign-in: password change, TOTP enrollment, then the app', async ({ browser }) => {
  // A plain context: no test-auth header, so this is the real Better Auth session flow.
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto('/login/admin');

  await p.getByLabel('Username').fill(USERNAME);
  await p.getByLabel('Password', { exact: true }).fill(INITIAL);
  await p.getByRole('button', { name: 'Continue' }).click();

  // Forced password change (the step the bug skipped).
  await expect(p.getByLabel('Current (initial) password')).toBeVisible();
  await p.getByLabel('Current (initial) password').fill(INITIAL);
  await p.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await p.getByLabel('Repeat new password').fill(NEW_PASSWORD);
  await p.getByRole('button', { name: 'Change password' }).click();

  // TOTP enrollment.
  await p.getByRole('button', { name: 'Start setup' }).click();
  const secret = (await p.getByLabel('Setup key').innerText()).replace(/\s/g, '');
  expect(secret).toMatch(/^[A-Z2-7]+=*$/);
  await p.getByLabel('Authenticator code').fill(await createOTP(base32.decode(secret)).totp());
  await p.getByRole('button', { name: 'Finish setup' }).click();

  // Signed in: away from the sign-in pages.
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  const [user] = await sql<{ mustChangePassword: boolean; twoFactorEnabled: boolean }>(
    `SELECT "mustChangePassword", "twoFactorEnabled" FROM "user" WHERE username = $1`,
    [USERNAME],
  );
  expect(user).toEqual({ mustChangePassword: false, twoFactorEnabled: true });
  await ctx.close();
});

test('the sign-in page gets its icon and manifest without a session', async ({ request }) => {
  for (const path of ['/icon.svg', '/manifest.webmanifest']) {
    const r = await request.get(path, { maxRedirects: 0 });
    expect(r.status(), path).toBe(200);
  }
});
