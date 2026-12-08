import 'server-only';
import pino from 'pino';

/** Keys whose values are never logged (SPEC §9.2). Matched at any depth up to 4 levels. */
export const REDACT_KEYS = [
  'password',
  'privateKey',
  'privateKeyPass',
  'privateKeyPassphrase',
  'passphrase',
  'token',
  'ca',
  'caCert',
  'DATABASE_URL',
  'authorization',
  'DVT_ENCRYPTION_KEY',
  'cookie',
  'secret',
  'backupCodes',
  'currentPassword',
  'newPassword',
  'BETTER_AUTH_SECRET',
  'ENTRA_CLIENT_SECRET',
  'DVT_BREAKGLASS_INITIAL_PASSWORD',
];

function redactPaths(keys: string[]): string[] {
  const paths: string[] = [];
  for (const k of keys) {
    paths.push(k, `*.${k}`, `*.*.${k}`, `*.*.*.${k}`);
  }
  return paths;
}

const listeners = new Set<(line: string) => void>();

/** Observe every final (already redacted) log line; used by the no-secrets test. Returns an unsubscribe. */
export function onLogLine(fn: (line: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { app: 'dvt' },
  redact: { paths: redactPaths(REDACT_KEYS), censor: '[REDACTED]' },
  hooks: {
    streamWrite(line) {
      for (const fn of listeners) fn(line);
      return line;
    },
  },
});

export type Logger = typeof logger;
