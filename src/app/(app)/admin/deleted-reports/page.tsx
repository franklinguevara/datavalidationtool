import { guard, pageActor } from '@/lib/auth/page-guard';
import { requirePermission } from '@/lib/authz/errors';
import { env } from '@/lib/env';
import { listDeletedRuns } from '@/lib/repos/reports';
import { DeletedReports } from './DeletedReports';

export const dynamic = 'force-dynamic';

/** Admin → Deleted reports (P2 §5.3, A6): restore within DVT_DELETED_REPORT_RETENTION_DAYS. */
export default async function DeletedReportsPage() {
  const { actor } = await pageActor();
  await guard(() => requirePermission(actor, 'user:manageGlobal', {}));
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold">Deleted reports</h1>
      <p className="text-sm text-muted-foreground">
        Deleted run reports can be restored for {env().DVT_DELETED_REPORT_RETENTION_DAYS} days; after that they are purged with their defects, comments and sign-offs.
      </p>
      <DeletedReports runs={await listDeletedRuns()} timezone={env().DVT_DEFAULT_TIMEZONE} />
    </section>
  );
}
