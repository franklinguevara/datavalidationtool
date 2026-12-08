'use client';

import { ErrorState } from '@/components/states/ErrorState';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n/en';

/**
 * Full-page error with retry (§6.5). Server errors reach the browser without their message in
 * production (Next.js replaces it with a digest), so nothing sensitive is shown.
 */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = typeof error === 'object' && error && 'digest' in error ? String((error as { digest?: string }).digest ?? '') : '';
  return (
    <div className="mx-auto w-full max-w-xl py-12">
      <ErrorState title={t.states.errorTitle} action={<Button onClick={() => retry()}>{t.common.retry}</Button>}>
        <p>{t.states.errorBody}</p>
        {digest ? (
          <p className="mt-2 text-muted-foreground">
            {t.states.errorReference}: <code className="text-xs">{digest}</code>
          </p>
        ) : null}
      </ErrorState>
    </div>
  );
}
