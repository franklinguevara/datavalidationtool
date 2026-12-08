import { cn } from 'cn';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Loading skeletons that match the final layout (§6.5). Pages keep their authorization check
 * outside any Suspense boundary so out-of-reach URLs still answer a real HTTP 404 (D-080, D-086);
 * the data-heavy parts render inside <Suspense fallback={<…Skeleton/>}>.
 */
export function TableSkeleton({ rows = 6, columns = 5, className }: { rows?: number; columns?: number; className?: string }) {
  return (
    <div role="status" aria-label="Loading" className={cn('overflow-hidden rounded-md border bg-surface', className)}>
      <div className="flex gap-4 border-b bg-surface-sunken px-4 py-3">
        {Array.from({ length: columns }, (_, i) => (
          <Skeleton key={i} className="h-3 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex gap-4 border-b px-4 py-3.5 last:border-0">
          {Array.from({ length: columns }, (_, i) => (
            <Skeleton key={i} className={cn('h-4 flex-1', i === 0 && 'flex-[2]')} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function CardsSkeleton({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <div role="status" aria-label="Loading" className={cn('grid gap-4 sm:grid-cols-2 lg:grid-cols-5', className)}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-3 rounded-md border bg-surface p-4">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-7 w-16" />
        </div>
      ))}
    </div>
  );
}

export function BannerSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="space-y-4 rounded-md border bg-surface p-6">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-4 w-2/3" />
      <div className="flex gap-6">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-32" />
      </div>
    </div>
  );
}
