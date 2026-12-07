import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { createProject, listProjects } from '@/lib/projects/service';
import { projectCreateSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

export async function GET() {
  return handle(async () => NextResponse.json({ projects: await listProjects() }));
}

export async function POST(req: Request) {
  return handle(async () => {
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = projectCreateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json(await createProject(parsed.data), { status: 201 });
  });
}
