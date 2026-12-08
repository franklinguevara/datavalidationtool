'use client';

import { useId, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect } from '@/components/NativeSelect';
import { api, ApiError } from '@/lib/client-api';
import {
  withEngine,
  type ConnectionFormState,
  type Engine,
  type Role,
  type SavedSecrets,
  toConnectionPayload,
} from '@/lib/connection-form';
import { ENGINE_LABELS } from '@/lib/format';
import { MAX_CA_CERT_BYTES, MAX_PRIVATE_KEY_BYTES } from '@/lib/validation/connection';

export type LastTest = { ok: boolean; message: string } | null;

type TestResponse =
  | { ok: true; serverVersion: string; latencyMs: number }
  | { ok: false; error: string; detail?: string };

interface Props {
  role: Role;
  value: ConnectionFormState;
  onChange: (next: ConnectionFormState) => void;
  /** Field errors (shown only when `showErrors`). */
  errors: Record<string, string>;
  showErrors: boolean;
  saved: SavedSecrets;
  /** Edit mode: tests use stored secrets for blank fields. */
  projectId?: string;
  /** BU an unsaved connection is tested for (P2 §4: checked against the actor). */
  buId?: string;
  lastTest: LastTest;
  onTested: (result: LastTest) => void;
  oracleEnabled: boolean;
}

