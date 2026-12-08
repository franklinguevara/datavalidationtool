import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { acceptDefects } from '@/lib/repos/reports';
import { authorize, runScope } from '@/lib/repos/scope';
import { acceptSchema } from '@/lib/validation/reports';

/** `POST /api/runs/:runId/defects/accept` (`defect:accept`): `{ defectIds } | { checkResultId, type }`. */
export async function POST(req: Request, ctx: RouteContext<'/api/runs/[runId]/defects/accept'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'defect:accept', await runScope((await ctx.params).runId));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = acceptSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await acceptDefects(scope, parsed.data, parsed.data, auditCtx(actor, req)));
  });
}
