import 'server-only';
import { prisma } from '@/lib/db';

/** P2 §3.2: 5 failed attempts per 15 minutes per username and per IP → locked for 15 minutes. */
export const SIGN_IN_MAX_FAILURES = 5;
export const SIGN_IN_LOCK_MINUTES = 15;

/**
 * Failed sign-ins in the window, counted from the audit log (shared by every ECS task, survives
 * restarts). Returns the larger of the per-username and per-IP counts.
 */
export async function recentSignInFailures(key: { username: string | null; ip: string | null }, now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - SIGN_IN_LOCK_MINUTES * 60_000);
  const [byUser, byIp] = await Promise.all([
    key.username
      ? prisma.auditEvent.count({
          where: { action: 'auth.signInFailed', occurredAt: { gte: since }, targetType: 'username', targetLabel: key.username },
        })
      : 0,
    key.ip ? prisma.auditEvent.count({ where: { action: 'auth.signInFailed', occurredAt: { gte: since }, ip: key.ip } }) : 0,
  ]);
  return Math.max(byUser, byIp);
}
