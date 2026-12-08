import { ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { EmptyState } from '@/components/states/EmptyState';
import { buttonVariants } from '@/components/ui/button';
import { t } from '@/i18n/en';

export default function Forbidden() {
  return (
    <div className="mx-auto w-full max-w-xl py-12">
      <EmptyState
        Icon={ShieldAlert}
        title={t.states.forbiddenTitle}
        action={
          <Link href="/" className={buttonVariants({ variant: 'outline' })}>
            {t.states.notFoundAction}
          </Link>
        }
      >
        {t.states.forbiddenBody}
      </EmptyState>
    </div>
  );
}
