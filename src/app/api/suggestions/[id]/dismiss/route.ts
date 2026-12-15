import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { authorize, suggestionScope } from '@/lib/repos/scope';
import { dismissSuggestion } from '@/lib/repos/suggestions';
import { suggestionDismissSchema } from '@/lib/validation/decisions';

export const dynamic = 'force-dynamic';

/** `POST /api/suggestions/:id/dismiss` (`suggestion:review`, MR §9.4): `{ reason }`; muted until its evidence doubles. */
export async function POST(req: Request, ctx: RouteContext<'/api/suggestions/[id]/dismiss'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'suggestion:review', await suggestionScope((await ctx.params).id));
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = suggestionDismissSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await dismissSuggestion(scope, parsed.data.reason, auditCtx(actor, req)));
  });
}