/** The one connection form used by "New project" and the edit sheet (BUILD_PLAN Phase 4). */
export function ConnectionForm({ role, value: s, onChange, errors, showErrors, saved, projectId, buId, lastTest, onTested, oracleEnabled }: Props) {
  const id = useId();
  const [testing, setTesting] = useState(false);
  const sf = s.engine === 'SNOWFLAKE';
  const err = (f: string) => (showErrors ? errors[f] : undefined);

  const set = (patch: Partial<ConnectionFormState>) => {
    onChange({ ...s, ...patch });
    if (lastTest) onTested(null); // a test result only describes the settings it ran with
  };
  const text = (field: keyof ConnectionFormState) => ({
    id: `${id}-${field}`,
    value: s[field] as string,
    'aria-invalid': Boolean(err(field)) || undefined,
    onChange: (e: { target: { value: string } }) => set({ [field]: e.target.value } as Partial<ConnectionFormState>),
  });
  const keepHint = (has: boolean) => (has ? 'Saved — leave blank to keep' : undefined);

  async function test() {
    setTesting(true);
    try {
      const r = await api<TestResponse>('/api/connections/test', {
        body: { connection: toConnectionPayload(s), ...(projectId ? { projectId, role } : { buId }) },
      });
      onTested(
        r.ok
          ? { ok: true, message: `Connected — ${r.serverVersion} (${r.latencyMs} ms)` }
          : { ok: false, message: r.detail ? `${r.error} (${r.detail})` : r.error },
      );
    } catch (e) {
      const msg = e instanceof ApiError && e.code === 'VALIDATION_ERROR' ? 'Fill in the required fields first' : e instanceof Error ? e.message : String(e);
      onTested({ ok: false, message: msg });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <F label="Label" htmlFor={`${id}-label`} error={err('label')}>
          <Input {...text('label')} />
        </F>
        <F label="Engine" htmlFor={`${id}-engine`} error={err('engine')}>
          <NativeSelect id={`${id}-engine`} value={s.engine} onChange={(e) => set(withEngine(s, e.target.value as Engine))}>
            {(['POSTGRES', 'MYSQL', 'MSSQL', 'SNOWFLAKE', 'ORACLE'] as const)
              .filter((e) => e !== 'ORACLE' || oracleEnabled || s.engine === 'ORACLE')
              .map((e) => (
                <option key={e} value={e}>
                  {ENGINE_LABELS[e]}
                </option>
              ))}
          </NativeSelect>
        </F>
      </div>

      {!sf && (
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Connection type</legend>
          <div className="flex gap-4 text-sm">
            {(['DIRECT', 'SSH_TUNNEL'] as const).map((t) => (
              <label key={t} className="flex items-center gap-1.5">
                <input type="radio" name={`${id}-ctype`} checked={s.connectionType === t} onChange={() => set({ connectionType: t })} />
                {t === 'DIRECT' ? 'Direct' : 'SSH tunnel'}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {sf ? (
        <>
          <F label="Account identifier" htmlFor={`${id}-sfAccount`} error={err('sfAccount')}>
            <Input {...text('sfAccount')} placeholder="myorg-myaccount" autoComplete="off" />
          </F>
          <div className="grid grid-cols-2 gap-3">
            <F label="Username" htmlFor={`${id}-username`} error={err('username')}>
              <Input {...text('username')} autoComplete="off" />
            </F>
            <F label="Warehouse" htmlFor={`${id}-sfWarehouse`} error={err('sfWarehouse')}>
              <Input {...text('sfWarehouse')} />
            </F>
            <F label="Role" htmlFor={`${id}-sfRole`} error={err('sfRole')}>
              <Input {...text('sfRole')} />
            </F>
            <F label="Database" htmlFor={`${id}-database`} error={err('database')}>
              <Input {...text('database')} />
            </F>
            <F label="Schema (optional)" htmlFor={`${id}-sfSchema`} error={err('sfSchema')}>
              <Input {...text('sfSchema')} />
            </F>
            <F label="Authentication" htmlFor={`${id}-authMethod`} error={err('authMethod')}>
              <NativeSelect id={`${id}-authMethod`} value={s.authMethod} onChange={(e) => set({ authMethod: e.target.value as 'KEY_PAIR' | 'PAT' })}>
                <option value="KEY_PAIR">Key pair</option>
                <option value="PAT">Programmatic access token</option>
              </NativeSelect>
            </F>
          </div>
          {s.authMethod === 'KEY_PAIR' ? (
            <>
              <SecretFile
                label="Private key (.p8)"
                id={`${id}-privateKey`}
                value={s.privateKey}
                onChange={(v) => set({ privateKey: v })}
                accept=".p8,.pem,.key"
                maxBytes={MAX_PRIVATE_KEY_BYTES}
                placeholder={keepHint(saved.privateKey) ?? '-----BEGIN PRIVATE KEY-----'}
                error={err('privateKey')}
              />
              <F label="Passphrase (if the key is encrypted)" htmlFor={`${id}-privateKeyPassphrase`} error={err('privateKeyPassphrase')}>
                <Input {...text('privateKeyPassphrase')} type="password" autoComplete="new-password" placeholder={keepHint(saved.privateKey)} />
              </F>
            </>
          ) : (
            <F label="Token" htmlFor={`${id}-token`} error={err('token')}>
              <Input {...text('token')} type="password" autoComplete="new-password" placeholder={keepHint(saved.token)} />
            </F>
          )}
          <p className="rounded-md bg-muted/60 p-2 text-xs text-muted-foreground">
            Use a <code>TYPE=SERVICE</code> user with a read-only role. See Snowflake&apos;s{' '}
            <a className="underline" href="https://docs.snowflake.com/en/user-guide/key-pair-auth" target="_blank" rel="noreferrer">
              key-pair authentication guide
            </a>{' '}
            and <code>docs/snowflake-setup.md</code>.
          </p>
        </>
      ) : (
        <>
          <div className="grid grid-cols-[1fr_7rem] gap-3">
            <F label="Host" htmlFor={`${id}-host`} error={err('host')}>
              <Input {...text('host')} placeholder="db.example.internal" autoComplete="off" />
            </F>
            <F label="Port" htmlFor={`${id}-port`} error={err('port')}>
              <Input {...text('port')} inputMode="numeric" />
            </F>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <F label={s.engine === 'ORACLE' ? 'Service name' : 'Database'} htmlFor={`${id}-database`} error={err('database')}>
              <Input {...text('database')} />
            </F>
            <F label="Username" htmlFor={`${id}-username`} error={err('username')}>
              <Input {...text('username')} autoComplete="off" />
            </F>
            <F label="Password" htmlFor={`${id}-password`} error={err('password')}>
              <Input {...text('password')} type="password" autoComplete="new-password" placeholder={keepHint(saved.password)} />
            </F>
            <F label="SSL mode" htmlFor={`${id}-sslMode`} error={err('sslMode')}>
              <NativeSelect id={`${id}-sslMode`} value={s.sslMode} onChange={(e) => set({ sslMode: e.target.value as ConnectionFormState['sslMode'] })}>
                <option value="REQUIRE">Require</option>
                <option value="VERIFY_FULL">Verify full</option>
                <option value="DISABLE">Disable</option>
              </NativeSelect>
            </F>
          </div>
          {s.sslMode === 'VERIFY_FULL' && (
            <SecretFile
              label="CA certificate (optional, PEM)"
              id={`${id}-caCert`}
              value={s.caCert}
              onChange={(v) => set({ caCert: v })}
              accept=".pem,.crt,.cer"
              maxBytes={MAX_CA_CERT_BYTES}
              placeholder={keepHint(saved.caCert) ?? 'Leave blank to use the system trust store'}
              error={err('caCert')}
            />
          )}
        </>
      )}

      {!sf && s.connectionType === 'SSH_TUNNEL' && (
        <details open className="rounded-md border p-3">
          <summary className="cursor-pointer text-sm font-medium">SSH tunnel</summary>
          <div className="mt-3 space-y-3">
            <div className="grid grid-cols-[1fr_7rem] gap-3">
              <F label="SSH host" htmlFor={`${id}-sshHost`} error={err('sshHost')}>
                <Input {...text('sshHost')} autoComplete="off" />
              </F>
              <F label="SSH port" htmlFor={`${id}-sshPort`} error={err('sshPort')}>
                <Input {...text('sshPort')} inputMode="numeric" />
              </F>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <F label="SSH username" htmlFor={`${id}-sshUsername`} error={err('sshUsername')}>
                <Input {...text('sshUsername')} autoComplete="off" />
              </F>
              <F label="SSH authentication" htmlFor={`${id}-sshAuth`} error={err('sshAuthMethod')}>
                <NativeSelect
                  id={`${id}-sshAuth`}
                  value={s.sshAuthMethod}
                  onChange={(e) => set({ sshAuthMethod: e.target.value as ConnectionFormState['sshAuthMethod'] })}
                >
                  <option value="PRIVATE_KEY">Private key</option>
                  <option value="PASSWORD">Password</option>
                </NativeSelect>
              </F>
            </div>
            {s.sshAuthMethod === 'PASSWORD' ? (
              <F label="SSH password" htmlFor={`${id}-sshPassword`} error={err('sshPassword')}>
                <Input {...text('sshPassword')} type="password" autoComplete="new-password" placeholder={keepHint(saved.sshPassword)} />
              </F>
            ) : (
              <>
                <SecretFile
                  label="SSH private key"
                  id={`${id}-sshPrivateKey`}
                  value={s.sshPrivateKey}
                  onChange={(v) => set({ sshPrivateKey: v })}
                  maxBytes={MAX_PRIVATE_KEY_BYTES}
                  placeholder={keepHint(saved.sshPrivateKey) ?? '-----BEGIN OPENSSH PRIVATE KEY-----'}
                  error={err('sshPrivateKey')}
                />
                <F label="Key passphrase (optional)" htmlFor={`${id}-sshPassphrase`} error={err('sshPassphrase')}>
                  <Input {...text('sshPassphrase')} type="password" autoComplete="new-password" placeholder={keepHint(saved.sshPrivateKey)} />
                </F>
              </>
            )}
          </div>
        </details>
      )}

      <details className="rounded-md border p-3" open={Boolean(err('optionsJson') || err('queryTimeoutSec'))}>
        <summary className="cursor-pointer text-sm font-medium">Advanced</summary>
        <div className="mt-3 space-y-3">
          <F label="Query timeout (seconds)" htmlFor={`${id}-queryTimeoutSec`} error={err('queryTimeoutSec')}>
            <Input {...text('queryTimeoutSec')} inputMode="numeric" className="w-32" />
          </F>
          <F label="Engine options (JSON object)" htmlFor={`${id}-optionsJson`} error={err('optionsJson')}>
            <Textarea {...text('optionsJson')} rows={3} className="font-mono text-xs" placeholder='{ "encrypt": true }' />
          </F>
        </div>
      </details>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={test} disabled={testing}>
          {testing ? 'Testing…' : 'Test connection'}
        </Button>
        {lastTest && (
          <p role="status" className={lastTest.ok ? 'text-sm text-status-pass' : 'text-sm text-status-fail'}>
            {lastTest.ok ? '✓ ' : '✕ '}
            {lastTest.message}
          </p>
        )}
      </div>
    </div>
  );
}

function F({ label, htmlFor, error, children }: { label: string; htmlFor: string; error?: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error && <p className="text-xs text-status-fail">{error}</p>}
    </div>
  );
}

/** A secret that can be pasted or loaded from a file (private keys, CA certs). */
function SecretFile(props: {
  label: string;
  id: string;
  value: string;
  onChange: (v: string) => void;
  accept?: string;
  maxBytes: number;
  placeholder?: string;
  error?: string;
}) {
  const [fileError, setFileError] = useState<string | null>(null);
  return (
    <F label={props.label} htmlFor={props.id} error={fileError ?? props.error}>
      <Textarea
        id={props.id}
        rows={3}
        className="font-mono text-xs"
        value={props.value}
        placeholder={props.placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => props.onChange(e.target.value)}
      />
      <input
        type="file"
        accept={props.accept}
        aria-label={`Load ${props.label} from a file`}
        className="text-xs"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (f.size > props.maxBytes) {
            setFileError(`The file must be at most ${Math.round(props.maxBytes / 1024)} KB`);
            return;
          }
          setFileError(null);
          props.onChange(await f.text());
        }}
      />
    </F>
  );
}
