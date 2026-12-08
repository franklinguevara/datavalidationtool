import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { requirePermission } from '@/lib/authz/errors';
import { listAllUsers } from '@/lib/repos/users';

export const dynamic = 'force-dynamic';

/** `GET /api/admin/users` (`user:manageGlobal`). */
export async function GET(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    requirePermission(actor, 'user:manageGlobal', {});
    return NextResponse.json({ users: await listAllUsers() });
  });
}
