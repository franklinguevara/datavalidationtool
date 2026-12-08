import { SearchX } from 'lucide-react';
import Link from 'next/link';
import { EmptyState } from '@/components/states/EmptyState';
import { buttonVariants } from '@/components/ui/button';
import { t } from '@/i18n/en';

export default function NotFound() {
  return (
    <div className="mx-auto w-full max-w-xl py-12">
      <EmptyState
        Icon={SearchX}
        title={t.states.notFoundTitle}
        action={
          <Link href="/" className={buttonVariants()}>
            {t.states.notFoundAction}
          </Link>
        }
      >
        {t.states.notFoundBody}
      </EmptyState>
    </div>
  );
}
