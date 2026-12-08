'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { authClient } from '@/lib/auth/client';

type Setup = { mustChangePassword: boolean; needsTotp: boolean } | null;
type Step = 'credentials' | 'totp' | 'password' | 'enroll' | 'enroll-verify';

const MIN = 16;

function firstStep(setup: Setup): Step {
  if (!setup) return 'credentials';
  if (setup.mustChangePassword) return 'password';
  return 'enroll';
}

function secretFromUri(uri: string): string {
  try {
    return new URL(uri).searchParams.get('secret') ?? '';
  } catch {
    return '';
  }
}

export function BreakGlassForm({ setup }: { setup: Setup }) {
  const [step, setStep] = useState<Step>(firstStep(setup));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsTotp, setNeedsTotp] = useState(setup?.needsTotp ?? true);
  const [password, setPassword] = useState('');
  const [secret, setSecret] = useState('');

  const router = useRouter();
  const done = () => {
    router.replace('/');
    router.refresh();
  };

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  function field(form: FormData, name: string): string {
    return String(form.get(name) ?? '');
  }

  const onCredentials = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const form = new FormData(ev.currentTarget);
    void run(async () => {
      const r = await authClient.signIn.username({ username: field(form, 'username'), password: field(form, 'password') });
      if (r.error) return setError(r.error.message ?? 'Sign-in failed');
      if (r.data && 'twoFactorRedirect' in r.data && r.data.twoFactorRedirect) return setStep('totp');
      // No TOTP yet: first use → forced setup (the server decides what is missing).
      router.refresh();
    });
  };

  const onTotp = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const code = field(new FormData(ev.currentTarget), 'code').replace(/\s/g, '');
    void run(async () => {
      const r = await authClient.twoFactor.verifyTotp({ code });
      if (r.error) return setError(r.error.message ?? 'Invalid code');
      done();
    });
  };

  const onPassword = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const form = new FormData(ev.currentTarget);
    const next = field(form, 'newPassword');
    if (next.length < MIN) return setError(`The new password must be at least ${MIN} characters`);
    if (next !== field(form, 'confirm')) return setError('The new passwords do not match');
    void run(async () => {
      const r = await authClient.changePassword({ currentPassword: field(form, 'currentPassword'), newPassword: next, revokeOtherSessions: true });
      if (r.error) return setError(r.error.message ?? 'Password change failed');
      setPassword(next);
      if (needsTotp) setStep('enroll');
      else done();
    });
  };

  const onEnroll = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const pw = password || field(new FormData(ev.currentTarget), 'password');
    void run(async () => {
      const r = await authClient.twoFactor.enable({ password: pw });
      if (r.error || !r.data || !('totpURI' in r.data)) return setError(r.error?.message ?? 'Could not start enrollment');
      setSecret(secretFromUri(r.data.totpURI));
      setStep('enroll-verify');
    });
  };

  const onEnrollVerify = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const code = field(new FormData(ev.currentTarget), 'code').replace(/\s/g, '');
    void run(async () => {
      const r = await authClient.twoFactor.verifyTotp({ code });
      if (r.error) return setError(r.error.message ?? 'Invalid code');
      setNeedsTotp(false);
      done();
    });
  };

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <CardTitle className="text-xl">Emergency admin sign-in</CardTitle>
        <CardDescription>
          For emergencies only. Every sign-in is recorded and reported to the System Admin.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error ? (
          <p role="alert" className="rounded border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {step === 'credentials' ? (
          <form onSubmit={onCredentials} className="flex flex-col gap-3">
            <Labeled id="username" label="Username">
              <Input id="username" name="username" autoComplete="username" required />
            </Labeled>
            <Labeled id="password" label="Password">
              <Input id="password" name="password" type="password" autoComplete="current-password" required />
            </Labeled>
            <Button type="submit" disabled={busy}>Continue</Button>
          </form>
        ) : null}

        {step === 'totp' ? (
          <form onSubmit={onTotp} className="flex flex-col gap-3">
            <Labeled id="code" label="Authenticator code">
              <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required autoFocus />
            </Labeled>
            <Button type="submit" disabled={busy}>Sign in</Button>
          </form>
        ) : null}

        {step === 'password' ? (
          <form onSubmit={onPassword} className="flex flex-col gap-3">
            <p className="text-sm">First sign-in: choose a new password (at least {MIN} characters).</p>
            <Labeled id="currentPassword" label="Current (initial) password">
              <Input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required />
            </Labeled>
            <Labeled id="newPassword" label="New password">
              <Input id="newPassword" name="newPassword" type="password" autoComplete="new-password" minLength={MIN} required />
            </Labeled>
            <Labeled id="confirm" label="Repeat new password">
              <Input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={MIN} required />
            </Labeled>
            <Button type="submit" disabled={busy}>Change password</Button>
          </form>
        ) : null}

        {step === 'enroll' ? (
          <form onSubmit={onEnroll} className="flex flex-col gap-3">
            <p className="text-sm">Set up an authenticator app (TOTP). It will be required at every emergency sign-in.</p>
            {password ? null : (
              <Labeled id="enroll-password" label="Password">
                <Input id="enroll-password" name="password" type="password" autoComplete="current-password" required />
              </Labeled>
            )}
            <Button type="submit" disabled={busy}>Start setup</Button>
          </form>
        ) : null}

        {step === 'enroll-verify' ? (
          <form onSubmit={onEnrollVerify} className="flex flex-col gap-3">
            <p className="text-sm">In your authenticator app, add an account with this setup key, then enter the code it shows.</p>
            <code className="break-all rounded border bg-muted p-2 text-sm" aria-label="Setup key">
              {secret}
            </code>
            <Labeled id="enroll-code" label="Authenticator code">
              <Input id="enroll-code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required />
            </Labeled>
            <Button type="submit" disabled={busy}>Finish setup</Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Labeled({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
