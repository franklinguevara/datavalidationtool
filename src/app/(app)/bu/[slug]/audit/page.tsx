import { AuditLogView } from '@/components/AuditLogView';
import { auditQueryFromSearchParams } from '@/lib/audit-page';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { env } from '@/lib/env';
import { auditFilterOptions, listAuditEvents } from '@/lib/repos/audit-log';
import { authorize, buScopeBySlug } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';

/** BU audit log (P2 §6): BU Owners and Admins (and System Admins). */
export default async function BuAuditPage({ params, searchParams }: PageProps<'/bu/[slug]/audit'>) {
  const { slug } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'audit:read', await buScopeBySlug(slug)));
  const query = auditQueryFromSearchParams(await searchParams);
  const [data, options] = await Promise.all([listAuditEvents(scope.buId, query), auditFilterOptions(scope.buId)]);
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold">Audit log</h1>
      <AuditLogView
        basePath={`/bu/${slug}/audit`}
        buSlug={slug}
        query={query}
        data={data}
        options={options}
        canExport={can(actor, 'audit:export', scope)}
        timezone={env().DVT_DEFAULT_TIMEZONE}
        showBu={false}
      />
    </section>
  );
}
