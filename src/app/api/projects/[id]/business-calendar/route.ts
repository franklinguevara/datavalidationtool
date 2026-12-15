import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { getBusinessCalendar, updateBusinessCalendar } from '@/lib/repos/readiness';
import { authorize, projectScope } from '@/lib/repos/scope';
import { businessCalendarSchema } from '@/lib/validation/flow';

export const dynamic = 'force-dynamic';

/** `GET /api/projects/:id/business-calendar` (`flow:read`, FH §5): workdays, holidays, zone, the Delayed triage switch. */
export async function GET(req: Request, ctx: RouteContext<'/api/projects/[id]/business-calendar'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:read', await projectScope((await ctx.params).id));
    return NextResponse.json(await getBusinessCalendar(scope.projectId));
  });
}

/** `PUT /api/projects/:id/business-calendar` (`flow:edit`): new triage due dates use it; audited. */
export async function PUT(req: Request, ctx: RouteContext<'/api/projects/[id]/business-calendar'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'flow:edit', await projectScope((await ctx.params).id));
    const json = await readJson(req, 32 * 1024);
    if (!json.ok) return json.response;
    const parsed = businessCalendarSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await updateBusinessCalendar(scope, parsed.data, auditCtx(actor, req)));
  });
}
