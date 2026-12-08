import { guard, pageActor } from '@/lib/auth/page-guard';
import { requirePermission } from '@/lib/authz/errors';
import { listBusAdmin } from '@/lib/repos/bus';
import { BusAdmin } from './BusAdmin';

export const dynamic = 'force-dynamic';

/** Admin → Business units (P2 §8.3). */
export default async function AdminBusPage() {
  const { actor } = await pageActor();
  await guard(() => requirePermission(actor, 'bu:create', {}));
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold">Business units</h1>
      <BusAdmin bus={await listBusAdmin()} />
    </section>
  );
}
