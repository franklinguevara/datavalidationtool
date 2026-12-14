'use client';

import { CheckCircle2, ChevronRight, Database, Loader2, PlugZap, Snowflake, XCircle } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { cn } from 'cn';
import { Field, SecretFile, SecretInput } from '@/components/forms/Field';
import { NativeSelect } from '@/components/NativeSelect';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';
import { api, ApiError } from '@/lib/client-api';
import { withEngine, type ConnectionFormState, type Engine, type Role, type SavedSecrets, toConnectionPayload } from '@/lib/connection-form';
import { ENGINE_LABELS } from '@/lib/format';
import { MAX_CA_CERT_BYTES, MAX_PRIVATE_KEY_BYTES } from '@/lib/validation/connection';

/**
 * Result of "Test connection". `ok` + `message` are what the API stores with the connection
 * (D-023); `detail`, `version` and `latencyMs` only feed the result panel.
 */
export type LastTest = { ok: boolean; message: string; detail?: string; version?: string; latencyMs?: number } | null;

/** The stored shape of a test result (strip panel-only fields before sending). */
export const storedTest = (r: LastTest) => (r ? { ok: r.ok, message: r.message } : null);

type TestResponse = { ok: true; serverVersion: string; latencyMs: number } | { ok: false; error: string; detail?: string };

interface Props {
  role: Role;
  value: ConnectionFormState;
  onChange: (next: ConnectionFormState) => void;
  /** Field errors; each shows after the field loses focus, or all of them when `showErrors`. */
  errors: Record<string, string>;
  showErrors: boolean;
  saved: SavedSecrets;
  /** Edit mode: tests use stored secrets for blank fields. */
  projectId?: string;
  /** Edit mode for a workspace connection (MR §12.2): tests use its stored secrets; wins over projectId + role. */
  connectionId?: string;
  /** BU an unsaved connection is tested for (P2 §4: checked against the actor). */
  buId?: string;
  lastTest: LastTest;
  onTested: (result: LastTest) => void;
}

const C = t.conn;
const ENGINES = ['POSTGRES', 'MYSQL', 'MSSQL', 'SNOWFLAKE', 'ORACLE'] as const;

/**
 * The one connection form used by the wizard's database steps and the edit sheet (DESIGN_SPEC
 * §6.2): engine cards, fields that adapt instantly, inline validation on blur, Test connection with
 * a result panel.
 */
