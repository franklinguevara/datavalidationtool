import 'server-only';
import { forbidden, notFound, redirect } from 'next/navigation';
import { ForbiddenError, NotFoundError } from '@/lib/authz/errors';
import { currentSignedIn, type SignedIn } from './actor';

/** Server components: the signed-in, usable actor; otherwise redirect to sign-in or break-glass setup. */
export async function pageActor(): Promise<SignedIn> {
  const s = await currentSignedIn();
  if (!s) redirect('/login');
  if (s.setupRequired) redirect('/login/admin');
  return s;
}

/** Runs an authorization step for a page: NotFoundError → 404 page, ForbiddenError → 403 page (P2 §4). */
export async function guard<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    if (e instanceof ForbiddenError) forbidden();
    throw e;
  }
}
