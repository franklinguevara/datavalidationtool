import { NextResponse } from 'next/server';
import { handle, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { listAuditEvents } from '@/lib/repos/audit-log';
import { auditScope } from '@/lib/repos/audit-scope';
import { auditQuerySchema } from '@/lib/validation/audit';

export const dynamic = 'force-dynamic';

/** `GET /api/audit[?bu=slug&from&to&actor&action&targetType&severity&page]` (P2 §6, `audit:read`). */
export async function GET(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const parsed = auditQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!parsed.success) return validationError(parsed.error);
    const { buId } = await auditScope(actor, 'audit:read', parsed.data.bu);
    return NextResponse.json(await listAuditEvents(buId, parsed.data));
  });
}
