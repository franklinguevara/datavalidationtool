import { NextResponse } from 'next/server';
import { requireActor } from '@/lib/auth/actor';
import { ForbiddenError } from '@/lib/authz/errors';
import { holdsAnywhere } from '@/lib/repos/scope';
import { handle, readJson, validationError } from '@/lib/api';
import { pairStoredFiles } from '@/lib/projects/pairing';
import { parseSummary } from '@/lib/repos/projects';
import type { SqlParseResponse } from '@/lib/api-types';
import { sqlParseRequestSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/**
 * Parse without saving (form preview). `{ content }` parses one file; `{ source, target }` also
 * pairs them (target null = reuse the source file).
 */
export async function POST(req: Request) {
  return handle(async () => {
    // A form helper without a resource: any BU where the actor may create or edit projects.
    const { actor } = await requireActor(req);
    if (!holdsAnywhere(actor, 'project:create') && !holdsAnywhere(actor, 'project:update')) throw new ForbiddenError();
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = sqlParseRequestSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const body = parsed.data;
    const p = 'content' in body ? pairStoredFiles(body.content, null) : pairStoredFiles(body.source, body.target);
    const checks = p.source.checks.map((c) => ({
      name: c.name,
      description: c.description,
      line: c.lineStart,
      keyColumns: c.keyColumns,
      ignoreColumns: c.ignoreColumns,
      tolerance: c.tolerance,
      caseInsensitive: c.caseInsensitive,
      trim: c.trim,
      disabled: c.disabled,
    }));
    const result: SqlParseResponse = { ...parseSummary(p), checks };
    return NextResponse.json(result);
  });
}
