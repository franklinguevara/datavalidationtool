import 'server-only';
import { z } from 'zod';
import { authConfigProblems } from './auth/config';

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
  // P2 §11: authentication (checked together by authConfigProblems)
  BETTER_AUTH_SECRET: z.string().optional(),
  BETTER_AUTH_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  ENTRA_CLIENT_SECRET: z.string().optional(),
  DVT_BREAKGLASS_USERNAME: z.string().optional(),
  DVT_BREAKGLASS_INITIAL_PASSWORD: z.string().optional(),
  DVT_BREAKGLASS_ENABLED: bool(true),
  DVT_BOOTSTRAP_SYSTEM_ADMIN_OID: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an Entra object ID (GUID)')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  DVT_SESSION_MAX_HOURS: int(12),
  DVT_SESSION_IDLE_MINUTES: int(60),
  DVT_ENTRA_SYNC_CRON: z.string().default('15 2 * * *'),
  DVT_AUDIT_RETENTION_DAYS: int(365),
  DVT_DELETED_REPORT_RETENTION_DAYS: int(30),
  DVT_TEST_AUTH: z.string().optional(),
  DVT_PUBLIC_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  DVT_DEFAULT_TIMEZONE: timezone.default('UTC'),
  DVT_WORKER_ENABLED: bool(true),
  DVT_SKIP_MIGRATIONS: bool(false),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DVT_MAX_ROWS_PER_CHECK: int(500_000),
  DVT_MAX_DEFECTS_STORED_PER_CHECK: int(10_000),
  DVT_QUERY_TIMEOUT_SEC: int(300),
  DVT_RUN_STALE_MINUTES: int(120),
  DVT_RUN_RETENTION_DAYS: int(90),
  // FH §5: closed flow instances (events, transitions, triage) are kept this long after they closed.
  DVT_FLOW_RETENTION_DAYS: int(365),
  // SPEC_MONITORS_AND_RULES §3, §14: simultaneous queries per connection (upper bound) and the wait for a slot.
  DVT_MAX_CONNECTION_CONCURRENCY: z.coerce.number().int().min(1).max(3).default(3),
  DVT_SLOT_WAIT_MINUTES: int(60),
  DVT_MAX_CHAIN_DEPTH: z.coerce.number().int().min(1).max(20).default(5),
  // §9.3, A4: consistent analyst decisions (a bulk action counts once per run) and distinct runs for a rule suggestion.
  DVT_SUGGESTION_MIN_EVIDENCE: int(5),
  DVT_SUGGESTION_MIN_RUNS: int(2),
});

export type Env = z.infer<typeof envSchema>;

/** Parse an env-like object. Throws an Error listing every problem (never echoes values). */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`Invalid DVT environment configuration:\n${lines.join('\n')}`);
  }
  // P2 §3, §10 startup guard: sign-in must be fully configured; the test bypass never leaves tests.
  const e = result.data;
  const problems = authConfigProblems({
    nodeEnv: e.NODE_ENV,
    betterAuthSecret: e.BETTER_AUTH_SECRET || undefined,
    betterAuthUrl: e.BETTER_AUTH_URL,
    entraTenantId: e.ENTRA_TENANT_ID || undefined,
    entraClientId: e.ENTRA_CLIENT_ID || undefined,
    entraClientSecret: e.ENTRA_CLIENT_SECRET || undefined,
    breakGlassUsername: e.DVT_BREAKGLASS_USERNAME || undefined,
    breakGlassInitialPassword: e.DVT_BREAKGLASS_INITIAL_PASSWORD || undefined,
    testAuth: e.DVT_TEST_AUTH || undefined,
  });
  if (problems.length) {
    throw new Error(`Invalid DVT environment configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
  return e;
}

let cached: Env | undefined;

/** Validated env, parsed lazily once (fail fast on first use and at boot via instrumentation). */
export function env(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
