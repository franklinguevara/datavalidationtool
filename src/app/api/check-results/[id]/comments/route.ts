import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { createComment, listComments } from '@/lib/repos/reports';
import { authorize, checkResultScope } from '@/lib/repos/scope';
import { commentCreateSchema } from '@/lib/validation/reports';

/** `GET /api/check-results/:id/comments` (`report:read`): the check thread and every defect thread. */
export async function GET(req: Request, ctx: RouteContext<'/api/check-results/[id]/comments'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'report:read', await checkResultScope((await ctx.params).id));
    return NextResponse.json({ comments: await listComments(scope.checkResultId, actor.user?.id ?? null) });
  });
}

/** `POST /api/check-results/:id/comments` (`defect:comment`): `{ body, defectId? }`. */
export async function POST(req: Request, ctx: RouteContext<'/api/check-results/[id]/comments'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'defect:comment', await checkResultScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = commentCreateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await createComment(scope, parsed.data.body, parsed.data.defectId, auditCtx(actor, req)), { status: 201 });
  });
}
