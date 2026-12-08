import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';

export default function Forbidden() {
  return (
    <section className="mx-auto max-w-md space-y-4 py-16 text-center">
      <h1 className="text-2xl font-semibold">You don&apos;t have permission</h1>
      <p className="text-sm text-muted-foreground">Your role in this business unit does not allow this. Ask a BU Owner or Admin if you need access.</p>
      <Link href="/" className={buttonVariants({ variant: 'outline' })}>
        Go to start page
      </Link>
    </section>
  );
}
