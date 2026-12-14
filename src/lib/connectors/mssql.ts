import 'server-only';
import sql from 'mssql';
import { toDbError } from './errors';
import { bytesToHex, dateToIsoDate, numberToString, toPlain } from './values';
import { WALL_CLOCK, type ConnectionConfig, type DbConnector, type QueryOptions, type QueryResult, type TestConnectionResult } from './types';

/**
 * `@p1`, `@p2`… inputs. A wall-clock string binds as DATETIME2 built from UTC fields (the pool runs with
 * `useUTC`, so the server receives exactly that wall clock, independent of DATEFORMAT and the Node time
 * zone); anything else lets the driver infer the type.
 */
function addInputs(req: sql.Request, params: readonly unknown[] | undefined): void {
  (params ?? []).forEach((v, i) => {
    const m = typeof v === 'string' ? WALL_CLOCK.exec(v) : null;
    if (m) {
      const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
      req.input(`p${i + 1}`, sql.DateTime2(0), new Date(Date.UTC(y, mo - 1, d, h, mi, s)));
    } else req.input(`p${i + 1}`, v);
  });
}

interface ColumnMeta {
  index: number;
  name: string;
  type?: { declaration?: string };
}

/**
 * Converts one tedious value. Note: tedious returns DECIMAL/NUMERIC/MONEY as JS numbers; they are
 * converted to the shortest exact decimal string, which is exact up to 15 significant digits
 * (see docs/decisions.md — CAST wider values to VARCHAR in the check SQL).
 */
function convert(v: unknown, type: string): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    if (type === 'date') return dateToIsoDate(v);
    if (type === 'time') return v.toISOString().slice(11, 23);
    return v.toISOString();
  }
  if (typeof v === 'number') return numberToString(v);
  if (v instanceof Uint8Array) return bytesToHex(v);
  return toPlain(v);
}

export class MssqlConnector implements DbConnector {
  private pool: sql.ConnectionPool | null = null;

  constructor(private readonly config: ConnectionConfig) {}

  async connect(): Promise<void> {
    const c = this.config;
    const o = c.options ?? {};
    const instanceName = typeof o.instanceName === 'string' && o.instanceName ? o.instanceName : undefined;
    const encrypt = typeof o.encrypt === 'boolean' ? o.encrypt : c.sslMode !== 'DISABLE';
    const trustServerCertificate =
      typeof o.trustServerCertificate === 'boolean' ? o.trustServerCertificate : c.sslMode !== 'VERIFY_FULL';
    const pool = new sql.ConnectionPool({
      server: c.host ?? 'localhost',
      port: instanceName ? undefined : (c.port ?? 1433),
      database: c.database,
      user: c.username,
      password: c.password ?? undefined,
      connectionTimeout: 20_000,
      requestTimeout: c.queryTimeoutSec * 1000,
      pool: { max: 1, min: 0 },
      options: {
        encrypt,
        trustServerCertificate,
        instanceName,
        useUTC: true,
        appName: 'DVT',
        serverName: c.tlsServername,
        cryptoCredentialsDetails: c.caCert ? { ca: c.caCert } : undefined,
      },
    });
    pool.on('error', () => undefined);
    try {
      await pool.connect();
      this.pool = pool;
    } catch (e) {
      await pool.close().catch(() => undefined);
      throw toDbError(e, c, 'connect');
    }
  }

  private get conn(): sql.ConnectionPool {
    if (!this.pool) throw new Error('SQL Server connector is not connected');
    return this.pool;
  }

  async testConnection(): Promise<TestConnectionResult> {
    const start = Date.now();
    try {
      await this.conn.request().query('SELECT 1 AS one');
      const r = await this.conn.request().query<{ v: string }>('SELECT @@VERSION AS v');
      const v = String(r.recordset[0]?.v ?? '')
        .split('\n')[0]
        .trim();
      return { ok: true, serverVersion: v, latencyMs: Date.now() - start };
    } catch (e) {
      const err = toDbError(e, this.config, 'connect');
      return { ok: false, error: err.message, detail: err.detail };
    }
  }

  async query(sqlText: string, opts: QueryOptions): Promise<QueryResult> {
    const start = Date.now();
    const rows: unknown[][] = [];
    let columns: QueryResult['columns'] = [];
    let types: string[] = [];
    let truncated = false;
    let timedOut = false;
    const limit = opts.maxRows + 1;

    // Always rolled back: DVT never commits anything (SPEC §6.2).
    const tx = new sql.Transaction(this.conn);
    try {
      await tx.begin();
      await new Promise<void>((resolve, reject) => {
        const req = new sql.Request(tx);
        req.stream = true;
        req.arrayRowMode = true;
        addInputs(req, opts.params);
        const timer = setTimeout(
          () => {
            timedOut = true;
            req.cancel();
          },
          Math.max(1, opts.timeoutMs),
        );
        req.on('recordset', (cols: ColumnMeta[] | Record<string, ColumnMeta>) => {
          if (columns.length > 0) return;
          const list = (Array.isArray(cols) ? cols : Object.values(cols)).sort((a, b) => a.index - b.index);
          columns = list.map((col) => ({ name: col.name, type: col.type?.declaration ?? 'unknown' }));
          types = columns.map((col) => col.type);
        });
        req.on('row', (row: unknown[]) => {
          if (truncated) return;
          rows.push(row.map((v, i) => convert(v, types[i])));
          if (rows.length >= limit) {
            truncated = true;
            rows.length = opts.maxRows;
            req.cancel();
          }
        });
        req.on('error', (err: Error) => {
          if (truncated) return;
          clearTimeout(timer);
          reject(
            timedOut
              ? Object.assign(new Error(`Query timed out after ${opts.timeoutMs} ms`), { code: 'ETIMEOUT' })
              : err,
          );
        });
        req.on('done', () => {
          clearTimeout(timer);
          resolve();
        });
        req.query(sqlText);
      });
    } catch (e) {
      throw toDbError(e, this.config, 'query');
    } finally {
      await tx.rollback().catch(() => undefined);
    }
    return { columns, rows, rowCount: rows.length, truncated, durationMs: Date.now() - start };
  }

  async close(): Promise<void> {
    const p = this.pool;
    this.pool = null;
    if (p) await p.close().catch(() => undefined);
  }
}
