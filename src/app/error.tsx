'use client';

import { Button } from '@/components/ui/button';

/**
 * Page error state. Server errors reach the browser without their message in production
 * (Next.js replaces it with a digest), so nothing sensitive is shown.
 */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = typeof error === 'object' && error && 'digest' in error ? String((error as { digest?: string }).digest ?? '') : '';
  return (
    <div role="alert" className="mx-auto max-w-lg space-y-3 rounded-lg border border-status-fail/40 bg-status-fail-bg p-6 text-status-fail">
      <h1 className="text-lg font-semibold">Something went wrong</h1>
      <p className="text-sm">
        The page could not be loaded. If the app database is restarting, trying again in a moment usually works.
        {digest && <> Reference: <code className="text-xs">{digest}</code> (search the server logs for it).</>}
      </p>
      <Button onClick={() => retry()}>Try again</Button>
    </div>
  );
}
