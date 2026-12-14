import 'server-only';
import mysql from 'mysql2';
import { toDbError } from './errors';
import { jsonToCanonical, timestampTextToIso, toPlain } from './values';
import type { ConnectionConfig, DbConnector, QueryOptions, QueryResult, TestConnectionResult } from './types';

const TYPE_NAMES = new Map<number, string>(
  Object.entries(mysql.Types as unknown as Record<string, number>).map(([name, id]) => [
    id,
    name.toLowerCase(),
  ]),
);

type Conn = mysql.Connection;

function mysqlSsl(c: ConnectionConfig): mysql.SslOptions | undefined {
  if (c.sslMode === 'DISABLE') return undefined;
  if (c.sslMode === 'REQUIRE') return { rejectUnauthorized: false };
  return { rejectUnauthorized: true, ca: c.caCert ?? undefined };
}

const run = <T = unknown>(conn: Conn, sql: string): Promise<T> =>
  new Promise((resolve, reject) => conn.query(sql, (err, res) => (err ? reject(err) : resolve(res as T))));

export class MysqlConnector implements DbConnector {
  private conn: Conn | null = null;

  constructor(private readonly config: ConnectionConfig) {}

  async connect(): Promise<void> {
    const c = this.config;
    const conn = mysql.createConnection({
      host: c.host ?? undefined,
      port: c.port ?? 3306,
      database: c.database,
      user: c.username,
      password: c.password ?? undefined,
      ssl: mysqlSsl(c),
      connectTimeout: 20_000,
      // Exact values: decimals and big integers as strings, dates as text (converted below).
      supportBigNumbers: true,
      bigNumberStrings: true,
      decimalNumbers: false,
      dateStrings: true,
      timezone: 'Z',
      multipleStatements: false,
      typeCast: (field, next) => {
        if (field.type === 'JSON') {
          const s = field.string();
          return s === null ? null : jsonToCanonical(s);
        }
        if (field.type === 'DATETIME' || field.type === 'TIMESTAMP') {
          const s = field.string();
          return s === null ? null : timestampTextToIso(s);
        }
        return next();
      },
    });
    conn.on('error', () => undefined);
    try {
      await new Promise<void>((resolve, reject) => conn.connect((err) => (err ? reject(err) : resolve())));
      await run(conn, `SET SESSION time_zone = '+00:00'`);
      this.conn = conn;
    } catch (e) {
      conn.destroy();
      throw toDbError(e, c, 'connect');
    }
  }

  /** A truncated or timed-out query drops the connection; reconnect for the next check. */
  private async ensure(): Promise<Conn> {
    if (!this.conn) await this.connect();
    return this.conn!;
  }

  async testConnection(): Promise<TestConnectionResult> {
    const start = Date.now();
    try {
      const conn = await this.ensure();
      await run(conn, 'SELECT 1');
      const rows = await run<{ v: string }[]>(conn, 'SELECT VERSION() AS v');
      return { ok: true, serverVersion: `MySQL ${rows[0].v}`, latencyMs: Date.now() - start };
    } catch (e) {
      const err = toDbError(e, this.config, 'connect');
      return { ok: false, error: err.message, detail: err.detail };
    }
  }

  async query(sql: string, opts: QueryOptions): Promise<QueryResult> {
    const conn = await this.ensure();
    const start = Date.now();
    const rows: unknown[][] = [];
    let columns: QueryResult['columns'] = [];
    let truncated = false;
    let dropped = false;
    const limit = opts.maxRows + 1;
    const timeoutMs = Math.max(1, Math.floor(opts.timeoutMs));

    try {
      // The client timeout decides; the server limit is a backstop a second later. With equal limits
      // the server could win the race, and an interrupted SLEEP() returns 1 instead of an error.
      await run(conn, `SET SESSION max_execution_time = ${timeoutMs + 1000}`);
      await run(conn, 'START TRANSACTION READ ONLY');
      await new Promise<void>((resolve, reject) => {
        // With binds, a server-side prepared statement (real parameters, never client-side escaping).
        const q = opts.params?.length
          ? (conn.execute({ sql, values: opts.params, rowsAsArray: true, timeout: timeoutMs }) as unknown as ReturnType<Conn['query']>)
          : conn.query({ sql, rowsAsArray: true, timeout: timeoutMs });
        q.on('fields', (fields: mysql.FieldPacket[]) => {
          columns = fields.map((f) => ({
            name: f.name,
            type: TYPE_NAMES.get(f.type ?? -1) ?? String(f.type),
          }));
        });
        q.on('result', (row: unknown) => {
          if (truncated) return;
          rows.push((row as unknown[]).map(toPlain));
          if (rows.length >= limit) {
            truncated = true;
            rows.length = opts.maxRows;
            // MySQL cannot cancel from the same connection: drop it, reconnect on next use.
            dropped = true;
            conn.destroy();
            resolve();
          }
        });
        q.on('error', (err: Error) => {
          if (truncated) return;
          const e = err as Error & { fatal?: boolean; code?: string };
          // SQL errors keep the connection usable; fatal/timeout errors kill it.
          if (e.fatal || e.code === 'PROTOCOL_SEQUENCE_TIMEOUT') dropped = true;
          reject(err);
        });
        q.on('end', () => resolve());
      });
    } catch (e) {
      if ((e as { fatal?: boolean }).fatal) dropped = true;
      throw toDbError(e, this.config, 'query');
    } finally {
      if (dropped) {
        conn.destroy();
        if (this.conn === conn) this.conn = null;
      } else {
        await run(conn, 'ROLLBACK').catch(() => undefined);
      }
    }
    return { columns, rows, rowCount: rows.length, truncated, durationMs: Date.now() - start };
  }

  async close(): Promise<void> {
    const c = this.conn;
    this.conn = null;
    if (!c) return;
    await new Promise<void>((resolve) => c.end(() => resolve())).catch(() => undefined);
    c.destroy();
  }
}
