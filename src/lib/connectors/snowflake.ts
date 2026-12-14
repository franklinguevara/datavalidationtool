import 'server-only';
import snowflake from 'snowflake-sdk';
import type { Readable } from 'node:stream';
import { logger } from '@/lib/logger';
import { DbError, toDbError } from './errors';
import { bytesToHex, jsonToCanonical, timestampTextToIso, toPlain } from './values';
import type { ConnectionConfig, DbConnector, QueryOptions, QueryResult, TestConnectionResult } from './types';

let configured = false;

/** Once per process: driver logs go to our pino logger (errors only), never to a file (SPEC §6.5). */
export function configureSnowflakeDriver(): void {
  if (configured) return;
  configured = true;
  const log = logger.child({ driver: 'snowflake' });
  const noop = () => undefined;
  snowflake.configure({
    logLevel: 'ERROR',
    customLogger: { error: (m: string) => log.error(m), warn: noop, info: noop, debug: noop, trace: noop },
  });
}

/** Snowflake connection options (SPEC §6.5): key pair or programmatic access token only. */
export function buildConnectionOptions(c: ConnectionConfig): snowflake.ConnectionOptions {
  if (!c.sfAccount) throw new DbError('Snowflake account identifier is required', 'missing account');
  const base: snowflake.ConnectionOptions = {
    account: c.sfAccount,
    username: c.username,
    warehouse: c.sfWarehouse ?? undefined,
    database: c.database,
    schema: c.sfSchema || undefined,
    role: c.sfRole ?? undefined,
    application: 'DVT',
    clientStoreTemporaryCredential: false,
  };
  if (c.authMethod === 'KEY_PAIR') {
    if (!c.privateKey)
      throw new DbError('Snowflake key pair auth needs a private key', 'missing private key');
    return {
      ...base,
      authenticator: 'SNOWFLAKE_JWT',
      privateKey: c.privateKey,
      ...(c.privateKeyPassphrase ? { privateKeyPass: c.privateKeyPassphrase } : {}),
    };
  }
  if (c.authMethod === 'PAT') {
    if (!c.token)
      throw new DbError('Snowflake programmatic access token auth needs a token', 'missing token');
    return { ...base, authenticator: 'PROGRAMMATIC_ACCESS_TOKEN', token: c.token };
  }
  throw new DbError(
    'Password authentication is not supported for Snowflake: use key pair or a programmatic access token',
    'unsupported auth method',
  );
}

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;

export function sessionSetupSql(c: ConnectionConfig): string {
  return `ALTER SESSION SET
  TIMEZONE = 'UTC',
  STATEMENT_TIMEOUT_IN_SECONDS = ${Math.max(1, Math.floor(c.queryTimeoutSec))},
  QUERY_TAG = ${quote(c.queryTag ?? 'dvt')},
  DATE_OUTPUT_FORMAT = 'YYYY-MM-DD',
  TIMESTAMP_NTZ_OUTPUT_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3',
  TIMESTAMP_LTZ_OUTPUT_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZH:TZM',
  TIMESTAMP_TZ_OUTPUT_FORMAT  = 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZH:TZM'`;
}

export const FETCH_AS_STRING: snowflake.DataType[] = ['Number', 'Date', 'JSON'];

function convert(v: unknown, type: string): unknown {
  if (v === null || v === undefined) return null;
  switch (type) {
    case 'timestamp_ntz':
    case 'timestamp_ltz':
    case 'timestamp_tz':
      return typeof v === 'string' ? timestampTextToIso(v) : toPlain(v);
    case 'variant':
    case 'object':
    case 'array':
      return jsonToCanonical(v);
    case 'binary':
      return v instanceof Uint8Array ? bytesToHex(v) : toPlain(v);
    default:
      return toPlain(v);
  }
}

export class SnowflakeConnector implements DbConnector {
  private conn: snowflake.Connection | null = null;

  constructor(private readonly config: ConnectionConfig) {}

