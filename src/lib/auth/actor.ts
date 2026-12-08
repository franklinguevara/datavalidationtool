import 'server-only';
import { cache } from 'react';
import { headers as nextHeaders } from 'next/headers';
import type { Actor } from '@/lib/authz/can';
import { ForbiddenError, UnauthenticatedError } from '@/lib/authz/errors';
import type { BuRole } from '@/lib/authz/permissions';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { testAuthEnabled } from './config';
import { getAuth } from './server';

/** Test-only header naming the DVT user a request acts as (P2 §10; NODE_ENV=test + DVT_TEST_AUTH=true). */
export const TEST_USER_HEADER = 'x-dvt-test-user';
export const BREAK_GLASS_SESSION_HOURS = 1;

export interface SignedIn {
  actor: Actor & { user: NonNullable<Actor['user']> };
  user: {
    id: string;
    name: string;
    email: string;
    authType: 'ENTRA' | 'LOCAL';
    isSystemAdmin: boolean;
    mustChangePassword: boolean;
    twoFactorEnabled: boolean;
    jobTitle: string | null;
    breakGlassNoticeSeenAt: Date | null;
  };
  /** Break-glass account that still has to change its password or enroll TOTP (P2 §1.5). */
  setupRequired: boolean;
}

const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  authType: true,
  status: true,
  isSystemAdmin: true,
  mustChangePassword: true,
  twoFactorEnabled: true,
  jobTitle: true,
  breakGlassNoticeSeenAt: true,
  memberships: { select: { buId: true, role: true } },
  projectAccess: { select: { projectId: true, project: { select: { buId: true } } } },
} as const;

async function loadUser(userId: string) {
  return prisma.user.findUnique({ where: { id: userId }, select: USER_SELECT });
}

function toSignedIn(u: NonNullable<Awaited<ReturnType<typeof loadUser>>>): SignedIn {
  const memberships = new Map<string, BuRole>(u.memberships.map((m) => [m.buId, m.role]));
  const readerProjectIds = new Map<string, Set<string>>();
  for (const a of u.projectAccess) {
    // Assignments only count while the user is a Reader of that project's BU (P2 §1.4 rule 6).
    if (memberships.get(a.project.buId) !== 'READER') continue;
    if (!readerProjectIds.has(a.project.buId)) readerProjectIds.set(a.project.buId, new Set());
    readerProjectIds.get(a.project.buId)!.add(a.projectId);
  }
  const user = { id: u.id, name: u.name, email: u.email, authType: u.authType };
  return {
    actor: { user, isSystemAdmin: u.isSystemAdmin, memberships, readerProjectIds },
    user: {
      ...user,
      isSystemAdmin: u.isSystemAdmin,
      mustChangePassword: u.mustChangePassword,
      twoFactorEnabled: Boolean(u.twoFactorEnabled),
      jobTitle: u.jobTitle,
      breakGlassNoticeSeenAt: u.breakGlassNoticeSeenAt,
    },
    setupRequired: u.authType === 'LOCAL' && (u.mustChangePassword || !u.twoFactorEnabled),
  };
}

/**
 * P2 §3.3: resolve the signed-in user for a request. Loads status, memberships and Reader
 * assignments fresh on every request (no stale permissions). Disabled users and sessions past
 * the absolute lifetime are deleted and treated as signed out.
 */
export async function resolveSignedIn(headers: Headers): Promise<SignedIn | null> {
  if (testAuthEnabled()) {
    const testUser = headers.get(TEST_USER_HEADER);
    if (testUser) {
      const u = await loadUser(testUser);
      return u && u.status !== 'DISABLED' ? toSignedIn(u) : null;
    }
  }

  const result = await getAuth().api.getSession({ headers });
  if (!result) return null;
  const { session } = result;
  const u = await loadUser(session.userId);
  if (!u || u.status === 'DISABLED') {
    await prisma.session.deleteMany({ where: { userId: session.userId } });
    return null;
  }
  const maxHours = u.authType === 'LOCAL' ? BREAK_GLASS_SESSION_HOURS : env().DVT_SESSION_MAX_HOURS;
  if (Date.now() - new Date(session.createdAt).getTime() > maxHours * 3_600_000) {
    await prisma.session.deleteMany({ where: { id: session.id } });
    logger.info({ userId: u.id }, 'session ended: absolute lifetime reached');
    return null;
  }
  if (u.authType === 'LOCAL' && !env().DVT_BREAKGLASS_ENABLED) return null;
  return toSignedIn(u);
}

const perRequest = new WeakMap<Request, Promise<SignedIn | null>>();

/** Route handlers: the signed-in user for this request (cached per request), or null. */
export function signedInFor(req: Request): Promise<SignedIn | null> {
  let p = perRequest.get(req);
  if (!p) {
    p = resolveSignedIn(req.headers);
    perRequest.set(req, p);
  }
  return p;
}

/** Server components: the signed-in user for the current request (cached per request). */
export const currentSignedIn = cache(async (): Promise<SignedIn | null> => resolveSignedIn(await nextHeaders()));

function assertUsable(s: SignedIn | null): SignedIn {
  if (!s) throw new UnauthenticatedError();
  if (s.setupRequired) throw new ForbiddenError('Finish the emergency account setup first (change password and enroll TOTP)');
  return s;
}

/** Route handlers: the actor, or 401 (no session) / 403 (break-glass setup unfinished). */
export async function requireActor(req: Request): Promise<SignedIn> {
  return assertUsable(await signedInFor(req));
}
