import { notFound } from 'next/navigation';
import { pageActor } from '@/lib/auth/page-guard';

/** `/admin/**` is for System Admins only; everyone else gets 404 (P2 §8.3, §4 rule 3). Each page checks its own permission too. */
export default async function AdminLayout({ children }: LayoutProps<'/admin'>) {
  const { actor } = await pageActor();
  if (!actor.isSystemAdmin) notFound();
  return children;
}
