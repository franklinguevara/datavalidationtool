import 'server-only';
import oracledb from 'oracledb';
import { DbError, toDbError } from './errors';
import { Decimal } from '@/lib/compare/normalize';
import { bytesToHex, jsonToCanonical, toPlain } from './values';
import { WALL_CLOCK, type ConnectionConfig, type DbConnector, type QueryOptions, type QueryResult, type TestConnectionResult } from './types';

/**
 * Named binds `:p1`, `:p2`… A wall-clock string binds as TIMESTAMP from a Date whose LOCAL fields are
 * that wall clock (thin mode encodes DB_TYPE_TIMESTAMP from local fields), so it compares exactly with
 * DATE and TIMESTAMP columns whatever the Node and session time zones; a plain string would go through
 * NLS_DATE_FORMAT and fail (ORA-01843). See docs/decisions.md.
 */
function oracleBinds(params: readonly unknown[] | undefined): oracledb.BindParameters {
  const out: Record<string, oracledb.BindParameter | unknown> = {};
  (params ?? []).forEach((v, i) => {
    const m = typeof v === 'string' ? WALL_CLOCK.exec(v) : null;
    if (m) {
      const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
      out[`p${i + 1}`] = { val: new Date(y, mo - 1, d, h, mi, s), type: oracledb.DB_TYPE_TIMESTAMP };
    } else out[`p${i + 1}`] = v;
  });
  return out as oracledb.BindParameters;
}


const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/**
 * DATE and TIMESTAMP have no zone: the driver builds a JS Date from their fields in the Node
 * process's local zone, so the same local fields give back the wall clock exactly, whatever that
 * zone is. Returned as UTC wall clock like MySQL DATETIME and PostgreSQL timestamp (SPEC §6.2).
 */
export function wallClockIso(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}Z`;
}

/**
 * Oracle's number text, made plain and exact: `.5` → `0.5`, `-.001` → `-0.001`, and exponent
 * forms (BINARY_DOUBLE) without exponents. NaN and Inf stay as text.
 */
export function oracleNumberText(text: string): string {
  const t = text.trim();
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) {
    const plain = new Decimal(t).toFixed();
    return plain === '-0' ? '0' : plain;
  }
  return t;
}

/** Driver value → plain JS (SPEC §6.2), per Oracle column type. */
function fetchTypeHandler(meta: oracledb.Metadata<unknown>): oracledb.FetchTypeResponse | undefined {
  switch (meta.dbType) {
    case oracledb.DB_TYPE_NUMBER:
    case oracledb.DB_TYPE_BINARY_FLOAT:
    case oracledb.DB_TYPE_BINARY_DOUBLE:
    case oracledb.DB_TYPE_BINARY_INTEGER:
      // Exact text from the database, never a JS float.
      return { type: oracledb.STRING, converter: (v: unknown) => (typeof v === 'string' ? oracleNumberText(v) : v) };
    case oracledb.DB_TYPE_CLOB:
    case oracledb.DB_TYPE_NCLOB:
      return { type: oracledb.STRING };
    case oracledb.DB_TYPE_BLOB:
      return { type: oracledb.BUFFER };
    case oracledb.DB_TYPE_DATE:
    case oracledb.DB_TYPE_TIMESTAMP:
      return { converter: (v: unknown) => (v instanceof Date ? wallClockIso(v) : v) };
    case oracledb.DB_TYPE_TIMESTAMP_TZ:
    case oracledb.DB_TYPE_TIMESTAMP_LTZ:
      return { converter: (v: unknown) => (v instanceof Date ? v.toISOString() : v) };
    default:
      return undefined;
  }
}

function convert(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (v instanceof Uint8Array) return bytesToHex(v);
  if (typeof v === 'object' && !(v instanceof Date)) return jsonToCanonical(v);
  return toPlain(v);
}

/** Easy Connect: tcps (TLS) unless SSL is disabled; `options.connectString` replaces it entirely. */
export function oracleConnectString(c: ConnectionConfig): string {
  const custom = c.options?.connectString;
  if (typeof custom === 'string' && custom.trim()) return custom.trim();
  const protocol = c.sslMode === 'DISABLE' ? 'tcp' : 'tcps';
  const host = c.host ?? '';
  const port = c.port ?? 1521;
  const params = protocol === 'tcps' ? `?ssl_server_dn_match=${c.sslMode === 'VERIFY_FULL' ? 'true' : 'false'}` : '';
  return `${protocol}://${host}:${port}/${c.database}${params}`;
}

