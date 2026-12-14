export type DbEngine = 'POSTGRES' | 'MYSQL' | 'MSSQL' | 'SNOWFLAKE' | 'ORACLE';
export type SslMode = 'DISABLE' | 'REQUIRE' | 'VERIFY_FULL';

export interface SshConfig {
  host: string;
  port: number;
  username: string;
  authMethod: 'PASSWORD' | 'PRIVATE_KEY';
  password?: string | null;
  privateKey?: string | null;
  passphrase?: string | null;
}

/** A connection with secrets already decrypted. Lives only in server memory, never logged. */
export interface ConnectionConfig {
  engine: DbEngine;
  connectionType: 'DIRECT' | 'SSH_TUNNEL';
  host?: string | null;
  port?: number | null;
  database: string;
  username: string;
  authMethod: 'PASSWORD' | 'KEY_PAIR' | 'PAT';
  password?: string | null;
  privateKey?: string | null;
  privateKeyPassphrase?: string | null;
  token?: string | null;
  sfAccount?: string | null;
  sfWarehouse?: string | null;
  sfSchema?: string | null;
  sfRole?: string | null;
  sslMode: SslMode;
  caCert?: string | null;
  options?: Record<string, unknown> | null;
  queryTimeoutSec: number;
  ssh?: SshConfig | null;
  /** Snowflake QUERY_TAG, e.g. `dvt:<projectId>:<runId>`. */
  queryTag?: string;
  /** Set when connecting through a tunnel: the real DB host, for TLS server-name checks. */
  tlsServername?: string;
}

export interface QueryOptions {
  timeoutMs: number;
  maxRows: number;
  /**
   * Bind parameters for placeholders already in the SQL (`$1` PG, `?` MySQL/Snowflake, `@p1` MSSQL,
   * `:p1` Oracle), e.g. the run window (SPEC_MONITORS_AND_RULES §2.4). Always sent as real binds,
   * never substituted into the text. Strings shaped `YYYY-MM-DD HH:mm:ss` are wall-clock timestamps.
   */
  params?: unknown[];
}

/** `YYYY-MM-DD HH:mm:ss`: a wall-clock timestamp parameter (no zone). */
export const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;

export interface QueryColumn {
  /** As returned by the database (display); the comparator lower-cases for matching. */
  name: string;
  type: string;
}

/** SPEC §6.2. Values are plain JS: strings for numbers/dates, booleans, null. */
export interface QueryResult {
  columns: QueryColumn[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  durationMs: number;
}

export type TestConnectionResult =
  | { ok: true; serverVersion: string; latencyMs: number; details?: Record<string, string> }
  | { ok: false; error: string; detail?: string };

export interface DbConnector {
  connect(): Promise<void>;
  testConnection(): Promise<TestConnectionResult>;
  query(sql: string, opts: QueryOptions): Promise<QueryResult>;
  close(): Promise<void>;
}

export const DEFAULT_PORTS: Record<DbEngine, number | null> = {
  POSTGRES: 5432,
  MYSQL: 3306,
  MSSQL: 1433,
  ORACLE: 1521,
  SNOWFLAKE: null,
};
