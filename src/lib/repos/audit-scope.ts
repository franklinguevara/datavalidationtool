import 'server-only';
import type { Actor } from '@/lib/authz/can';
import { requirePermission } from '@/lib/authz/errors';
import type { Permission } from '@/lib/authz/permissions';
import { authorize, buScopeBySlug } from './scope';

/**
 * Audit log scope (P2 §6, `audit:read`/`audit:export` are BU-or-global): `?bu=slug` → that BU
 * (BU Owner/Admin, or System Admin); no BU → the whole log, System Admins only.
 * Returns the BU ID to filter by, or null for everything.
 */
export async function auditScope(actor: Actor, permission: Permission, slug: string | undefined): Promise<{ buId: string | null; buSlug: string | null }> {
  if (slug) {
    const scope = authorize(actor, permission, await buScopeBySlug(slug));
    return { buId: scope.buId, buSlug: scope.buSlug };
  }
  requirePermission(actor, permission, {});
  return { buId: null, buSlug: null };
}