export function ConnectionForm({ role, value: s, onChange, errors, showErrors, saved, projectId, connectionId, buId, lastTest, onTested }: Props) {
  const id = useId();
  const [testing, setTesting] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [fileErrors, setFileErrors] = useState<Record<string, string | null>>({});
  const [changedSinceTest, setChangedSinceTest] = useState(false);
  const sf = s.engine === 'SNOWFLAKE';
  const err = (f: string) => fileErrors[f] ?? (showErrors || touched.has(f) ? errors[f] : undefined);
  const touch = (f: string) => setTouched((prev) => (prev.has(f) ? prev : new Set(prev).add(f)));

  const set = (patch: Partial<ConnectionFormState>) => {
    onChange({ ...s, ...patch });
    if (lastTest) {
      onTested(null); // a test result only describes the settings it ran with
      setChangedSinceTest(true);
    }
  };
  const text = (field: keyof ConnectionFormState) => ({
    value: s[field] as string,
    onChange: (e: { target: { value: string } }) => set({ [field]: e.target.value } as Partial<ConnectionFormState>),
    onBlur: () => touch(field),
  });
  const secret = (field: keyof ConnectionFormState, label: string, isSaved: boolean) => ({
    label,
    saved: isSaved,
    value: s[field] as string,
    onChange: (v: string) => set({ [field]: v } as Partial<ConnectionFormState>),
    onBlur: () => touch(field),
  });
  const fid = (f: string) => `${id}-${f}`;

  async function test() {
    setTesting(true);
    setChangedSinceTest(false);
    try {
      const r = await api<TestResponse>('/api/connections/test', {
        body: { connection: toConnectionPayload(s), ...(connectionId ? { connectionId } : projectId ? { projectId, role } : { buId }) },
      });
      onTested(
        r.ok
          ? { ok: true, message: `${C.connected} · ${r.serverVersion} · ${r.latencyMs} ms`, version: r.serverVersion, latencyMs: r.latencyMs }
          : { ok: false, message: r.detail ? `${r.error} (${r.detail})` : r.error, detail: r.detail },
      );
    } catch (e) {
      const msg = e instanceof ApiError && e.code === 'VALIDATION_ERROR' ? C.fillFirst : e instanceof Error ? e.message : String(e);
      onTested({ ok: false, message: msg });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-6">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{C.engine}</legend>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-2">
          {ENGINES.map((e) => (
            <label
              key={e}
              className={cn(
                'relative flex cursor-pointer items-center gap-2.5 rounded-md border bg-surface px-3 py-3 text-sm font-medium transition-colors hover:border-brand',
                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand',
                s.engine === e && 'border-brand bg-brand-tint ring-1 ring-brand',
              )}
            >
              <input type="radio" name={`${id}-engine`} value={e} checked={s.engine === e} onChange={() => set(withEngine(s, e as Engine))} className="sr-only" />
              <EngineIcon engine={e} />
              {ENGINE_LABELS[e]}
              {s.engine === e ? <CheckCircle2 className="ml-auto size-4 text-brand" aria-hidden /> : null}
            </label>
          ))}
        </div>
      </fieldset>

      <Field label={C.label} id={fid('label')} required hint={C.labelHint} error={err('label')}>
        <Input {...text('label')} className="max-w-md" />
      </Field>

      {!sf && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium">{C.connectionType}</legend>
          <div className="inline-flex rounded-md border bg-surface-sunken p-0.5" role="radiogroup" aria-label={C.connectionType}>
            {(['DIRECT', 'SSH_TUNNEL'] as const).map((ct) => (
              <label
                key={ct}
                className={cn(
                  'cursor-pointer rounded-sm px-3 py-1.5 text-sm font-medium text-muted-foreground has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand',
                  s.connectionType === ct && 'bg-surface text-foreground shadow-xs',
                )}
              >
                <input type="radio" name={`${id}-ctype`} className="sr-only" checked={s.connectionType === ct} onChange={() => set({ connectionType: ct })} />
                {ct === 'DIRECT' ? C.direct : C.sshTunnel}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {sf ? (
        <>
          <Field label={C.sfAccount} id={fid('sfAccount')} required hint={C.sfAccountHint} error={err('sfAccount')}>
            <Input {...text('sfAccount')} placeholder="myorg-myaccount" autoComplete="off" className="max-w-md" />
          </Field>
          <Grid>
            <Field label={C.username} id={fid('username')} required error={err('username')}>
              <Input {...text('username')} autoComplete="off" />
            </Field>
            <Field label={C.warehouse} id={fid('sfWarehouse')} required error={err('sfWarehouse')}>
              <Input {...text('sfWarehouse')} />
            </Field>
            <Field label={C.role} id={fid('sfRole')} required error={err('sfRole')}>
              <Input {...text('sfRole')} />
            </Field>
            <Field label={C.database} id={fid('database')} required error={err('database')}>
              <Input {...text('database')} />
            </Field>
            <Field label={<>{C.schema} <Opt /></>} id={fid('sfSchema')} error={err('sfSchema')}>
              <Input {...text('sfSchema')} />
            </Field>
            <Field label={C.auth} id={fid('authMethod')} error={err('authMethod')}>
              <NativeSelect value={s.authMethod} onChange={(e) => set({ authMethod: e.target.value as 'KEY_PAIR' | 'PAT' })}>
                <option value="KEY_PAIR">{C.keyPair}</option>
                <option value="PAT">{C.pat}</option>
              </NativeSelect>
            </Field>
          </Grid>
          {s.authMethod === 'KEY_PAIR' ? (
            <Grid>
              <Field label={C.privateKey} id={fid('privateKey')} required={!saved.privateKey} error={err('privateKey')}>
                <SecretFile
                  {...secret('privateKey', C.privateKey, saved.privateKey)}
                  accept=".p8,.pem,.key"
                  maxBytes={MAX_PRIVATE_KEY_BYTES}
                  placeholder="-----BEGIN PRIVATE KEY-----"
                  onFileError={(m) => setFileErrors((f) => ({ ...f, privateKey: m }))}
                />
              </Field>
              <Field label={<>{C.passphrase} <Opt /></>} id={fid('privateKeyPassphrase')} hint={C.passphraseHint} error={err('privateKeyPassphrase')}>
                <SecretInput {...secret('privateKeyPassphrase', C.passphrase, saved.privateKey)} />
              </Field>
            </Grid>
          ) : (
            <Field label={C.token} id={fid('token')} required={!saved.token} error={err('token')}>
              <SecretInput {...secret('token', C.token, saved.token)} className="max-w-md" />
            </Field>
          )}
          <p role="note" className="rounded-md border bg-surface-sunken p-3 text-xs text-muted-foreground">
            {C.snowflakeNote}{' '}
            <a className="font-medium text-brand hover:underline" href="https://docs.snowflake.com/en/user-guide/key-pair-auth" target="_blank" rel="noreferrer">
              {C.snowflakeGuide}
            </a>
          </p>
        </>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <Field label={C.host} id={fid('host')} required error={err('host')}>
              <Input {...text('host')} placeholder="db.example.internal" autoComplete="off" />
            </Field>
            <Field label={C.port} id={fid('port')} required error={err('port')}>
              <Input {...text('port')} inputMode="numeric" />
            </Field>
          </div>
          <Grid>
            <Field label={s.engine === 'ORACLE' ? C.serviceName : C.database} id={fid('database')} required error={err('database')}>
              <Input {...text('database')} />
            </Field>
            <Field label={C.username} id={fid('username')} required error={err('username')}>
              <Input {...text('username')} autoComplete="off" />
            </Field>
            <Field label={C.password} id={fid('password')} required={!saved.password} error={err('password')}>
              <SecretInput {...secret('password', C.password, saved.password)} />
            </Field>
            <Field label={C.sslMode} id={fid('sslMode')} error={err('sslMode')}>
              <NativeSelect value={s.sslMode} onChange={(e) => set({ sslMode: e.target.value as ConnectionFormState['sslMode'] })}>
                {(['REQUIRE', 'VERIFY_FULL', 'DISABLE'] as const).map((m) => (
                  <option key={m} value={m}>
                    {C.ssl[m]}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          </Grid>
          {s.sslMode === 'VERIFY_FULL' && (
            <Field label={<>{C.caCert} <Opt /></>} id={fid('caCert')} hint={C.caCertHint} error={err('caCert')}>
              <SecretFile
                {...secret('caCert', C.caCert, saved.caCert)}
                accept=".pem,.crt,.cer"
                maxBytes={MAX_CA_CERT_BYTES}
                placeholder="-----BEGIN CERTIFICATE-----"
                onFileError={(m) => setFileErrors((f) => ({ ...f, caCert: m }))}
              />
            </Field>
          )}
        </>
      )}

      {!sf && s.connectionType === 'SSH_TUNNEL' && (
        <fieldset className="space-y-4 rounded-md border bg-surface-sunken/40 p-4">
          <legend className="px-1 text-sm font-semibold">{C.ssh}</legend>
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <Field label={C.sshHost} id={fid('sshHost')} required error={err('sshHost')}>
              <Input {...text('sshHost')} autoComplete="off" />
            </Field>
            <Field label={C.sshPort} id={fid('sshPort')} required error={err('sshPort')}>
              <Input {...text('sshPort')} inputMode="numeric" />
            </Field>
          </div>
          <Grid>
            <Field label={C.sshUsername} id={fid('sshUsername')} required error={err('sshUsername')}>
              <Input {...text('sshUsername')} autoComplete="off" />
            </Field>
            <Field label={C.sshAuth} id={fid('sshAuth')} error={err('sshAuthMethod')}>
              <NativeSelect value={s.sshAuthMethod} onChange={(e) => set({ sshAuthMethod: e.target.value as ConnectionFormState['sshAuthMethod'] })}>
                <option value="PRIVATE_KEY">{C.sshKey}</option>
                <option value="PASSWORD">{C.sshPassword}</option>
              </NativeSelect>
            </Field>
          </Grid>
          {s.sshAuthMethod === 'PASSWORD' ? (
            <Field label={C.sshPassword} id={fid('sshPassword')} required={!saved.sshPassword} error={err('sshPassword')}>
              <SecretInput {...secret('sshPassword', C.sshPassword, saved.sshPassword)} className="max-w-md" />
            </Field>
          ) : (
            <Grid>
              <Field label={C.sshPrivateKey} id={fid('sshPrivateKey')} required={!saved.sshPrivateKey} error={err('sshPrivateKey')}>
                <SecretFile
                  {...secret('sshPrivateKey', C.sshPrivateKey, saved.sshPrivateKey)}
                  maxBytes={MAX_PRIVATE_KEY_BYTES}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  onFileError={(m) => setFileErrors((f) => ({ ...f, sshPrivateKey: m }))}
                />
              </Field>
              <Field label={<>{C.sshPassphrase} <Opt /></>} id={fid('sshPassphrase')} error={err('sshPassphrase')}>
                <SecretInput {...secret('sshPassphrase', C.sshPassphrase, saved.sshPrivateKey)} />
              </Field>
            </Grid>
          )}
        </fieldset>
      )}

      <details className="group rounded-md border bg-surface" open={Boolean(err('optionsJson') || err('queryTimeoutSec'))}>
        <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden />
          {C.advanced}
        </summary>
        <div className="space-y-4 border-t px-4 py-4">
          <Field label={C.timeout} id={fid('queryTimeoutSec')} error={err('queryTimeoutSec')}>
            <Input {...text('queryTimeoutSec')} inputMode="numeric" className="w-32" />
          </Field>
          <Field label={C.options} id={fid('optionsJson')} error={err('optionsJson')}>
            <Textarea {...text('optionsJson')} rows={3} className="font-mono text-xs" placeholder='{ "encrypt": true }' />
          </Field>
        </div>
      </details>

      <TestPanel testing={testing} lastTest={lastTest} changed={changedSinceTest} onTest={test} />
    </div>
  );
}

function TestPanel({ testing, lastTest, changed, onTest }: { testing: boolean; lastTest: LastTest; changed: boolean; onTest: () => void }) {
  return (
    <div className="space-y-3">
      <Button type="button" variant={lastTest?.ok ? 'outline' : 'default'} onClick={onTest} disabled={testing}>
        {testing ? <Loader2 className="animate-spin" aria-hidden /> : <PlugZap aria-hidden />}
        {testing ? C.testing : C.test}
      </Button>
      <div role="status" aria-live="polite">
        {lastTest && !testing ? (
          lastTest.ok ? (
            <p className="flex items-center gap-2 rounded-md border border-l-4 border-l-status-pass bg-status-pass-bg px-3 py-2.5 text-sm font-medium text-status-pass">
              <CheckCircle2 className="size-5 shrink-0" aria-hidden />
              {lastTest.message}
            </p>
          ) : (
            <div className="rounded-md border border-l-4 border-l-status-fail bg-status-fail-bg px-3 py-2.5 text-sm">
              <p className="flex items-center gap-2 font-semibold text-status-fail">
                <XCircle className="size-5 shrink-0" aria-hidden />
                {C.testFailed}
              </p>
              <p className="mt-1 pl-7">{lastTest.detail ? lastTest.message.replace(` (${lastTest.detail})`, '') : lastTest.message}</p>
              {lastTest.detail ? (
                <details className="mt-1 pl-7">
                  <summary className="cursor-pointer text-xs font-medium text-muted-foreground">{C.details}</summary>
                  <pre className="mt-1 overflow-x-auto rounded-sm bg-surface p-2 font-mono text-xs whitespace-pre-wrap">{lastTest.detail}</pre>
                </details>
              ) : null}
            </div>
          )
        ) : changed && !testing ? (
          <p className="text-xs text-muted-foreground">{C.testAgain}</p>
        ) : null}
      </div>
    </div>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid gap-4 sm:grid-cols-2">{children}</div>;
}

function Opt() {
  return <span className="text-xs font-normal text-muted-foreground">({t.form.optional})</span>;
}

/** Engine icon for the engine cards. Vendor logos are trademarks, so a generic glyph + initials. */
function EngineIcon({ engine }: { engine: string }) {
  const Icon = engine === 'SNOWFLAKE' ? Snowflake : Database;
  return (
    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm bg-surface-sunken text-navy dark:text-foreground" aria-hidden>
      <Icon className="size-4.5" strokeWidth={1.75} />
    </span>
  );
}
