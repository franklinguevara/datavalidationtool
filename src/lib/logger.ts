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
  'DVT_AUTH_PASSWORD',
];

function redactPaths(keys: string[]): string[] {
  const paths: string[] = [];
  for (const k of keys) {
    paths.push(k, `*.${k}`, `*.*.${k}`, `*.*.*.${k}`);
  }
  return paths;
}

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { app: 'dvt' },
  redact: { paths: redactPaths(REDACT_KEYS), censor: '[REDACTED]' },
});

export type Logger = typeof logger;
