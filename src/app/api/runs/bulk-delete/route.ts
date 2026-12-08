import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { NotFoundError } from '@/lib/authz/errors';
import { softDeleteRuns } from '@/lib/repos/reports';
import { authorize, runScope } from '@/lib/repos/scope';
import { bulkDeleteSchema } from '@/lib/validation/reports';

/**
 * `POST /api/runs/bulk-delete` (`report:delete` on every run): `{ runIds }`. All or nothing:
 * a run outside the actor's reach fails the whole request with 404, one not deletable with 403.
 */
export async function POST(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = bulkDeleteSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const ids = [...new Set(parsed.data.runIds)];
    const scopes = await Promise.all(ids.map((id) => runScope(id)));
    if (scopes.some((s) => !s)) throw new NotFoundError();
    // Visibility first (404 for any), then permission (403), so nothing leaks about runs out of reach.
    for (const s of scopes) authorize(actor, 'report:read', s);
    const allowed = scopes.map((s) => authorize(actor, 'report:delete', s));
    return NextResponse.json({ deleted: await softDeleteRuns(allowed, auditCtx(actor, req)) });
  });
}
