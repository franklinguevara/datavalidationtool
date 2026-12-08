import { AuditLogView } from '@/components/AuditLogView';
import { auditQueryFromSearchParams } from '@/lib/audit-page';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { requirePermission } from '@/lib/authz/errors';
import { env } from '@/lib/env';
import { auditFilterOptions, listAuditEvents } from '@/lib/repos/audit-log';

export const dynamic = 'force-dynamic';

/** System-wide audit log (P2 §6): System Admins only. */
export default async function AdminAuditPage({ searchParams }: PageProps<'/admin/audit'>) {
  const { actor } = await pageActor();
  await guard(() => requirePermission(actor, 'audit:read', {}));
  const query = auditQueryFromSearchParams(await searchParams);
  const [data, options] = await Promise.all([listAuditEvents(null, query), auditFilterOptions(null)]);
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold">Audit log — all business units</h1>
      <AuditLogView
        basePath="/admin/audit"
        buSlug={null}
        query={query}
        data={data}
        options={options}
        canExport={can(actor, 'audit:export', {})}
        timezone={env().DVT_DEFAULT_TIMEZONE}
        showBu
      />
    </section>
  );
}
