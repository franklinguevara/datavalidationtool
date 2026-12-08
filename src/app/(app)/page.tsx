import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { LAST_BU_COOKIE } from '@/components/RememberBu';
import { pageActor } from '@/lib/auth/page-guard';
import { listBusForActor } from '@/lib/repos/bus';
import { ROLE_LABELS } from '@/lib/format';

export const dynamic = 'force-dynamic';

/** After sign-in (P2 §8.1): the last-used BU, or the only BU, or a BU picker. */
export default async function StartPage() {
  const { actor } = await pageActor();
  const bus = await listBusForActor(actor);
  const open = bus.filter((b) => !b.archived);
  const last = (await cookies()).get(LAST_BU_COOKIE)?.value;
  const lastBu = open.find((b) => b.slug === last);
  if (lastBu) redirect(`/bu/${lastBu.slug}/projects`);
  if (open.length === 1) redirect(`/bu/${open[0].slug}/projects`);

  return (
    <section className="mx-auto max-w-xl space-y-4">
      <h1 className="text-2xl font-semibold">Choose a business unit</h1>
      {bus.length === 0 ? (
        <p className="text-sm text-muted-foreground">There are no business units yet.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {bus.map((b) => (
            <li key={b.id}>
              <Link href={`/bu/${b.slug}/projects`} className="flex items-center justify-between px-4 py-3 hover:bg-muted">
                <span className="font-medium">{b.name}</span>
                <span className="text-sm text-muted-foreground">
                  {b.archived ? 'Archived · ' : ''}
                  {b.role ? ROLE_LABELS[b.role] : 'System Admin'}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
