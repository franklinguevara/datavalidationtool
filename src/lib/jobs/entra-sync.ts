import 'server-only';
import { prisma } from '@/lib/db';
import { directoryConfigured, getDirectoryUsers } from '@/lib/directory/graph';
import { logger } from '@/lib/logger';
import { audit, auditNow, SYSTEM_AUDIT } from '@/lib/repos/audit';
import { disabledByEntraSync } from '@/lib/repos/users';

export interface EntraSyncResult {
  checked: number;
  disabled: number;
  reactivated: number;
  updated: number;
  skipped: number;
}

/**
 * Daily Entra sync (P2 §3.4): for every DVT user with an Entra object ID, read `accountEnabled`,
 * name and mail through Graph `$batch`. Disabled or deleted in Entra → DISABLED, sessions deleted,
 * `user.disabledByEntraSync`. Enabled again → back to ACTIVE/INVITED, but only if the sync (not an
 * admin) disabled them. Memberships are kept. Writes a `directory.synced` summary (status page).
 */
export async function syncEntraUsers(): Promise<EntraSyncResult> {
  const result: EntraSyncResult = { checked: 0, disabled: 0, reactivated: 0, updated: 0, skipped: 0 };
  if (!directoryConfigured()) {
    logger.info('entra sync skipped: directory not configured');
    return result;
  }
  try {
    const users = await prisma.user.findMany({
      where: { authType: 'ENTRA', entraOid: { not: null } },
      select: { id: true, entraOid: true, name: true, email: true, status: true, jobTitle: true, department: true, lastSignInAt: true },
    });
    const dir = await getDirectoryUsers(users.map((u) => u.entraOid!));
    for (const u of users) {
      if (!dir.has(u.entraOid!)) {
        result.skipped++; // lookup failed for another reason: try again next run
        continue;
      }
      result.checked++;
      const d = dir.get(u.entraOid!) ?? null;
      const label = `${u.name} <${u.email}>`;
      try {
        await prisma.$transaction(async (tx) => {
          if (!d || !d.enabled) {
            if (u.status === 'DISABLED') return;
            await tx.user.update({ where: { id: u.id }, data: { status: 'DISABLED' } });
            await tx.session.deleteMany({ where: { userId: u.id } });
            await audit(tx, { ...SYSTEM_AUDIT, action: 'user.disabledByEntraSync', target: { type: 'user', id: u.id, label }, details: { reason: d ? 'disabled in Entra' : 'not found in Entra' } });
            result.disabled++;
            return;
          }
          const profile: Record<string, string | null> = {};
          if (d.name !== u.name) profile.name = d.name;
          if (d.jobTitle !== u.jobTitle) profile.jobTitle = d.jobTitle;
          if (d.department !== u.department) profile.department = d.department;
          const email = d.email?.toLowerCase();
          if (email && email !== u.email && !(await tx.user.findUnique({ where: { email }, select: { id: true } }))) profile.email = email;
          if (u.status === 'DISABLED' && (await disabledByEntraSync(tx, u.id))) {
            const status = u.lastSignInAt ? 'ACTIVE' : 'INVITED';
            await tx.user.update({ where: { id: u.id }, data: { ...profile, status } });
            await audit(tx, { ...SYSTEM_AUDIT, action: 'user.reactivated', target: { type: 'user', id: u.id, label }, details: { source: 'Entra sync', status } });
            result.reactivated++;
          } else if (Object.keys(profile).length) {
            await tx.user.update({ where: { id: u.id }, data: profile });
            result.updated++;
          }
        });
      } catch (err) {
        result.skipped++;
        logger.error({ userId: u.id, err: err instanceof Error ? err.message : String(err) }, 'entra sync: user update failed');
      }
    }
    await auditNow({ ...SYSTEM_AUDIT, action: 'directory.synced', target: { type: 'directory' }, details: { ...result } });
    logger.info({ ...result }, 'entra sync finished');
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err: message }, 'entra sync failed; retrying at the next scheduled time');
    await auditNow({ ...SYSTEM_AUDIT, action: 'directory.syncFailed', target: { type: 'directory' }, details: { error: message.slice(0, 300) } }).catch(() => undefined);
    return result;
  }
}

/** Status page: the last sync summary or failure. */
export async function lastEntraSync() {
  const e = await prisma.auditEvent.findFirst({
    where: { action: { in: ['directory.synced', 'directory.syncFailed'] } },
    orderBy: { occurredAt: 'desc' },
    select: { action: true, occurredAt: true, details: true },
  });
  return e ? { ok: e.action === 'directory.synced', at: e.occurredAt.toISOString(), details: e.details } : null;
}
