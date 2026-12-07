import 'server-only';
import { decryptOptional } from './crypto';
import { DEFAULT_PORTS, type ConnectionConfig } from './connectors/types';
import type { ConnectionInput } from './validation/connection';

/** Encrypted secret columns of a stored Connection (subset of the Prisma model). */
export interface StoredSecrets {
  passwordEnc?: string | null;
  privateKeyEnc?: string | null;
  privateKeyPassphraseEnc?: string | null;
  tokenEnc?: string | null;
  caCertEnc?: string | null;
  sshPasswordEnc?: string | null;
  sshPrivateKeyEnc?: string | null;
  sshPassphraseEnc?: string | null;
}

const blank = (v: string | null | undefined) => v === undefined || v === null || v === '';

/**
 * A provided secret wins; a blank one falls back to the stored (decrypted) value (SPEC §6.4, §12).
 * Passphrases fall back only while the key itself is kept: a new key never inherits the old passphrase.
 */
function pick(provided: string | null | undefined, storedEnc: string | null | undefined): string | null {
  if (!blank(provided)) return provided!;
  return decryptOptional(storedEnc ?? null);
}

/** Validated API input (+ stored secrets of the saved connection, if any) → runtime connector config. */
export function toConnectionConfig(input: ConnectionInput, stored?: StoredSecrets | null): ConnectionConfig {
  const s = stored ?? {};
  const isSnowflake = input.engine === 'SNOWFLAKE';
  return {
    engine: input.engine,
    connectionType: isSnowflake ? 'DIRECT' : input.connectionType,
    host: isSnowflake ? null : (input.host ?? null),
    port: isSnowflake ? null : (input.port ?? DEFAULT_PORTS[input.engine]),
    database: input.database,
    username: input.username,
    authMethod: input.authMethod,
    password: input.authMethod === 'PASSWORD' ? pick(input.password, s.passwordEnc) : null,
    privateKey: input.authMethod === 'KEY_PAIR' ? pick(input.privateKey, s.privateKeyEnc) : null,
    privateKeyPassphrase:
      input.authMethod === 'KEY_PAIR'
        ? pick(input.privateKeyPassphrase, blank(input.privateKey) ? s.privateKeyPassphraseEnc : null)
        : null,
    token: input.authMethod === 'PAT' ? pick(input.token, s.tokenEnc) : null,
    sfAccount: input.sfAccount ?? null,
    sfWarehouse: input.sfWarehouse ?? null,
    sfSchema: input.sfSchema ?? null,
    sfRole: input.sfRole ?? null,
    sslMode: input.sslMode,
    caCert: input.sslMode === 'VERIFY_FULL' ? pick(input.caCert, s.caCertEnc) : null,
    options: input.options ?? null,
    queryTimeoutSec: input.queryTimeoutSec,
    ssh:
      input.connectionType === 'SSH_TUNNEL' && input.ssh && !isSnowflake
        ? {
            host: input.ssh.host,
            port: input.ssh.port,
            username: input.ssh.username,
            authMethod: input.ssh.authMethod,
            password: input.ssh.authMethod === 'PASSWORD' ? pick(input.ssh.password, s.sshPasswordEnc) : null,
            privateKey:
              input.ssh.authMethod === 'PRIVATE_KEY' ? pick(input.ssh.privateKey, s.sshPrivateKeyEnc) : null,
            passphrase:
              input.ssh.authMethod === 'PRIVATE_KEY'
                ? pick(input.ssh.passphrase, blank(input.ssh.privateKey) ? s.sshPassphraseEnc : null)
                : null,
          }
        : null,
  };
}

/** Stored Connection row (subset of the Prisma model) used to build a runtime config. */
export interface StoredConnection extends StoredSecrets {
  engine: ConnectionInput['engine'];
  connectionType: ConnectionInput['connectionType'];
  host: string | null;
  port: number | null;
  database: string;
  username: string;
  authMethod: ConnectionInput['authMethod'];
  sfAccount: string | null;
  sfWarehouse: string | null;
  sfSchema: string | null;
  sfRole: string | null;
  sslMode: ConnectionInput['sslMode'];
  options: unknown;
  queryTimeoutSec: number;
  sshHost: string | null;
  sshPort: number | null;
  sshUsername: string | null;
  sshAuthMethod: 'PASSWORD' | 'PRIVATE_KEY' | null;
}

/** Saved connection → runtime config with decrypted secrets (for runs). Throws if a secret cannot be decrypted. */
export function connectionFromRecord(c: StoredConnection, queryTag?: string): ConnectionConfig {
  const options =
    c.options && typeof c.options === 'object' && !Array.isArray(c.options)
      ? (c.options as Record<string, unknown>)
      : null;
  const config = toConnectionConfig(
    {
      engine: c.engine,
      connectionType: c.connectionType,
      host: c.host,
      port: c.port,
      database: c.database,
      username: c.username,
      authMethod: c.authMethod,
      sfAccount: c.sfAccount,
      sfWarehouse: c.sfWarehouse,
      sfSchema: c.sfSchema,
      sfRole: c.sfRole,
      sslMode: c.sslMode,
      options,
      queryTimeoutSec: c.queryTimeoutSec,
      ssh:
        c.connectionType === 'SSH_TUNNEL' && c.sshHost && c.sshUsername && c.sshAuthMethod
          ? { host: c.sshHost, port: c.sshPort ?? 22, username: c.sshUsername, authMethod: c.sshAuthMethod }
          : null,
    },
    c,
  );
  return queryTag ? { ...config, queryTag } : config;
}
