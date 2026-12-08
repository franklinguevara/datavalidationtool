import { NextResponse } from 'next/server';
import { handle, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { ForbiddenError } from '@/lib/authz/errors';
import { searchDirectory } from '@/lib/directory/graph';
import { holdsAnywhere } from '@/lib/repos/scope';
import { directoryQuerySchema } from '@/lib/validation/members';
import { consume } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/** `GET /api/directory/users?q=` (`user:readDirectory`: BU Owners/Admins anywhere, System Admins). */
export async function GET(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    if (!holdsAnywhere(actor, 'user:readDirectory')) throw new ForbiddenError();
    consume('directory', actor.user?.id ?? 'system');
    const parsed = directoryQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!parsed.success) return validationError(parsed.error);
    return NextResponse.json({ users: await searchDirectory(parsed.data.q) });
  });
}
