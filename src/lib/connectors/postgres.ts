import 'server-only';
import pg from 'pg';
import type tls from 'node:tls';
import { toDbError } from './errors';
import { jsonToCanonical, timestampTextToIso } from './values';
import type { ConnectionConfig, DbConnector, QueryOptions, QueryResult, TestConnectionResult } from './types';

const FETCH_BATCH = 10_000;

const TYPE_NAMES: Record<number, string> = {
  16: 'bool',
  17: 'bytea',
  20: 'int8',
  21: 'int2',
  23: 'int4',
  25: 'text',
  26: 'oid',
  114: 'json',
  700: 'float4',
  701: 'float8',
  790: 'money',
  1042: 'bpchar',
  1043: 'varchar',
  1082: 'date',
  1083: 'time',
  1114: 'timestamp',
  1184: 'timestamptz',
  1266: 'timetz',
  1700: 'numeric',
  2950: 'uuid',
  3802: 'jsonb',
};

/** Every value arrives as text; convert to SPEC §6.2 plain values without going through JS floats. */
function parserFor(oid: number): (text: string) => unknown {
  switch (oid) {
    case 16:
      return (t) => t === 't';
    case 17:
      return (t) => (t.startsWith('\\x') ? t.slice(2) : t);
    case 1114:
    case 1184:
      return timestampTextToIso;
    case 114:
    case 3802:
      return jsonToCanonical;
    default:
      return (t) => t; // numerics, dates, text, arrays… stay exact text
  }
}

export function pgSsl(c: ConnectionConfig): false | tls.ConnectionOptions {
  if (c.sslMode === 'DISABLE') return false;
  if (c.sslMode === 'REQUIRE') return { rejectUnauthorized: false };
  return {
    rejectUnauthorized: true,
    ca: c.caCert ?? undefined,
    servername: c.tlsServername ?? c.host ?? undefined,
  };
}

export class PostgresConnector implements DbConnector {
  private client: pg.Client | null = null;

  constructor(private readonly config: ConnectionConfig) {}

  async connect(): Promise<void> {
    const c = this.config;
    const client = new pg.Client({
      host: c.host ?? undefined,
      port: c.port ?? 5432,
      database: c.database,
      user: c.username,
      password: c.password ?? undefined,
      ssl: pgSsl(c),
      application_name: 'DVT',
      connectionTimeoutMillis: 20_000,
      keepAlive: true,
      types: { getTypeParser: ((oid: number) => parserFor(oid)) as typeof pg.types.getTypeParser },
    });
    // Without a listener, a dropped connection emits an unhandled 'error' and crashes the process.
    client.on('error', () => undefined);
    try {
      await client.connect();
      await client.query(`SET TIME ZONE 'UTC'`);
      const schema = c.options?.schema;
      if (typeof schema === 'string' && schema.trim()) {
        const path = schema
          .split(',')
          .map((s) => client.escapeIdentifier(s.trim()))
          .join(', ');
        await client.query(`SET search_path TO ${path}`);
      }
      this.client = client;
    } catch (e) {
      await client.end().catch(() => undefined);
      throw toDbError(e, c, 'connect');
    }
  }

  private get conn(): pg.Client {
    if (!this.client) throw new Error('Postgres connector is not connected');
    return this.client;
  }

  async testConnection(): Promise<TestConnectionResult> {
    const start = Date.now();
    try {
      await this.conn.query('SELECT 1');
      const v = await this.conn.query<{ server_version: string }>('SHOW server_version');
      return {
        ok: true,
        serverVersion: `PostgreSQL ${v.rows[0].server_version}`,
        latencyMs: Date.now() - start,
      };
    } catch (e) {
      const err = toDbError(e, this.config, 'connect');
      return { ok: false, error: err.message, detail: err.detail };
    }
  }

  async query(sql: string, opts: QueryOptions): Promise<QueryResult> {
    const client = this.conn;
    const start = Date.now();
    const rows: unknown[][] = [];
    let columns: QueryResult['columns'] = [];
    let truncated = false;
    try {
      // Read-only transaction + server-side cursor: stop at maxRows + 1 without fetching everything.
      await client.query('BEGIN READ ONLY');
      await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(opts.timeoutMs))}`);
      // Binds go with the DECLARE (extended protocol); PG infers each parameter's type from its use.
      // A Date goes as an explicit UTC instant: node-pg would send the Node process's local offset.
      const values = opts.params?.length ? opts.params.map((v) => (v instanceof Date ? v.toISOString() : v)) : undefined;
      await client.query({ text: `DECLARE dvt_cursor NO SCROLL CURSOR FOR ${sql}`, values });
      const limit = opts.maxRows + 1;
      for (;;) {
        const want = Math.min(FETCH_BATCH, limit - rows.length);
        const res = await client.query<unknown[]>({
          text: `FETCH FORWARD ${want} FROM dvt_cursor`,
          rowMode: 'array',
        });
        if (columns.length === 0) {
          columns = res.fields.map((f) => ({
            name: f.name,
            type: TYPE_NAMES[f.dataTypeID] ?? `oid:${f.dataTypeID}`,
          }));
        }
        for (const r of res.rows) rows.push(r);
        if (rows.length >= limit) {
          truncated = true;
          rows.length = opts.maxRows;
          break;
        }
        if (res.rows.length < want) break;
      }
    } catch (e) {
      throw toDbError(e, this.config, 'query');
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
    }
    return { columns, rows, rowCount: rows.length, truncated, durationMs: Date.now() - start };
  }

  async close(): Promise<void> {
    const c = this.client;
    this.client = null;
    if (c) await c.end().catch(() => undefined);
  }
}
