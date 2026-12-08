import 'server-only';
import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { getSessionCookie } from 'better-auth/cookies';
import { twoFactor, username } from 'better-auth/plugins';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { audit, auditNow, requestInfo } from '@/lib/repos/audit';
import { disabledByEntraSync } from '@/lib/repos/users';
import { MIN_LOCAL_PASSWORD_LENGTH } from './config';
import { ALLOWED_AUTH_PATHS, BREAK_GLASS_PATHS, isAllowedAuthPath } from './paths';
import { recentSignInFailures, SIGN_IN_LOCK_MINUTES, SIGN_IN_MAX_FAILURES } from './rate-limit';

/**
 * P2 §3: Better Auth with Microsoft Entra ID (single tenant) and the local break-glass account
 * (username + password + TOTP). Configured lazily so `next build` needs no runtime env (D-037).
 */
function buildAuth() {
  const e = env();
  const production = e.NODE_ENV === 'production';
  const tenantId = e.ENTRA_TENANT_ID || null;
  const entraConfigured = Boolean(tenantId && e.ENTRA_CLIENT_ID && e.ENTRA_CLIENT_SECRET);
  const idleSeconds = e.DVT_SESSION_IDLE_MINUTES * 60;

  return betterAuth({
    appName: 'DVT',
    secret: e.BETTER_AUTH_SECRET!,
    baseURL: e.BETTER_AUTH_URL!,
    basePath: '/api/auth',
    trustedOrigins: [e.BETTER_AUTH_URL!],
    // OAuth errors (e.g. tenant mismatch, disabled user) land on the sign-in page with ?error=code.
    onAPIError: { errorURL: '/login' },
    database: prismaAdapter(prisma, { provider: 'postgresql' }),
    // Break-glass only: one local account, created at boot; no sign-up, no reset by email (P2 §3.2).
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: MIN_LOCAL_PASSWORD_LENGTH,
      maxPasswordLength: 256,
    },
    socialProviders: entraConfigured
      ? {
          microsoft: {
            clientId: e.ENTRA_CLIENT_ID!,
            clientSecret: e.ENTRA_CLIENT_SECRET!,
            tenantId: tenantId!,
            prompt: 'select_account',
            disableProfilePhoto: true,
            // P2 §3.1 profile refresh: name/email from Entra on every sign-in.
            overrideUserInfoOnSignIn: true,
            mapProfileToUser: (profile) => ({
              email: String(profile.email || profile.preferred_username || profile.upn || '').toLowerCase(),
              name: profile.name,
              authType: 'ENTRA',
              entraOid: profile.oid,
              entraTenantId: profile.tid,
            }),
          },
        }
      : {},
    account: {
      // Identity is the Entra object ID (the account row's accountId), never the email (P2 §3.1).
      accountLinking: { enabled: false },
      storeStateStrategy: 'database',
    },
    session: {
      // Idle timeout: each use slides expiry; the absolute limit is enforced in getActor (P2 §3.3).
      expiresIn: idleSeconds,
      updateAge: Math.min(300, Math.floor(idleSeconds / 4)),
    },
    user: {
      changeEmail: { enabled: false },
      deleteUser: { enabled: false },
      additionalFields: {
        authType: { type: 'string', required: false, defaultValue: 'ENTRA', input: false },
        entraOid: { type: 'string', required: false, input: false },
        entraTenantId: { type: 'string', required: false, input: false },
        status: { type: 'string', required: false, defaultValue: 'ACTIVE', input: false },
        isSystemAdmin: { type: 'boolean', required: false, defaultValue: false, input: false },
        jobTitle: { type: 'string', required: false, input: false },
        department: { type: 'string', required: false, input: false },
        lastSignInAt: { type: 'date', required: false, input: false },
        mustChangePassword: { type: 'boolean', required: false, defaultValue: false, input: false },
      },
    },
    advanced: {
      useSecureCookies: production,
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure: production },
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
    },
    disabledPaths: [
      '/sign-up/email',
      '/sign-in/email',
      '/request-password-reset',
      '/reset-password',
      '/send-verification-email',
      '/verify-email',
      '/change-email',
      '/delete-user',
      '/update-user',
      '/link-social',
      '/unlink-account',
      '/get-access-token',
      '/refresh-token',
      '/two-factor/send-otp',
      '/two-factor/verify-otp',
    ],
    plugins: [
      username({ minUsernameLength: 3, maxUsernameLength: 30 }),
      twoFactor({ issuer: 'DVT', trustDeviceMaxAge: 0 }),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            // Only Entra sign-ins create users here (the break-glass account is created at boot).
            if (user.authType !== 'ENTRA' || !user.entraOid || user.entraTenantId !== tenantId) return false;
            return { data: { ...user, status: 'ACTIVE' } };
          },
        },
      },
      account: {
        // DVT never calls Graph with the user's delegated token (A9): do not keep tokens at rest.
        create: { before: async (a) => ({ data: { ...a, accessToken: null, refreshToken: null, idToken: null } }) },
        update: { before: async (a) => ({ data: { ...a, accessToken: null, refreshToken: null, idToken: null } }) },
      },
      session: {
        create: {
          before: async (session) => {
            const user = await prisma.user.findUnique({
              where: { id: session.userId },
              select: { status: true, authType: true, entraTenantId: true },
            });
            if (!user) return false;
            if (user.authType === 'ENTRA' && (!tenantId || user.entraTenantId !== tenantId)) return false;
            if (user.status === 'DISABLED') {
              // Entra only signs in enabled accounts: one the daily sync disabled comes back now (P2 §3.4).
              if (user.authType !== 'ENTRA' || !(await reactivateAfterEntraSync(session.userId))) return false;
            }
            if (user.authType === 'LOCAL' && !env().DVT_BREAKGLASS_ENABLED) return false;
            return;
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!isAllowedAuthPath(ctx.path)) throw new APIError('NOT_FOUND');
        if (BREAK_GLASS_PATHS.has(ctx.path) && !env().DVT_BREAKGLASS_ENABLED) throw new APIError('NOT_FOUND');
        if (ctx.path === '/sign-in/username' || ctx.path === '/two-factor/verify-totp') {
          const req = requestInfo(ctx.headers);
          const name = ctx.path === '/sign-in/username' ? normalizeUsername(ctx.body?.username) : null;
          const failures = await recentSignInFailures({ username: name, ip: req.ip });
          if (failures >= SIGN_IN_MAX_FAILURES) {
            throw new APIError('TOO_MANY_REQUESTS', {
              message: `Too many failed attempts. Try again in ${SIGN_IN_LOCK_MINUTES} minutes.`,
            });
          }
        }
        if (ctx.path === '/two-factor/disable') await assertRecentBreakGlassSession(ctx.headers);
        if (ctx.path === '/sign-out') await auditSignOut(ctx.headers);
      }),
      after: createAuthMiddleware(async (ctx) => {
        try {
          await afterAuthEndpoint(ctx.path, ctx.headers, ctx.body, ctx.context.returned, ctx.context.newSession, ctx.context.session?.user.id ?? null);
        } catch (err) {
          logger.error({ err: err instanceof Error ? err.message : String(err), path: ctx.path }, 'auth audit failed');
        }
      }),
    },
  });
}

