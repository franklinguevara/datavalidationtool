import 'server-only';
import { randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { prisma } from '@/lib/db';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { auditNow } from '@/lib/repos/audit';

/**
 * P2 §1.5 first boot:
 * - creates the break-glass account (LOCAL System Admin) from DVT_BREAKGLASS_USERNAME and
 *   DVT_BREAKGLASS_INITIAL_PASSWORD, with a forced password change and TOTP enrollment;
 * - assigns the Entra System Admin from DVT_BOOTSTRAP_SYSTEM_ADMIN_OID while that slot is empty.
 * Idempotent; safe on every boot and on several ECS tasks at once (unique indexes, D-046).
 */
export async function bootstrapAccounts(): Promise<void> {
  await ensureBreakGlass();
  await ensureEntraSystemAdmin();
}

async function ensureBreakGlass(): Promise<void> {
  const e = env();
  const existing = await prisma.user.findFirst({ where: { authType: 'LOCAL' }, select: { id: true, username: true } });
  if (existing) {
    if (e.DVT_BREAKGLASS_USERNAME && existing.username !== e.DVT_BREAKGLASS_USERNAME.toLowerCase()) {
      logger.warn('DVT_BREAKGLASS_USERNAME differs from the existing break-glass account; the existing account is kept');
    }
    return;
  }
  if (!e.DVT_BREAKGLASS_USERNAME) {
    logger.warn('No break-glass account: set DVT_BREAKGLASS_USERNAME and DVT_BREAKGLASS_INITIAL_PASSWORD');
    return;
  }
  if (!e.DVT_BREAKGLASS_INITIAL_PASSWORD) {
    const msg = 'DVT_BREAKGLASS_INITIAL_PASSWORD is required on first boot to create the break-glass account';
    if (e.NODE_ENV === 'production') throw new Error(msg);
    logger.warn(msg);
    return;
  }
  const created = await createBreakGlassAccount(e.DVT_BREAKGLASS_USERNAME, e.DVT_BREAKGLASS_INITIAL_PASSWORD);
  if (created) logger.info('break-glass account created; it must change its password and enroll TOTP at first sign-in');
}

/**
 * Creates the one local System Admin account. Returns false when another local account already
 * exists (the unique index allows only one, D-046).
 */
export async function createBreakGlassAccount(displayUsername: string, initialPassword: string): Promise<boolean> {
  const username = displayUsername.toLowerCase();
  const id = randomUUID();
  const password = await hashPassword(initialPassword);
  try {
    await prisma.$transaction(async (tx) => {
      await tx.user.create({
        data: {
          id,
          name: 'Emergency admin',
          email: `${username}@breakglass.dvt.invalid`,
          emailVerified: true,
          username,
          displayUsername,
          authType: 'LOCAL',
          status: 'ACTIVE',
          isSystemAdmin: true,
          mustChangePassword: true,
        },
      });
      await tx.account.create({
        data: { id: randomUUID(), accountId: id, providerId: 'credential', userId: id, password },
      });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return false; // another task created it first
    throw err;
  }
  await auditNow({
    actor: { label: 'system' },
    action: 'user.invited',
    severity: 'HIGH',
    target: { type: 'user', id, label: 'Emergency admin' },
    details: { authType: 'LOCAL', reason: 'break-glass account created' },
  });
  return true;
}

async function ensureEntraSystemAdmin(): Promise<void> {
  const e = env();
  const oid = e.DVT_BOOTSTRAP_SYSTEM_ADMIN_OID?.toLowerCase();
  if (!oid || !e.ENTRA_TENANT_ID) return;
  const slotTaken = await prisma.user.findFirst({ where: { authType: 'ENTRA', isSystemAdmin: true }, select: { id: true } });
  if (slotTaken) return;
  try {
    const user = await prisma.$transaction(async (tx) => {
      let u = await tx.user.findUnique({ where: { entraOid: oid }, select: { id: true, name: true } });
      if (u) {
        await tx.user.update({ where: { id: u.id }, data: { isSystemAdmin: true } });
      } else {
        const id = randomUUID();
        // Name and email are filled in from Entra at first sign-in (overrideUserInfoOnSignIn).
        u = await tx.user.create({
          data: {
            id,
            name: 'Entra System Admin',
            email: `${oid}@entra.dvt.invalid`,
            authType: 'ENTRA',
            entraOid: oid,
            entraTenantId: e.ENTRA_TENANT_ID,
            status: 'INVITED',
            isSystemAdmin: true,
          },
          select: { id: true, name: true },
        });
        await tx.account.create({ data: { id: randomUUID(), accountId: oid, providerId: 'microsoft', userId: id } });
      }
      return u;
    });
    await auditNow({
      actor: { label: 'system' },
      action: 'system.adminTransferred',
      severity: 'HIGH',
      target: { type: 'user', id: user.id, label: user.name },
      details: { source: 'DVT_BOOTSTRAP_SYSTEM_ADMIN_OID' },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return;
    throw err;
  }
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code: unknown }).code === 'P2002';
}
