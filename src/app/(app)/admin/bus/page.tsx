import type { Metadata } from 'next';
import { PageHeader } from '@/components/shell/PageHeader';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { requirePermission } from '@/lib/authz/errors';
import { listBusAdmin } from '@/lib/repos/bus';
import { BusAdmin } from './BusAdmin';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.admin.bus };

/** Admin → Business units (P2 §8.3). */
export default async function AdminBusPage() {
  const { actor } = await pageActor();
  await guard(() => requirePermission(actor, 'bu:create', {}));
  return (
    <section className="space-y-6">
      <PageHeader crumbs={[{ label: t.admin.title, href: '/admin' }, { label: t.admin.bus }]} title={t.admin.bus} subtitle={t.admin.subtitles.bus} />
      <BusAdmin bus={await listBusAdmin()} />
    </section>
  );
}
