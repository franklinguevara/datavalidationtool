import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { projectTimezone } from '@/lib/repos/projects';
import { authorize, projectScope } from '@/lib/repos/scope';
import { bulkTriage } from '@/lib/repos/triage';
import { bulkTriageSchema } from '@/lib/validation/flow';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/flow-instances/bulk-triage` (`triage:update` on the project, FH §6.1): `{ projectId, filter, set, expected }`
 * changes the open triage items of the orders a board filter matches (by customer, region, rule…), at most 1,000.
 * The project comes from the database (the body's id is only a target to check, P2 §4 rule 2).
 */
export async function POST(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const json = await readJson(req, 32 * 1024);
    if (!json.ok) return json.response;
    const parsed = bulkTriageSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const scope = authorize(actor, 'triage:update', await projectScope(parsed.data.projectId));
    return NextResponse.json(await bulkTriage(scope, parsed.data, await projectTimezone(scope.projectId), auditCtx(actor, req)));
  });
}
