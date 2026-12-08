import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { can } from '@/lib/authz/can';
import { PERMISSION_NAMES } from '@/lib/authz/permissions';
import { listBusForActor } from '@/lib/repos/bus';
import { buScopeBySlug } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/me[?bu=slug]` (P2 §9): the signed-in user, System Admin flag, memberships and, for the
 * given BU, the permissions held there (drives UI visibility only; every endpoint checks again).
 */
export async function GET(req: Request) {
  return handle(async () => {
    const { actor, user } = await requireActor(req);
    const bus = await listBusForActor(actor);
    const slug = new URL(req.url).searchParams.get('bu');
    const scope = slug ? await buScopeBySlug(slug) : null;
    const visible = scope && bus.some((b) => b.id === scope.buId);
    return NextResponse.json({
      user: { id: user.id, name: user.name, email: user.email, authType: user.authType, jobTitle: user.jobTitle },
      isSystemAdmin: actor.isSystemAdmin,
      memberships: bus.filter((b) => b.role).map((b) => ({ buId: b.id, slug: b.slug, name: b.name, role: b.role })),
      currentBu:
        scope && visible
          ? { id: scope.buId, slug: scope.buSlug, role: actor.memberships.get(scope.buId) ?? null, permissions: PERMISSION_NAMES.filter((p) => can(actor, p, scope)) }
          : null,
    });
  });
}