const isTimeout = (e: unknown) => /NJS-123|DPI-1067|call timeout|timed out/i.test(String((e as Error)?.message ?? e));

export class OracleConnector implements DbConnector {
  private conn: oracledb.Connection | null = null;

  constructor(private readonly config: ConnectionConfig) {
    if (!oracledb.thin) throw new DbError('The Oracle driver must run in thin mode', 'oracledb thick mode');
  }

  async connect(): Promise<void> {
    const c = this.config;
    let conn: oracledb.Connection | null = null;
    try {
      conn = await oracledb.getConnection({
        user: c.username,
        password: c.password ?? undefined,
        connectString: oracleConnectString(c),
        connectTimeout: 20,
        // A CA certificate (PEM) for TLS; otherwise the system trust store.
        ...(c.caCert ? { walletContent: c.caCert } : {}),
      });
      // SPEC_MONITORS_AND_RULES §10 (D-118): instants in UTC; implicit date/number text in a fixed,
      // locale-free ISO form (fetched values do not depend on these: see fetchTypeHandler).
      await conn.execute(
        `ALTER SESSION SET TIME_ZONE = 'UTC'` +
          ` NLS_DATE_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS'` +
          ` NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3'` +
          ` NLS_TIMESTAMP_TZ_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZH:TZM'` +
          ` NLS_NUMERIC_CHARACTERS = '.,'`,
      );
      const schema = c.options?.schema;
      if (typeof schema === 'string' && /^[A-Za-z][A-Za-z0-9_$#]*$/.test(schema.trim())) {
        await conn.execute(`ALTER SESSION SET CURRENT_SCHEMA = ${schema.trim()}`);
      }
      this.conn = conn;
    } catch (e) {
      await conn?.close().catch(() => undefined);
      throw toDbError(e, c, 'connect');
    }
  }

  private async ensure(): Promise<oracledb.Connection> {
    if (!this.conn) await this.connect();
    return this.conn!;
  }

  async testConnection(): Promise<TestConnectionResult> {
    const start = Date.now();
    try {
      const conn = await this.ensure();
      // SPEC_MONITORS_AND_RULES §10: the banner, or SELECT 1 FROM DUAL without the privilege on v$version.
      // The version shown comes from the driver handshake ("Oracle 23.x"), the same with or without it.
      try {
        await conn.execute('SELECT banner FROM v$version WHERE ROWNUM = 1');
      } catch {
        await conn.execute('SELECT 1 FROM DUAL');
      }
      return { ok: true, serverVersion: `Oracle ${conn.oracleServerVersionString}`, latencyMs: Date.now() - start };
    } catch (e) {
      const err = toDbError(e, this.config, 'connect');
      return { ok: false, error: err.message, detail: err.detail };
    }
  }

  async query(sql: string, opts: QueryOptions): Promise<QueryResult> {
    const conn = await this.ensure();
    const start = Date.now();
    const limit = opts.maxRows + 1;
    try {
      conn.callTimeout = Math.max(1, Math.floor(opts.timeoutMs));
      // SPEC §6.2: a read-only transaction, always rolled back.
      await conn.execute('SET TRANSACTION READ ONLY');
      const r = await conn.execute<unknown[]>(sql, opts.params?.length ? oracleBinds(opts.params) : [], {
        outFormat: oracledb.OUT_FORMAT_ARRAY,
        maxRows: limit,
        fetchTypeHandler,
      });
      const rows = (r.rows ?? []).map((row) => row.map(convert));
      const truncated = rows.length > opts.maxRows;
      if (truncated) rows.length = opts.maxRows;
      const columns = (r.metaData ?? []).map((m) => ({ name: m.name, type: String(m.dbTypeName ?? m.dbType ?? 'unknown').toLowerCase() }));
      return { columns, rows, rowCount: rows.length, truncated, durationMs: Date.now() - start };
    } catch (e) {
      if (isTimeout(e)) {
        // A call timeout leaves the connection unusable: drop it, reconnect for the next check.
        this.conn = null;
        await conn.close().catch(() => undefined);
        throw toDbError(Object.assign(new Error(`Query timed out after ${opts.timeoutMs} ms`), { code: 'ETIMEOUT' }), this.config, 'query');
      }
      throw toDbError(e, this.config, 'query');
    } finally {
      if (this.conn) {
        this.conn.callTimeout = 0;
        await this.conn.rollback().catch(() => undefined);
      }
    }
  }

  async close(): Promise<void> {
    const conn = this.conn;
    this.conn = null;
    await conn?.close().catch(() => undefined);
  }
}
