import { randomUUID } from 'node:crypto';
import { TEST_USER_HEADER } from '@/lib/auth/actor';
import { prisma } from '@/lib/db';

/**
 * Test users for the P2 §10 auth bypass. Only one Entra System Admin can exist (D-046), so every
 * test file shares it.
 */
export async function systemAdminId(): Promise<string> {
  const existing = await prisma.user.findFirst({ where: { authType: 'ENTRA', isSystemAdmin: true }, select: { id: true } });
  if (existing) return existing.id;
  const id = randomUUID();
  await prisma.user.create({
    data: { id, name: 'Test System Admin', email: `sysadmin-${id}@example.test`, authType: 'ENTRA', entraOid: randomUUID(), status: 'ACTIVE', isSystemAdmin: true },
  });
  return id;
}

export async function createUser(name: string, status: 'ACTIVE' | 'DISABLED' | 'INVITED' = 'ACTIVE'): Promise<string> {
  const id = randomUUID();
  await prisma.user.create({
    data: { id, name, email: `${name.toLowerCase().replace(/\W+/g, '-')}-${id}@example.test`, authType: 'ENTRA', entraOid: randomUUID(), status },
  });
  return id;
}

/** Headers that make a request act as `userId` (null = anonymous). */
export function as(userId: string | null, extra: Record<string, string> = {}): Record<string, string> {
  return userId ? { [TEST_USER_HEADER]: userId, ...extra } : { ...extra };
}
