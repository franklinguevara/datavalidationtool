import { NextResponse } from 'next/server';
import { apiError, handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { createProject, listProjects } from '@/lib/repos/projects';
import { authorize, buScopeById, buScopeBySlug } from '@/lib/repos/scope';
import { projectCreateSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** `GET /api/projects?bu=slug` — projects of one BU; Report Readers see only assigned ones (P2 §4, §9). */
export async function GET(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const slug = new URL(req.url).searchParams.get('bu');
    if (!slug) return apiError(400, 'VALIDATION_ERROR', 'Query parameter "bu" (business unit slug) is required');
    const scope = authorize(actor, 'bu:read', await buScopeBySlug(slug));
    // Any member may list; Readers get only their assigned projects (P2 §1.3 project:read 'assigned').
    const readerOnly = !actor.isSystemAdmin && actor.memberships.get(scope.buId) === 'READER';
    const projectIds = readerOnly ? (actor.readerProjectIds.get(scope.buId) ?? new Set<string>()) : null;
    return NextResponse.json({ projects: await listProjects({ buId: scope.buId, projectIds }) });
  });
}

export async function POST(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = projectCreateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const scope = authorize(actor, 'project:create', await buScopeById(parsed.data.buId));
    return NextResponse.json(await createProject(parsed.data, scope.buId, auditCtx(actor, req)), { status: 201 });
  });
}
