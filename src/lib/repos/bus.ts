import 'server-only';
import type { Actor } from '@/lib/authz/can';
import type { BuRole } from '@/lib/authz/permissions';
import { prisma } from '@/lib/db';

export interface BuListItem {
  id: string;
  name: string;
  slug: string;
  archived: boolean;
  role: BuRole | null;
  hasOwner: boolean;
}

/**
 * BUs the actor may switch into (P2 §8.1): System Admins see every BU (archived ones flagged);
 * everyone else sees the non-archived BUs they belong to, with their role.
 */
export async function listBusForActor(actor: Actor): Promise<BuListItem[]> {
  const where = actor.isSystemAdmin ? {} : { id: { in: [...actor.memberships.keys()] }, archivedAt: null };
  const bus = await prisma.businessUnit.findMany({
    where,
    orderBy: { name: 'asc' },
    select: { id: true, name: true, slug: true, archivedAt: true, memberships: { where: { role: 'OWNER' }, select: { id: true } } },
  });
  return bus.map((b) => ({
    id: b.id,
    name: b.name,
    slug: b.slug,
    archived: b.archivedAt !== null,
    role: actor.memberships.get(b.id) ?? null,
    hasOwner: b.memberships.length > 0,
  }));
}
