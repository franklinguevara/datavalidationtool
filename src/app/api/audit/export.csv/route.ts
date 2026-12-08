import { handle, validationError } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx, auditNow } from '@/lib/repos/audit';
import { auditCsv } from '@/lib/repos/audit-log';
import { auditScope } from '@/lib/repos/audit-scope';
import { auditQuerySchema } from '@/lib/validation/audit';
import { consume } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/** `GET /api/audit/export.csv` with the same filters (P2 §6, `audit:export`); the export itself is audited. */
export async function GET(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const parsed = auditQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!parsed.success) return validationError(parsed.error);
    const { buId, buSlug } = await auditScope(actor, 'audit:export', parsed.data.bu);
    consume('export', actor.user?.id ?? 'system');
    const filters = Object.fromEntries(Object.entries(parsed.data).filter(([k]) => k !== 'page'));
    await auditNow({ ...auditCtx(actor, req), action: 'audit.exported', buId, target: { type: 'audit' }, details: { filters } });
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '');
    return new Response(auditCsv(buId, parsed.data), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="dvt-audit-${buSlug ?? 'all'}-${stamp}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
