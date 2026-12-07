import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';

export default function NotFound() {
  return (
    <div className="mx-auto max-w-lg space-y-3 rounded-lg border border-dashed p-6 text-center">
      <h1 className="text-lg font-semibold">Not found</h1>
      <p className="text-sm text-muted-foreground">This project or run does not exist. It may have been deleted, or removed by run retention.</p>
      <Link href="/" className={buttonVariants({ variant: 'outline' })}>
        Back to projects
      </Link>
    </div>
  );
}
