import type { Metadata } from 'next';
import { PageHeader } from '@/components/shell/PageHeader';
import { t } from '@/i18n/en';
import { guard, pageActor } from '@/lib/auth/page-guard';
import { can } from '@/lib/authz/can';
import { requirePermission } from '@/lib/authz/errors';
import { env } from '@/lib/env';
import { formatDateTime } from '@/lib/format';
import { systemAdminSlots } from '@/lib/repos/users';
import { EmergencyAccountSecurity } from './EmergencyAccountSecurity';
import { TransferEntraAdmin } from './TransferEntraAdmin';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: t.admin.systemAdmins };

/** Admin → System admins (P2 §1.5): two fixed slots; only the break-glass admin can transfer the Entra slot. */
export default async function SystemAdminsPage() {
  const { actor, user } = await pageActor();
  await guard(() => requirePermission(actor, 'user:manageGlobal', {}));
  const slots = await systemAdminSlots();
  const tz = env().DVT_DEFAULT_TIMEZONE;
  const card = (title: string, s: typeof slots.entra, extra?: React.ReactNode) => (
    <div className="space-y-2 rounded-lg border p-4 text-sm">
      <h2 className="font-semibold">{title}</h2>
      {s ? (
        <dl className="grid grid-cols-[8rem_1fr] gap-y-1">
          <dt className="text-muted-foreground">Name</dt>
          <dd>{s.name}</dd>
          <dt className="text-muted-foreground">{s.authType === 'LOCAL' ? 'Username' : 'Email'}</dt>
          <dd>{s.authType === 'LOCAL' ? s.username : s.email}</dd>
          <dt className="text-muted-foreground">Status</dt>
          <dd>{s.status}</dd>
          <dt className="text-muted-foreground">Last sign-in</dt>
          <dd>{s.lastSignInAt ? formatDateTime(s.lastSignInAt, tz) : 'Never'}</dd>
        </dl>
      ) : (
        <p className="text-muted-foreground">Empty</p>
      )}
      {extra}
    </div>
  );
  return (
    <section className="max-w-4xl space-y-6">
      <PageHeader crumbs={[{ label: t.admin.title, href: '/admin' }, { label: t.admin.systemAdmins }]} title={t.admin.systemAdmins} subtitle={t.admin.subtitles.systemAdmins} />
      <p className="text-sm text-muted-foreground">DVT has exactly two System Admin slots. There is no way to add a third.</p>
      <div className="grid gap-4 md:grid-cols-2">
        {card('Break-glass (emergency) account', slots.breakGlass, <p className="text-xs text-muted-foreground">Signs in at /login/admin with a password and an authenticator app.</p>)}
        {card(
          'Entra System Admin',
          slots.entra,
          can(actor, 'system:manageAdmins', {}) ? (
            <TransferEntraAdmin />
          ) : (
            <p className="text-xs text-muted-foreground">Only the break-glass account can transfer this slot.</p>
          ),
        )}
      </div>
      {user.authType === 'LOCAL' ? <EmergencyAccountSecurity /> : null}
    </section>
  );
}
