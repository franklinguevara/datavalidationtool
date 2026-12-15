import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { ForbiddenError } from '@/lib/authz/errors';
import { validateFlowYaml } from '@/lib/repos/flows';
import { authorize, flowScope, holdsAnywhere } from '@/lib/repos/scope';
import { flowValidateSchema, MAX_FLOW_YAML_BYTES } from '@/lib/validation/flow';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/flows/validate` (FH §2.6): `{ yaml, flowId? }` → `{ ok, errors, warnings }`; nothing is saved.
 * An editor helper like `rule-sets/validate`: the caller may edit flows somewhere. With `flowId` (needs
 * `flow:read` on it) the warnings include the problems against the monitors that use the flow.
 */
export async function POST(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    if (!holdsAnywhere(actor, 'flow:edit')) throw new ForbiddenError();
    const json = await readJson(req, MAX_FLOW_YAML_BYTES + 16 * 1024);
    if (!json.ok) return json.response;
    const parsed = flowValidateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const scope = parsed.data.flowId ? authorize(actor, 'flow:read', await flowScope(parsed.data.flowId)) : null;
    return NextResponse.json(await validateFlowYaml(parsed.data.yaml, scope?.flowDefinitionId ?? null));
  });
}
