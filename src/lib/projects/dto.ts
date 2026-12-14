import type { DbRole } from '@/generated/prisma/client';

/** A connection as sent to the browser: no secrets, only `has*` flags (SPEC §9.2). */
export interface ConnectionDto {
  id: string;
  /** SOURCE/TARGET for the project form's two connections; null for workspace connections (D-121). */
  role: DbRole | null;
  /** Unique in the project (workspace identity); null only before the monitors migration. */
  name: string | null;
  label: string;
  /** MR §3: at most this many DVT queries at once (1–3). */
  maxConcurrentQueries: number;
  engine: 'POSTGRES' | 'MYSQL' | 'MSSQL' | 'SNOWFLAKE' | 'ORACLE';
  connectionType: 'DIRECT' | 'SSH_TUNNEL';
  host: string | null;
  port: number | null;
  database: string;
  username: string;
  authMethod: 'PASSWORD' | 'KEY_PAIR' | 'PAT';
  hasPassword: boolean;
  hasPrivateKey: boolean;
  hasPrivateKeyPassphrase: boolean;
  hasToken: boolean;
  sfAccount: string | null;
  sfWarehouse: string | null;
  sfSchema: string | null;
  sfRole: string | null;
  sslMode: 'DISABLE' | 'REQUIRE' | 'VERIFY_FULL';
  hasCaCert: boolean;
  options: Record<string, unknown> | null;
  queryTimeoutSec: number;
  ssh: {
    host: string;
    port: number;
    username: string;
    authMethod: 'PASSWORD' | 'PRIVATE_KEY';
    hasPassword: boolean;
    hasPrivateKey: boolean;
    hasPassphrase: boolean;
  } | null;
  sqlFileName: string | null;
  /** True when the target reuses the source queries file. */
  usesSourceFile: boolean;
  sqlUploadedAt: string | null;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
}

interface ConnectionRow {
  id: string;
  role: DbRole | null;
  name?: string | null;
  maxConcurrentQueries?: number;
  label: string;
  engine: ConnectionDto['engine'];
  connectionType: ConnectionDto['connectionType'];
  host: string | null;
  port: number | null;
  database: string;
  username: string;
  authMethod: ConnectionDto['authMethod'];
  passwordEnc: string | null;
  privateKeyEnc: string | null;
  privateKeyPassphraseEnc: string | null;
  tokenEnc: string | null;
  sfAccount: string | null;
  sfWarehouse: string | null;
  sfSchema: string | null;
  sfRole: string | null;
  sslMode: ConnectionDto['sslMode'];
  caCertEnc: string | null;
  options: unknown;
  queryTimeoutSec: number;
  sshHost: string | null;
  sshPort: number | null;
  sshUsername: string | null;
  sshAuthMethod: 'PASSWORD' | 'PRIVATE_KEY' | null;
  sshPasswordEnc: string | null;
  sshPrivateKeyEnc: string | null;
  sshPassphraseEnc: string | null;
  sqlFileName: string | null;
  sqlFileContent: string | null;
  sqlUploadedAt: Date | null;
  lastTestedAt: Date | null;
  lastTestOk: boolean | null;
  lastTestMessage: string | null;
}

export function toConnectionDto(c: ConnectionRow): ConnectionDto {
  const options = c.options && typeof c.options === 'object' && !Array.isArray(c.options) ? (c.options as Record<string, unknown>) : null;
  return {
    id: c.id,
    role: c.role,
    name: c.name ?? null,
    label: c.label,
    maxConcurrentQueries: c.maxConcurrentQueries ?? 3,
    engine: c.engine,
    connectionType: c.connectionType,
    host: c.host,
    port: c.port,
    database: c.database,
    username: c.username,
    authMethod: c.authMethod,
    hasPassword: Boolean(c.passwordEnc),
    hasPrivateKey: Boolean(c.privateKeyEnc),
    hasPrivateKeyPassphrase: Boolean(c.privateKeyPassphraseEnc),
    hasToken: Boolean(c.tokenEnc),
    sfAccount: c.sfAccount,
    sfWarehouse: c.sfWarehouse,
    sfSchema: c.sfSchema,
    sfRole: c.sfRole,
    sslMode: c.sslMode,
    hasCaCert: Boolean(c.caCertEnc),
    options,
    queryTimeoutSec: c.queryTimeoutSec,
    ssh:
      c.connectionType === 'SSH_TUNNEL' && c.sshHost && c.sshUsername && c.sshAuthMethod
        ? {
            host: c.sshHost,
            port: c.sshPort ?? 22,
            username: c.sshUsername,
            authMethod: c.sshAuthMethod,
            hasPassword: Boolean(c.sshPasswordEnc),
            hasPrivateKey: Boolean(c.sshPrivateKeyEnc),
            hasPassphrase: Boolean(c.sshPassphraseEnc),
          }
        : null,
    sqlFileName: c.sqlFileName,
    usesSourceFile: c.role === 'TARGET' && !c.sqlFileContent?.trim(),
    sqlUploadedAt: c.sqlUploadedAt?.toISOString() ?? null,
    lastTestedAt: c.lastTestedAt?.toISOString() ?? null,
    lastTestOk: c.lastTestOk,
    lastTestMessage: c.lastTestMessage,
  };
}
