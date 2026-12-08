import { RememberBu } from '@/components/RememberBu';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { authorize, buScopeBySlug } from '@/lib/repos/scope';

/** Every /bu/{slug}/… page: the BU must be visible to the actor (404 otherwise, P2 §4 rule 3). */
export default async function BuLayout({ children, params }: LayoutProps<'/bu/[slug]'>) {
  const { slug } = await params;
  const { actor } = await pageActor();
  await guard(async () => authorize(actor, 'bu:read', await buScopeBySlug(slug)));
  return (
    <>
      <RememberBu slug={slug} />
      {children}
    </>
  );
}
