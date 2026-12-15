import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { authorize, suggestionScope } from '@/lib/repos/scope';
import { snoozeSuggestion } from '@/lib/repos/suggestions';
import { suggestionSnoozeSchema } from '@/lib/validation/decisions';

export const dynamic = 'force-dynamic';

/** `POST /api/suggestions/:id/snooze` (`suggestion:review`, MR §9.4): `{ days? }` (default 30). */
export async function POST(req: Request, ctx: RouteContext<'/api/suggestions/[id]/snooze'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'suggestion:review', await suggestionScope((await ctx.params).id));
    const json = await readJson(req, undefined, { allowEmpty: true });
    if (!json.ok) return json.response;
    const parsed = suggestionSnoozeSchema.safeParse(json.body ?? {});
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await snoozeSuggestion(scope, parsed.data.days, auditCtx(actor, req)));
  });
}
