import { NextResponse } from 'next/server';
import { handle, readJson, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx } from '@/lib/repos/audit';
import { requirePermission } from '@/lib/authz/errors';
import { resolvePerson, transferEntraSystemAdmin } from '@/lib/repos/users';
import { systemAdminTransferSchema } from '@/lib/validation/members';

/** `POST /api/admin/system-admins/transfer` (`system:manageAdmins`, break-glass admin): new Entra System Admin. */
export async function POST(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    requirePermission(actor, 'system:manageAdmins', {});
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = systemAdminTransferSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    await transferEntraSystemAdmin(await resolvePerson(parsed.data), auditCtx(actor, req));
    return NextResponse.json({ ok: true });
  });
}