function normalizeUsername(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim().toLowerCase().slice(0, 64) : null;
}

type NewSession = { session: { userId: string; token: string }; user: { id: string } & Record<string, unknown> } | null;

async function afterAuthEndpoint(
  path: string,
  headers: Headers | undefined,
  body: unknown,
  returned: unknown,
  newSession: NewSession,
  sessionUserId: string | null,
) {
  const req = requestInfo(headers);
  const failed = returned instanceof APIError || (returned instanceof Error && !newSession);

  if (path === '/sign-in/username') {
    const name = normalizeUsername((body as { username?: unknown } | undefined)?.username);
    if (failed || !newSession) {
      await auditNow({
        actor: { label: `unknown (${name ?? 'no username'})` },
        action: 'auth.signInFailed',
        target: { type: 'username', label: name },
        details: { method: 'password' },
        request: req,
      });
      return;
    }
    // With TOTP enrolled, the two-factor plugin turns this into a TOTP challenge: audited on verify.
    if (newSession.user.twoFactorEnabled) return;
    await recordSignIn(newSession.user.id, req, 'password (TOTP enrollment pending)');
    return;
  }

  if (path === '/two-factor/verify-totp') {
    // With a session cookie the account was already signed in: this verify completes TOTP
    // enrollment (the plugin swaps the session). Without one it is the second sign-in step.
    const enrolling = Boolean(headers && getSessionCookie(headers));
    if (!failed && enrolling) {
      const userId = newSession?.user.id ?? sessionUserId;
      if (userId) await auditActorEvent(prisma, userId, 'auth.totpEnrolled', req, 'HIGH');
      return;
    }
    if (failed || !newSession) {
      await auditNow({
        actor: { label: 'unknown (TOTP)' },
        action: 'auth.signInFailed',
        details: { method: 'totp' },
        request: req,
      });
      return;
    }
    await recordSignIn(newSession.user.id, req, 'password + TOTP');
    return;
  }

  if (path.startsWith('/callback/') && newSession) {
    await recordSignIn(newSession.user.id, req, 'microsoft');
    return;
  }

  if (path === '/two-factor/disable' && !failed && sessionUserId) {
    await auditActorEvent(prisma, sessionUserId, 'auth.totpReset', req, 'HIGH');
    return;
  }

  if (path === '/change-password' && !failed && sessionUserId) {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: sessionUserId }, data: { mustChangePassword: false } });
      await auditActorEvent(tx, sessionUserId, 'auth.passwordChanged', req, 'HIGH');
    });
  }
}

