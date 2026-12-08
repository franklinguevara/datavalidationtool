import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { requirePermission } from '@/lib/authz/errors';
import { auditCtx } from '@/lib/repos/audit';
import { createBu, listBusForActor } from '@/lib/repos/bus';
import { resolvePerson } from '@/lib/repos/users';
import { buCreateSchema } from '@/lib/validation/members';

export const dynamic = 'force-dynamic';

/** `GET /api/bus` (P2 §9, `bu:read`): the actor's BUs; every BU for System Admins. */
export async function GET(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    return NextResponse.json({ bus: await listBusForActor(actor) });
  });
}

/** `POST /api/bus` (`bu:create`, System Admin): name, optional slug/description, and the Owner (rule 3). */
export async function POST(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    requirePermission(actor, 'bu:create', {});
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = buCreateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const { owner, ...bu } = parsed.data;
    return NextResponse.json(await createBu(bu, await resolvePerson(owner), auditCtx(actor, req)), { status: 201 });
  });
}
