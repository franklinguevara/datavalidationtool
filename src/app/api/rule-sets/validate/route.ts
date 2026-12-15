import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { ForbiddenError } from '@/lib/authz/errors';
import { validateRuleSetYaml } from '@/lib/repos/rule-sets';
import { authorize, holdsAnywhere, ruleSetScope } from '@/lib/repos/scope';
import { MAX_RULE_SET_BYTES, ruleSetValidateSchema } from '@/lib/validation/rule-set';

export const dynamic = 'force-dynamic';

/**
 * `POST /api/rule-sets/validate` (§6.6): `{ yaml, ruleSetId? }` → `{ ok, errors, warnings }`; nothing is saved.
 * An editor helper without a resource, like `sql/parse`: the caller may create or edit rule sets in some
 * project. With `ruleSetId` the caller needs `ruleSet:read` on it and also gets the warnings about checks
 * and columns its monitors don't have.
 */
export async function POST(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    if (!holdsAnywhere(actor, 'ruleSet:create') && !holdsAnywhere(actor, 'ruleSet:update')) throw new ForbiddenError();
    const json = await readJson(req, MAX_RULE_SET_BYTES + 16 * 1024);
    if (!json.ok) return json.response;
    const parsed = ruleSetValidateSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const scope = parsed.data.ruleSetId ? authorize(actor, 'ruleSet:read', await ruleSetScope(parsed.data.ruleSetId)) : null;
    return NextResponse.json(await validateRuleSetYaml(parsed.data.yaml, scope?.ruleSetId ?? null));
  });
}
