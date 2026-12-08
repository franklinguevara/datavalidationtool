'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { authClient } from '@/lib/auth/client';

const MIN = 16;

/**
 * Break-glass account only (P2 §1.5, §3.2; D-079): rotate the password, or reset the authenticator
 * app (within 15 minutes of signing in) and enroll it again right away.
 */
export function EmergencyAccountSecurity() {
  const router = useRouter();
  const [busy, setBusy] = useState<'password' | 'totp' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onPassword = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const formEl = ev.currentTarget;
    const form = new FormData(formEl);
    const next = String(form.get('newPassword') ?? '');
    setError(null);
    if (next.length < MIN) return setError(`The new password must be at least ${MIN} characters`);
    if (next !== String(form.get('confirm') ?? '')) return setError('The new passwords do not match');
    setBusy('password');
    try {
      const r = await authClient.changePassword({ currentPassword: String(form.get('currentPassword') ?? ''), newPassword: next, revokeOtherSessions: true });
      if (r.error) return setError(r.error.message ?? 'Password change failed');
      formEl.reset();
      toast.success('Password changed. Update it in your secrets vault.');
    } finally {
      setBusy(null);
    }
  };

  const onTotp = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const password = String(new FormData(ev.currentTarget).get('password') ?? '');
    setError(null);
    setBusy('totp');
    try {
      const r = await authClient.twoFactor.disable({ password });
      if (r.error) return setError(r.error.message ?? 'Could not reset the authenticator');
      // The account now needs a new authenticator: the setup page takes over.
      router.replace('/login/admin');
      router.refresh();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4 rounded-lg border p-4 text-sm">
      <h2 className="font-semibold">Emergency account security</h2>
      {error ? (
        <p role="alert" className="rounded border border-destructive/40 bg-destructive/5 p-3 text-destructive">
          {error}
        </p>
      ) : null}
      <form onSubmit={onPassword} className="grid max-w-sm gap-2">
        <h3 className="font-medium">Change password</h3>
        <label className="space-y-1">
          <span>Current password</span>
          <Input name="currentPassword" type="password" autoComplete="current-password" required />
        </label>
        <label className="space-y-1">
          <span>New password (at least {MIN} characters)</span>
          <Input name="newPassword" type="password" autoComplete="new-password" minLength={MIN} required />
        </label>
        <label className="space-y-1">
          <span>Confirm new password</span>
          <Input name="confirm" type="password" autoComplete="new-password" minLength={MIN} required />
        </label>
        <Button type="submit" disabled={busy !== null}>
          Change password
        </Button>
      </form>
      <form onSubmit={onTotp} className="grid max-w-sm gap-2">
        <h3 className="font-medium">Replace the authenticator app</h3>
        <p className="text-xs text-muted-foreground">
          Possible within 15 minutes of signing in. The current authenticator stops working immediately and you set up the new one on the next screen.
        </p>
        <label className="space-y-1">
          <span>Password</span>
          <Input name="password" type="password" autoComplete="current-password" required />
        </label>
        <Button type="submit" variant="outline" disabled={busy !== null}>
          Reset and enroll again
        </Button>
      </form>
    </div>
  );
}
