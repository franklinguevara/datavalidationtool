import type { Metadata } from 'next';
import { AuditLogView } from '@/components/AuditLogView';
import { PageHeader } from '@/components/shell/PageHeader';
import { t } from '@/i18n/en';
import { auditQueryFromSearchParams } from '@/lib/audit-page';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { env } from '@/lib/env';
import { auditFilterOptions, listAuditEvents } from '@/lib/repos/audit-log';
import { buDisplayName } from '@/lib/repos/bus';
import { authorize, buScopeBySlug } from '@/lib/repos/scope';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.audit.title };

/** BU audit log (P2 §6): BU Owners and Admins (and System Admins). */
export default async function BuAuditPage({ params, searchParams }: PageProps<'/bu/[slug]/audit'>) {
  const { slug } = await params;
  const { actor } = await pageActor();
  const scope = await guard(async () => authorize(actor, 'audit:read', await buScopeBySlug(slug)));
  const query = auditQueryFromSearchParams(await searchParams);
  const [data, options, bu] = await Promise.all([listAuditEvents(scope.buId, query), auditFilterOptions(scope.buId), buDisplayName(scope.buId)]);
  const buName = bu || slug;
  return (
    <section className="space-y-6">
      <PageHeader crumbs={[{ label: buName, href: `/bu/${slug}/projects` }, { label: t.audit.title }]} title={t.audit.title} subtitle={t.audit.subtitle} />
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