/** TOTP re-enrollment (D-079): only the break-glass account, signed in (with TOTP) in the last 15 minutes. */
export const TOTP_RESET_WINDOW_MINUTES = 15;
async function assertRecentBreakGlassSession(headers: Headers | undefined) {
  const s = headers ? await getAuth().api.getSession({ headers, query: { disableRefresh: true } }) : null;
  const user = s ? await prisma.user.findUnique({ where: { id: s.user.id }, select: { authType: true, twoFactorEnabled: true } }) : null;
  if (!s || !user || user.authType !== 'LOCAL' || !user.twoFactorEnabled) throw new APIError('FORBIDDEN', { message: 'Only the emergency account can reset its authenticator' });
  if (Date.now() - new Date(s.session.createdAt).getTime() > TOTP_RESET_WINDOW_MINUTES * 60_000) {
    throw new APIError('FORBIDDEN', { message: `Sign in again: the authenticator can be reset within ${TOTP_RESET_WINDOW_MINUTES} minutes of signing in` });
  }
}

async function sessionUser(headers: Headers | undefined) {
  if (!headers) return null;
  const s = await getAuth().api.getSession({ headers, query: { disableRefresh: true } });
  return s?.user ?? null;
}

async function auditSignOut(headers: Headers | undefined) {
  try {
    const user = await sessionUser(headers);
    if (user) await auditActorEvent(prisma, user.id, 'auth.signOut', requestInfo(headers));
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, 'sign-out audit failed');
  }
}

type AuditDb = Parameters<typeof import('@/lib/repos/audit').audit>[0];

async function auditActorEvent(
  db: AuditDb & Pick<typeof prisma, 'user'>,
  userId: string,
  action: string,
  request: ReturnType<typeof requestInfo>,
  severity: 'INFO' | 'HIGH' = 'INFO',
  details?: Record<string, string>,
) {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, name: true, email: true } });
  const { audit } = await import('@/lib/repos/audit');
  await audit(db, {
    actor: { label: `${u.name} <${u.email}>`, userId: u.id },
    action,
    severity,
    target: { type: 'user', id: u.id, label: u.name },
    details,
    request,
  });
}

/** Successful sign-in: INVITED → ACTIVE, lastSignInAt, audit (break-glass is HIGH, P2 §1.5). */
/** Reactivates a user whose only reason to be disabled was the Entra sync; false otherwise. */
async function reactivateAfterEntraSync(userId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    if (!(await disabledByEntraSync(tx, userId))) return false;
    const u = await tx.user.update({ where: { id: userId }, data: { status: 'ACTIVE' }, select: { name: true, email: true } });
    await audit(tx, { actor: { label: 'system' }, action: 'user.reactivated', target: { type: 'user', id: userId, label: `${u.name} <${u.email}>` }, details: { source: 'Entra sign-in', status: 'ACTIVE' } });
    return true;
  });
}

async function recordSignIn(userId: string, request: ReturnType<typeof requestInfo>, method: string) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { status: true, authType: true } });
    await tx.user.update({
      where: { id: userId },
      data: { lastSignInAt: new Date(), ...(before.status === 'INVITED' ? { status: 'ACTIVE' } : {}) },
    });
    if (before.status === 'INVITED') await auditActorEvent(tx, userId, 'user.activated', request);
    if (before.authType === 'LOCAL') {
      await auditActorEvent(tx, userId, 'auth.breakGlassSignIn', request, 'HIGH', { method });
    } else {
      await auditActorEvent(tx, userId, 'auth.signIn', request, 'INFO', { method });
    }
  });
}

type Auth = ReturnType<typeof buildAuth>;
const g = globalThis as unknown as { __dvtAuth?: Auth };

export function getAuth(): Auth {
  g.__dvtAuth ??= buildAuth();
  return g.__dvtAuth;
}

export { ALLOWED_AUTH_PATHS };
