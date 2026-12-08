import { randomUUID } from 'node:crypto';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveSignedIn, requireActor, TEST_USER_HEADER } from '@/lib/auth/actor';
import { createBreakGlassAccount } from '@/lib/auth/bootstrap';
import { getAuth } from '@/lib/auth/server';
import { ForbiddenError, UnauthenticatedError } from '@/lib/authz/errors';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';

/**
 * P2 §3.2–3.3, §10: break-glass sign-in with forced password change and TOTP, rate limits,
 * endpoint allowlist, session rules and the test-only bypass. Runs against the test database.
 */
const USERNAME = 'BreakGlass';
const INITIAL = 'initial-password-0123456789';
const NEW_PASSWORD = 'a-much-better-password-9876543210';
const IP = '198.51.100.7';

class Browser {
  cookies = new Map<string, string>();

  headers(): Headers {
    const h = new Headers({ origin: env().BETTER_AUTH_URL!, 'x-forwarded-for': IP, 'user-agent': 'vitest' });
    if (this.cookies.size) h.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    return h;
  }

  async call(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
    const headers = this.headers();
    if (body !== undefined) headers.set('content-type', 'application/json');
    const res = await getAuth().handler(
      new Request(`${env().BETTER_AUTH_URL}/api/auth${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    );
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';');
      const [name, ...rest] = pair.split('=');
      const value = rest.join('=');
      const expired = attrs.some((a) => /max-age=0/i.test(a.trim())) || value === '';
      if (expired) this.cookies.delete(name.trim());
      else this.cookies.set(name.trim(), value);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json: json as Record<string, unknown> | null };
  }
}

async function totpCode(totpURI: string): Promise<string> {
  const secret = new URL(totpURI).searchParams.get('secret')!;
  return createOTP(base32.decode(secret)).totp();
}

async function auditCount(action: string): Promise<number> {
  return prisma.auditEvent.count({ where: { action } });
}

let localUserId: string;
let totpURI: string;

beforeAll(async () => {
  await prisma.user.deleteMany({ where: { authType: 'LOCAL' } });
  await prisma.auditEvent.deleteMany({ where: { action: { startsWith: 'auth.' } } });
  expect(await createBreakGlassAccount(USERNAME, INITIAL)).toBe(true);
  localUserId = (await prisma.user.findFirstOrThrow({ where: { authType: 'LOCAL' } })).id;
});

afterAll(async () => {
  await prisma.auditEvent.deleteMany({ where: { action: { startsWith: 'auth.' } } });
});

describe('break-glass account', () => {
  it('can only exist once', async () => {
    expect(await createBreakGlassAccount('another', INITIAL)).toBe(false);
  });

  it('rejects a wrong password and audits the failure', async () => {
    const before = await auditCount('auth.signInFailed');
    const r = await new Browser().call('/sign-in/username', { username: USERNAME, password: 'wrong-password-123456' });
    expect(r.status).toBe(401);
    expect(await auditCount('auth.signInFailed')).toBe(before + 1);
    const ev = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'auth.signInFailed' }, orderBy: { occurredAt: 'desc' } });
    expect(ev).toMatchObject({ targetLabel: 'breakglass', ip: IP, actorType: 'SYSTEM' });
    expect(JSON.stringify(ev)).not.toContain('wrong-password');
  });

  it('first sign-in requires a password change and TOTP enrollment before anything else', async () => {
    const b = new Browser();
    const r = await b.call('/sign-in/username', { username: USERNAME, password: INITIAL });
    expect(r.status).toBe(200);
    const signedIn = await resolveSignedIn(b.headers());
    expect(signedIn).toMatchObject({ setupRequired: true, user: { mustChangePassword: true, twoFactorEnabled: false } });
    await expect(requireActor(new Request('http://x', { headers: b.headers() }))).rejects.toBeInstanceOf(ForbiddenError);

    // Too short (P2 §3.2: minimum 16 characters).
    expect((await b.call('/change-password', { currentPassword: INITIAL, newPassword: 'short-pw' })).status).toBe(400);
    const changed = await b.call('/change-password', { currentPassword: INITIAL, newPassword: NEW_PASSWORD, revokeOtherSessions: true });
    expect(changed.status).toBe(200);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: localUserId } })).toMatchObject({ mustChangePassword: false });
    expect(await auditCount('auth.passwordChanged')).toBe(1);

    const enable = await b.call('/two-factor/enable', { password: NEW_PASSWORD });
    expect(enable.status).toBe(200);
    totpURI = String(enable.json!.totpURI);
    expect(totpURI).toMatch(/^otpauth:\/\/totp\/DVT:/);
    expect((await resolveSignedIn(b.headers()))?.setupRequired).toBe(true); // not verified yet

    const verify = await b.call('/two-factor/verify-totp', { code: await totpCode(totpURI) });
    expect(verify.status).toBe(200);
    const done = await resolveSignedIn(b.headers());
    expect(done).toMatchObject({ setupRequired: false, actor: { isSystemAdmin: true } });
    expect(await auditCount('auth.totpEnrolled')).toBe(1);
  });

  it('later sign-ins need the password and a TOTP code, and are audited as HIGH', async () => {
    const b = new Browser();
    const r = await b.call('/sign-in/username', { username: USERNAME, password: NEW_PASSWORD });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ twoFactorRedirect: true });
    expect(await resolveSignedIn(b.headers())).toBeNull(); // no session before the code

    const bad = await b.call('/two-factor/verify-totp', { code: '000000' });
    expect(bad.status).toBe(401);

    const before = await auditCount('auth.breakGlassSignIn');
    const ok = await b.call('/two-factor/verify-totp', { code: await totpCode(totpURI) });
    expect(ok.status).toBe(200);
    const s = await resolveSignedIn(b.headers());
    expect(s).toMatchObject({ setupRequired: false, actor: { isSystemAdmin: true, user: { authType: 'LOCAL' } } });
    expect(await auditCount('auth.breakGlassSignIn')).toBe(before + 1);
    const ev = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'auth.breakGlassSignIn' }, orderBy: { occurredAt: 'desc' } });
    expect(ev).toMatchObject({ severity: 'HIGH', actorUserId: localUserId, ip: IP });

    const out = await b.call('/sign-out', {});
    expect(out.status).toBe(200);
    expect(await resolveSignedIn(b.headers())).toBeNull();
    expect(await auditCount('auth.signOut')).toBeGreaterThanOrEqual(1);
  });

  it('locks a username after 5 failures in 15 minutes, even with the right password', async () => {
    await prisma.auditEvent.deleteMany({ where: { action: 'auth.signInFailed' } });
    const attacker = new Browser();
    for (let i = 0; i < 5; i++) {
      expect((await attacker.call('/sign-in/username', { username: USERNAME, password: `nope-nope-nope-${i}` })).status).toBe(401);
    }
    const locked = await new Browser().call('/sign-in/username', { username: USERNAME, password: NEW_PASSWORD });
    expect(locked.status).toBe(429);
    // Lock expires: move the failures out of the window.
    await prisma.auditEvent.updateMany({
      where: { action: 'auth.signInFailed' },
      data: { occurredAt: new Date(Date.now() - 16 * 60_000) },
    });
    expect((await new Browser().call('/sign-in/username', { username: USERNAME, password: NEW_PASSWORD })).status).toBe(200);
  });

  it('ends break-glass sessions after 1 hour regardless of activity', async () => {
    await prisma.session.deleteMany({ where: { userId: localUserId } });
    const b = new Browser();
    await b.call('/sign-in/username', { username: USERNAME, password: NEW_PASSWORD });
    await b.call('/two-factor/verify-totp', { code: await totpCode(totpURI) });
    expect(await resolveSignedIn(b.headers())).not.toBeNull();
    await prisma.session.updateMany({ where: { userId: localUserId }, data: { createdAt: new Date(Date.now() - 61 * 60_000) } });
    expect(await resolveSignedIn(b.headers())).toBeNull();
    expect(await prisma.session.count({ where: { userId: localUserId } })).toBe(0);
  });
});

describe('break-glass password rotation and authenticator reset (P2 §1.5, D-079)', () => {
  const ROTATED = 'rotated-password-for-the-vault-2026';
  async function signedIn(password: string) {
    await prisma.session.deleteMany({ where: { userId: localUserId } });
    const b = new Browser();
    expect((await b.call('/sign-in/username', { username: USERNAME, password })).status).toBe(200);
    expect((await b.call('/two-factor/verify-totp', { code: await totpCode(totpURI) })).status).toBe(200);
    return b;
  }

  it('rotates the password (audited HIGH); the old one stops working', async () => {
    const b = await signedIn(NEW_PASSWORD);
    const before = await auditCount('auth.passwordChanged');
    const short = await b.call('/change-password', { currentPassword: NEW_PASSWORD, newPassword: 'too-short', revokeOtherSessions: true });
    expect(short.status).toBe(400);
    const r = await b.call('/change-password', { currentPassword: NEW_PASSWORD, newPassword: ROTATED, revokeOtherSessions: true });
    expect(r.status).toBe(200);
    expect(await auditCount('auth.passwordChanged')).toBe(before + 1);
    expect((await new Browser().call('/sign-in/username', { username: USERNAME, password: NEW_PASSWORD })).status).toBe(401);
    await prisma.auditEvent.deleteMany({ where: { action: 'auth.signInFailed' } });
  });

  it('resets the authenticator only from a break-glass session less than 15 minutes old, then forces enrollment', async () => {
    const anon = await new Browser().call('/two-factor/disable', { password: ROTATED });
    expect(anon.status, JSON.stringify(anon.json)).toBe(403);

    const stale = await signedIn(ROTATED);
    await prisma.session.updateMany({ where: { userId: localUserId }, data: { createdAt: new Date(Date.now() - 20 * 60_000) } });
    expect((await stale.call('/two-factor/disable', { password: ROTATED })).status).toBe(403);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: localUserId } })).twoFactorEnabled).toBe(true);

    const b = await signedIn(ROTATED);
    expect((await b.call('/two-factor/disable', { password: 'wrong-password-wrong-password' })).status).toBe(400);
    const before = await auditCount('auth.totpReset');
    expect((await b.call('/two-factor/disable', { password: ROTATED })).status).toBe(200);
    expect(await auditCount('auth.totpReset')).toBe(before + 1);
    expect(await resolveSignedIn(b.headers())).toMatchObject({ setupRequired: true });

    const enable = await b.call('/two-factor/enable', { password: ROTATED });
    expect(enable.status).toBe(200);
    totpURI = String(enable.json!.totpURI);
    expect((await b.call('/two-factor/verify-totp', { code: await totpCode(totpURI) })).status).toBe(200);
    expect(await resolveSignedIn(b.headers())).toMatchObject({ setupRequired: false });
  });
});

describe('auth endpoint allowlist', () => {
  it('answers 404 for every endpoint DVT does not use', async () => {
    const b = new Browser();
    for (const [path, body] of [
      ['/sign-up/email', { email: 'x@example.test', password: 'p'.repeat(20), name: 'x' }],
      ['/sign-in/email', { email: 'breakglass@breakglass.dvt.invalid', password: NEW_PASSWORD }],
      ['/update-user', { name: 'Mallory' }],
      ['/request-password-reset', { email: 'x@example.test' }],
      ['/list-accounts', undefined],
    ] as const) {
      expect([404], path).toContain((await b.call(path, body)).status);
    }
  });
});

describe('sessions (P2 §3.3)', () => {
  async function entraUser(status: 'ACTIVE' | 'DISABLED' = 'ACTIVE') {
    const id = randomUUID();
    await prisma.user.create({
      data: { id, name: 'Entra Person', email: `${id}@example.test`, authType: 'ENTRA', entraOid: randomUUID(), status },
    });
    return id;
  }

  it('deletes every session of a disabled user at their next request', async () => {
    const id = await entraUser();
    const token = randomUUID();
    await prisma.session.create({ data: { id: randomUUID(), token, userId: id, expiresAt: new Date(Date.now() + 3_600_000) } });
    await prisma.user.update({ where: { id }, data: { status: 'DISABLED' } });
    // A real signed session cookie, as the browser would send it.
    const ctx = await getAuth().$context;
    const cookieName = ctx.authCookies.sessionToken.name;
    const { makeSignature } = await import('better-auth/crypto');
    const signed = `${token}.${await makeSignature(token, env().BETTER_AUTH_SECRET!)}`;
    const headers = new Headers({ cookie: `${cookieName}=${encodeURIComponent(signed)}` });
    expect(await resolveSignedIn(headers)).toBeNull();
    expect(await prisma.session.count({ where: { userId: id } })).toBe(0);
  });

  it('ends Entra sessions after DVT_SESSION_MAX_HOURS', async () => {
    const id = await entraUser();
    const token = randomUUID();
    await prisma.session.create({
      data: {
        id: randomUUID(),
        token,
        userId: id,
        createdAt: new Date(Date.now() - (env().DVT_SESSION_MAX_HOURS * 60 + 1) * 60_000),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const ctx = await getAuth().$context;
    const { makeSignature } = await import('better-auth/crypto');
    const signed = `${token}.${await makeSignature(token, env().BETTER_AUTH_SECRET!)}`;
    const headers = new Headers({ cookie: `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(signed)}` });
    expect(await resolveSignedIn(headers)).toBeNull();
    expect(await prisma.session.count({ where: { userId: id } })).toBe(0);
  });

  it('test bypass: acts as the named user, never as a disabled one, and 401s without a user', async () => {
    const id = await entraUser();
    const s = await resolveSignedIn(new Headers({ [TEST_USER_HEADER]: id }));
    expect(s?.actor.user.id).toBe(id);
    await prisma.user.update({ where: { id }, data: { status: 'DISABLED' } });
    expect(await resolveSignedIn(new Headers({ [TEST_USER_HEADER]: id }))).toBeNull();
    await expect(requireActor(new Request('http://x'))).rejects.toBeInstanceOf(UnauthenticatedError);
  });
});
