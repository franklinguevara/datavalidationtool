import 'server-only';
import { z } from 'zod';
import { authConfigProblem } from './auth';

const bool = (def: boolean) =>
  z
    .enum(['true', 'false', '1', '0', ''])
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : v === 'true' || v === '1'));

const int = (def: number, min = 1) => z.coerce.number().int().min(min).default(def);

const encryptionKey = z
  .string({ error: 'DVT_ENCRYPTION_KEY is required (32 bytes, base64: `openssl rand -base64 32`)' })
  .refine((v) => Buffer.from(v, 'base64').length === 32, {
    message: 'DVT_ENCRYPTION_KEY must decode (base64) to exactly 32 bytes',
  });

const timezone = z.string().refine(
  (tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  },
  { message: 'must be a valid IANA timezone' },
);

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string({ error: 'DATABASE_URL is required' }).min(1, 'DATABASE_URL is required'),
  DVT_ENCRYPTION_KEY: encryptionKey,
  DVT_AUTH_USER: z.string().optional(),
  DVT_AUTH_PASSWORD: z.string().optional(),
  DVT_AUTH_DISABLED: bool(false),
  DVT_PUBLIC_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  DVT_DEFAULT_TIMEZONE: timezone.default('UTC'),
  DVT_WORKER_ENABLED: bool(true),
  DVT_SKIP_MIGRATIONS: bool(false),
  DVT_ENABLE_ORACLE: bool(false),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DVT_MAX_ROWS_PER_CHECK: int(500_000),
  DVT_MAX_DEFECTS_STORED_PER_CHECK: int(10_000),
  DVT_QUERY_TIMEOUT_SEC: int(300),
  DVT_RUN_STALE_MINUTES: int(120),
  DVT_RUN_RETENTION_DAYS: int(90),
});

export type Env = z.infer<typeof envSchema>;

/** Parse an env-like object. Throws an Error listing every problem (never echoes values). */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`Invalid DVT environment configuration:\n${lines.join('\n')}`);
  }
  // SPEC §9.1 startup guard: production never runs unauthenticated by accident.
  const e = result.data;
  const authProblem = authConfigProblem({
    user: e.DVT_AUTH_USER || undefined,
    password: e.DVT_AUTH_PASSWORD || undefined,
    disabled: e.DVT_AUTH_DISABLED,
    production: e.NODE_ENV === 'production',
  });
  if (authProblem) throw new Error(`Invalid DVT environment configuration:\n  - ${authProblem}`);
  return e;
}

let cached: Env | undefined;

/** Validated env, parsed lazily once (fail fast on first use and at boot via instrumentation). */
export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
