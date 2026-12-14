import { apiError, handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { auditCtx, auditNow } from '@/lib/repos/audit';
import { matchedKeys } from '@/lib/repos/rule-sets';
import { authorize, runScope } from '@/lib/repos/scope';
import { csvField } from '@/lib/runs/csv';
import { consume } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * `GET /api/runs/:runId/matched-keys.csv?check=<checkResultId>` (`report:export`, §7.3): the keys of the
 * identical rows of one check, when its monitor keeps them. Audited as `report.exported` like other exports.
 */
export async function GET(req: Request, ctx: RouteContext<'/api/runs/[runId]/matched-keys.csv'>) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    const scope = authorize(actor, 'report:export', await runScope((await ctx.params).runId));
    const check = new URL(req.url).searchParams.get('check');
    if (!check) return apiError(400, 'VALIDATION', 'Give the check: ?check=<check result id>');
    consume('export', actor.user?.id ?? 'system');
    const mk = await matchedKeys(scope.runId, check);
    if (!mk) return apiError(404, 'NOT_FOUND', 'No matched keys were kept for this check');
    await auditNow({
      ...auditCtx(actor, req),
      action: 'report.exported',
      buId: scope.buId,
      target: { type: 'run', id: scope.runId, label: `${scope.projectName} / ${mk.checkName}` },
      details: { format: 'matched-keys.csv', check: mk.checkName, keys: mk.keys.length, truncated: mk.truncated },
    });
    const lines = [mk.keyColumns.map(csvField).join(','), ...mk.keys.map((k) => k.map(csvField).join(','))];
    const name = mk.checkName.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 60);
    return new Response(`${lines.join('\r\n')}\r\n`, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="dvt-matched-keys-${name}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
