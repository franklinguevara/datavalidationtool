import { oracleEnabled } from '@/lib/connectors/oracle';
import { env } from '@/lib/env';
import { NewProjectForm } from './NewProjectForm';

export const dynamic = 'force-dynamic';

export default function NewProjectPage() {
  return (
    <section className="mx-auto max-w-6xl space-y-6">
      <h1 className="text-2xl font-semibold">New project</h1>
      <NewProjectForm defaultTimezone={env().DVT_DEFAULT_TIMEZONE} oracleEnabled={oracleEnabled()} />
    </section>
  );
}