  async connect(): Promise<void> {
    configureSnowflakeDriver();
    const options = buildConnectionOptions(this.config);
    const conn = snowflake.createConnection(options);
    try {
      // connectAsync() without a callback resolves even when the login fails; use the callback form.
      await new Promise<void>((resolve, reject) => conn.connect((err) => (err ? reject(err) : resolve())));
      this.conn = conn;
      await this.exec(sessionSetupSql(this.config));
    } catch (e) {
      await this.close();
      throw toDbError(e, this.config, 'connect');
    }
  }

  private get c(): snowflake.Connection {
    if (!this.conn) throw new Error('Snowflake connector is not connected');
    return this.conn;
  }

  /** Small non-streamed statement (session setup, connection test). */
  private exec(sqlText: string): Promise<unknown[]> {
    return new Promise((resolve, reject) => {
      this.c.execute({
        sqlText,
        fetchAsString: FETCH_AS_STRING,
        rowMode: 'array',
        complete: (err, _stmt, rows) => (err ? reject(err) : resolve((rows ?? []) as unknown[])),
      });
    });
  }

  async testConnection(): Promise<TestConnectionResult> {
    const start = Date.now();
    try {
      const rows = (await this.exec(
        'SELECT CURRENT_VERSION(), CURRENT_ROLE(), CURRENT_WAREHOUSE()',
      )) as unknown[][];
      const [version, role, warehouse] = rows[0] ?? [];
      return {
        ok: true,
        serverVersion: `Snowflake ${String(version ?? '')}`.trim(),
        latencyMs: Date.now() - start,
        details: { role: String(role ?? ''), warehouse: String(warehouse ?? '') },
      };
    } catch (e) {
      const err = toDbError(e, this.config, 'connect');
      return { ok: false, error: err.message, detail: err.detail };
    }
  }

  async query(sqlText: string, opts: QueryOptions): Promise<QueryResult> {
    const start = Date.now();
    const rows: unknown[][] = [];
    let types: string[] | null = null;
    let columns: QueryResult['columns'] = [];
    let truncated = false;
    const limit = opts.maxRows + 1;

    try {
      await new Promise<void>((resolve, reject) => {
        let timedOut = false;
        let settled = false;
        const finish = (err?: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };
        const stmt = this.c.execute({
          sqlText,
          ...(opts.params?.length ? { binds: opts.params as snowflake.Binds } : {}),
          streamResult: true,
          fetchAsString: FETCH_AS_STRING,
          rowMode: 'array',
        });
        const readColumns = () => {
          if (types) return;
          const cols = stmt.getColumns() ?? [];
          columns = cols.map((col) => ({ name: col.getName(), type: col.getType() }));
          types = columns.map((col) => col.type);
        };
        const timer = setTimeout(
          () => {
            timedOut = true;
            stmt.cancel(() => undefined);
            stream.destroy();
            finish(
              Object.assign(new Error(`Query timed out after ${opts.timeoutMs} ms`), { code: 'ETIMEDOUT' }),
            );
          },
          Math.max(1, opts.timeoutMs),
        );
        const stream: Readable = stmt.streamRows();
        stream.on('data', (row: unknown[]) => {
          if (settled) return;
          readColumns();
          rows.push(row.map((v, i) => convert(v, types![i])));
          if (rows.length >= limit) {
            truncated = true;
            rows.length = opts.maxRows;
            stream.destroy();
            // Stop the warehouse from producing the rest of the result.
            stmt.cancel(() => undefined);
            finish();
          }
        });
        stream.on('error', (err) => finish(timedOut ? undefined : err));
        stream.on('end', () => {
          readColumns();
          finish();
        });
      });
    } catch (e) {
      throw toDbError(e, this.config, 'query');
    }
    return { columns, rows, rowCount: rows.length, truncated, durationMs: Date.now() - start };
  }

  async close(): Promise<void> {
    const c = this.conn;
    this.conn = null;
    if (!c) return;
    await new Promise<void>((resolve) => c.destroy(() => resolve())).catch(() => undefined);
  }
}
