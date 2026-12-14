import { z } from 'zod';

/** SPEC §9.3 upload limits. */
export const MAX_PRIVATE_KEY_BYTES = 16 * 1024;
export const MAX_CA_CERT_BYTES = 64 * 1024;

export const DB_ENGINES = ['POSTGRES', 'MYSQL', 'MSSQL', 'SNOWFLAKE', 'ORACLE'] as const;
export const DB_ROLES = ['SOURCE', 'TARGET'] as const;

/** UTF-8 size in bytes (SPEC §9.3 limits are bytes, not characters). Works in the browser too. */
export const byteLength = (s: string) => new TextEncoder().encode(s).length;

const kb = (n: number) => `${Math.round(n / 1024)} KB`;

/** Secrets may be blank: on a saved connection, blank means "keep the stored value". */
const secret = (max = 4096) =>
  z
    .string()
    .refine((v) => byteLength(v) <= max, max >= 1024 ? `must be at most ${kb(max)}` : `must be at most ${max} bytes`)
    .nullish();
const text = (max = 255) => z.string().trim().max(max).nullish();
const port = z.coerce.number().int().min(1).max(65535);

export const sshInputSchema = z.object({
  host: z.string().trim().min(1, 'SSH host is required').max(255),
  port: port.default(22),
  username: z.string().trim().min(1, 'SSH username is required').max(255),
  authMethod: z.enum(['PASSWORD', 'PRIVATE_KEY']),
  password: secret(),
  privateKey: secret(MAX_PRIVATE_KEY_BYTES),
  passphrase: secret(),
});

export const connectionInputSchema = z
  .object({
    label: text(200),
    engine: z.enum(DB_ENGINES),
    connectionType: z.enum(['DIRECT', 'SSH_TUNNEL']).default('DIRECT'),
    host: text(),
    port: port.nullish(),
    database: z.string().trim().min(1, 'Database is required').max(255),
    username: z.string().trim().min(1, 'Username is required').max(255),
    authMethod: z.enum(['PASSWORD', 'KEY_PAIR', 'PAT']).default('PASSWORD'),
    password: secret(),
    privateKey: secret(MAX_PRIVATE_KEY_BYTES),
    privateKeyPassphrase: secret(),
    token: secret(),
    sfAccount: text(),
    sfWarehouse: text(),
    sfSchema: text(),
    sfRole: text(),
    sslMode: z.enum(['DISABLE', 'REQUIRE', 'VERIFY_FULL']).default('REQUIRE'),
    caCert: secret(MAX_CA_CERT_BYTES),
    options: z.record(z.string(), z.unknown()).nullish(),
    queryTimeoutSec: z.coerce.number().int().min(1).max(86_400).default(300),
    ssh: sshInputSchema.nullish(),
  })
  .superRefine((c, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (c.engine === 'SNOWFLAKE') {
      if (!c.sfAccount) issue('sfAccount', 'Account identifier is required (e.g. myorg-myaccount)');
      else if (!/^[A-Za-z0-9._-]+$/.test(c.sfAccount))
        issue('sfAccount', 'Use the account identifier, e.g. myorg-myaccount');
      if (!c.sfWarehouse) issue('sfWarehouse', 'Warehouse is required');
      if (!c.sfRole) issue('sfRole', 'Role is required');
      if (c.authMethod === 'PASSWORD')
        issue('authMethod', 'Snowflake supports key pair or programmatic access token only');
      if (c.connectionType !== 'DIRECT')
        issue('connectionType', 'Snowflake connects directly (SSH tunnels are not supported)');
    } else {
      if (!c.host) issue('host', 'Host is required');
      if (c.authMethod !== 'PASSWORD')
        issue('authMethod', 'Only password authentication is supported for this engine');
    }
    if (c.connectionType === 'SSH_TUNNEL' && !c.ssh) issue('ssh', 'SSH tunnel settings are required');
  });

export type ConnectionInput = z.infer<typeof connectionInputSchema>;

export const testConnectionRequestSchema = z.object({
  /** A saved workspace connection (MR §12.2): blank secrets are taken from it. */
  connectionId: z.string().min(1).max(64).optional(),
  /** When testing a saved connection, blank secrets are taken from it. */
  projectId: z.string().min(1).max(64).optional(),
  role: z.enum(DB_ROLES).optional(),
  /** Unsaved connection (new project form): the BU it is tested for; checked against the actor. */
  buId: z.string().min(1).max(64).optional(),
  connection: connectionInputSchema,
});

/** `POST /api/projects/:id/connections`, `PUT /api/connections/:id` (MR §1, §3, §12.2). Blank secrets on update keep the stored ones. */
export const workspaceConnectionSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(100),
    /** MR §3: 1–3, capped by DVT_MAX_CONNECTION_CONCURRENCY. */
    maxConcurrentQueries: z.coerce.number().int().min(1).max(3).default(3),
    connection: connectionInputSchema,
    lastTest: z.object({ ok: z.boolean(), message: z.string().max(500) }).nullish(),
  })
  .strict();
export type WorkspaceConnectionInput = z.infer<typeof workspaceConnectionSchema>;
