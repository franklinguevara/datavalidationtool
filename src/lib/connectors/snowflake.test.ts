import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from './types';

/** Mocked snowflake-sdk: records options and statements; rows come from `nextRows`. */
const state = vi.hoisted(() => ({
  connectionOptions: [] as Record<string, unknown>[],
  configureCalls: [] as Record<string, unknown>[],
  executed: [] as Record<string, unknown>[],
  cancelled: 0,
  destroyed: 0,
  pulled: 0,
  nextRows: [] as unknown[][],
  columns: [] as { name: string; type: string }[],
  connectError: null as Error | null,
  queryError: null as Error | null,
  hang: false,
}));

vi.mock('snowflake-sdk', () => {
  const createConnection = (opts: Record<string, unknown>) => {
    state.connectionOptions.push(opts);
    return {
      connect: (cb: (err: Error | null) => void) => setTimeout(() => cb(state.connectError), 0),
      destroy: (cb: () => void) => {
        state.destroyed++;
        cb();
      },
      execute: (
        o: Record<string, unknown> & { complete?: (e: Error | null, s: unknown, r?: unknown[]) => void },
      ) => {
        state.executed.push(o);
        const stmt = {
          getColumns: () => state.columns.map((c) => ({ getName: () => c.name, getType: () => c.type })),
          cancel: (cb?: () => void) => {
            state.cancelled++;
            cb?.();
          },
          streamRows: () => {
            if (state.queryError) {
              const err = state.queryError;
              return new Readable({
                read() {
                  this.destroy(err);
                },
              });
            }
            let i = 0;
            return new Readable({
              objectMode: true,
              read() {
                if (state.hang) return;
                if (i < state.nextRows.length) {
                  state.pulled++;
                  this.push(state.nextRows[i++]);
                } else this.push(null);
              },
            });
          },
        };
        if (o.complete) {
          const sql = String(o.sqlText);
          const rows = sql.startsWith('SELECT CURRENT_VERSION') ? [['9.1.0', 'DVT_READONLY', 'DVT_WH']] : [];
          setTimeout(() => o.complete!(state.queryError, stmt, rows), 0);
        }
        return stmt;
      },
    };
  };
  const configure = (o: Record<string, unknown>) => state.configureCalls.push(o);
  return { default: { createConnection, configure }, createConnection, configure };
});

const { SnowflakeConnector, buildConnectionOptions, FETCH_AS_STRING } = await import('./snowflake');

const PEM =
  '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n-----END PRIVATE KEY-----\n';

const cfg = (o: Partial<ConnectionConfig> = {}): ConnectionConfig => ({
  engine: 'SNOWFLAKE',
  connectionType: 'DIRECT',
  database: 'DVT_FIXTURES',
  username: 'DVT_SVC',
  authMethod: 'KEY_PAIR',
  privateKey: PEM,
  privateKeyPassphrase: 'pk-Passphrase-77',
  sfAccount: 'myorg-myaccount',
  sfWarehouse: 'DVT_WH',
  sfRole: 'DVT_READONLY',
  sfSchema: 'TARGET',
  sslMode: 'REQUIRE',
  queryTimeoutSec: 120,
  queryTag: 'dvt:proj1:run1',
  ...o,
});

beforeEach(() => {
  Object.assign(state, {
    connectionOptions: [],
    executed: [],
    cancelled: 0,
    destroyed: 0,
    pulled: 0,
    nextRows: [],
    columns: [],
    connectError: null,
    queryError: null,
    hang: false,
  });
});

describe('Snowflake connection options', () => {
  it('builds KEY_PAIR options (SNOWFLAKE_JWT) with passphrase, no token caching', () => {
    expect(buildConnectionOptions(cfg())).toEqual({
      account: 'myorg-myaccount',
      username: 'DVT_SVC',
      warehouse: 'DVT_WH',
      database: 'DVT_FIXTURES',
      schema: 'TARGET',
      role: 'DVT_READONLY',
      application: 'DVT',
      clientStoreTemporaryCredential: false,
      authenticator: 'SNOWFLAKE_JWT',
      privateKey: PEM,
      privateKeyPass: 'pk-Passphrase-77',
    });
  });

  it('omits privateKeyPass when there is no passphrase', () => {
    expect(buildConnectionOptions(cfg({ privateKeyPassphrase: null }))).not.toHaveProperty('privateKeyPass');
  });

  it('builds PAT options (PROGRAMMATIC_ACCESS_TOKEN)', () => {
    const o = buildConnectionOptions(cfg({ authMethod: 'PAT', token: 'pat-token-xyz', privateKey: null }));
    expect(o).toMatchObject({ authenticator: 'PROGRAMMATIC_ACCESS_TOKEN', token: 'pat-token-xyz' });
    expect(o).not.toHaveProperty('privateKey');
  });

  it('refuses password auth and missing credentials', () => {
    expect(() => buildConnectionOptions(cfg({ authMethod: 'PASSWORD', password: 'x' }))).toThrow(
      /not supported/,
    );
    expect(() => buildConnectionOptions(cfg({ privateKey: null }))).toThrow(/private key/);
    expect(() => buildConnectionOptions(cfg({ authMethod: 'PAT', token: null }))).toThrow(/token/);
    expect(() => buildConnectionOptions(cfg({ sfAccount: null }))).toThrow(/account/);
  });
});

describe('SnowflakeConnector', () => {
  it('configures driver logging once and runs the session setup right after connect', async () => {
    const c = new SnowflakeConnector(cfg());
    await c.connect();
    await new SnowflakeConnector(cfg()).connect();
    expect(state.configureCalls).toHaveLength(1);
    expect(state.configureCalls[0]).toMatchObject({ logLevel: 'ERROR' });
    expect(state.configureCalls[0]).toHaveProperty('customLogger');
    const setup = String(state.executed[0].sqlText);
    expect(setup).toMatch(/^ALTER SESSION SET/);
    expect(setup).toContain("TIMEZONE = 'UTC'");
    expect(setup).toContain('STATEMENT_TIMEOUT_IN_SECONDS = 120');
    expect(setup).toContain("QUERY_TAG = 'dvt:proj1:run1'");
    expect(setup).toContain(`TIMESTAMP_NTZ_OUTPUT_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3'`);
    expect(setup).toContain(`TIMESTAMP_TZ_OUTPUT_FORMAT  = 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZH:TZM'`);
    await c.close();
    expect(state.destroyed).toBe(1);
  });

  it('maps a login failure to a friendly error and leaves nothing open', async () => {
    state.connectError = Object.assign(new Error('Request to Snowflake failed.'), {
      code: 401002,
      response: { status: 404 },
    });
    await expect(new SnowflakeConnector(cfg()).connect()).rejects.toThrow(
      /Invalid Snowflake account identifier/,
    );
    expect(state.executed).toHaveLength(0);
  });

  it('escapes quotes in the query tag', async () => {
    await new SnowflakeConnector(cfg({ queryTag: "dvt:o'brien" })).connect();
    expect(String(state.executed[0].sqlText)).toContain("QUERY_TAG = 'dvt:o''brien'");
  });

  it('streams with fetchAsString for numbers, dates and JSON and converts values', async () => {
    const c = new SnowflakeConnector(cfg());
    await c.connect();
    state.columns = [
      { name: 'SKU', type: 'text' },
      { name: 'PRICE', type: 'fixed' },
      { name: 'CREATED_AT', type: 'timestamp_ntz' },
      { name: 'TS_TZ', type: 'timestamp_tz' },
      { name: 'D', type: 'date' },
      { name: 'V', type: 'variant' },
      { name: 'B', type: 'binary' },
      { name: 'OK', type: 'boolean' },
    ];
    state.nextRows = [
      [
        'P-001',
        '10.5000',
        '2025-06-03T23:59:59.999',
        '2025-06-04T01:59:59.999+02:00',
        '2025-06-01',
        '{"b":1,"a":2}',
        Buffer.from([0xbe, 0xef]),
        true,
      ],
      ['P-002', '20', null, null, null, null, null, false],
    ];
    const r = await c.query('SELECT * FROM products', { timeoutMs: 10_000, maxRows: 100 });
    const exec = state.executed.at(-1)!;
    expect(exec).toMatchObject({ sqlText: 'SELECT * FROM products', streamResult: true, rowMode: 'array' });
    expect(exec.fetchAsString).toEqual(['Number', 'Date', 'JSON']);
    expect(FETCH_AS_STRING).toEqual(['Number', 'Date', 'JSON']);
    expect(r.columns.map((x) => x.name)).toEqual([
      'SKU',
      'PRICE',
      'CREATED_AT',
      'TS_TZ',
      'D',
      'V',
      'B',
      'OK',
    ]);
    expect(r.rows[0]).toEqual([
      'P-001',
      '10.5000',
      '2025-06-03T23:59:59.999Z',
      '2025-06-03T23:59:59.999Z',
      '2025-06-01',
      '{"a":2,"b":1}',
      'beef',
      true,
    ]);
    expect(r.rows[1]).toEqual(['P-002', '20', null, null, null, null, null, false]);
    expect(r).toMatchObject({ truncated: false, rowCount: 2 });
  });

  it('stops at maxRows + 1 and cancels the statement', async () => {
    const c = new SnowflakeConnector(cfg());
    await c.connect();
    state.columns = [{ name: 'N', type: 'fixed' }];
    state.nextRows = Array.from({ length: 1000 }, (_, i) => [String(i)]);
    const r = await c.query('SELECT n FROM big', { timeoutMs: 10_000, maxRows: 5 });
    expect(r).toMatchObject({ truncated: true, rowCount: 5 });
    expect(r.rows).toHaveLength(5);
    expect(state.cancelled).toBe(1);
    expect(state.pulled).toBeLessThan(100);
  });

  it('returns columns for an empty result', async () => {
    const c = new SnowflakeConnector(cfg());
    await c.connect();
    state.columns = [{ name: 'A', type: 'fixed' }];
    const r = await c.query('SELECT a FROM t WHERE 1 = 0', { timeoutMs: 10_000, maxRows: 5 });
    expect(r).toMatchObject({ columns: [{ name: 'A', type: 'fixed' }], rows: [], truncated: false });
  });

  it('cancels and errors on timeout', async () => {
    const c = new SnowflakeConnector(cfg());
    await c.connect();
    state.hang = true;
    await expect(c.query('SELECT 1', { timeoutMs: 30, maxRows: 5 })).rejects.toThrow(/timed out/i);
    expect(state.cancelled).toBe(1);
  });

  it('reports the database error for a failing query', async () => {
    const c = new SnowflakeConnector(cfg());
    await c.connect();
    state.queryError = new Error("SQL compilation error: Object 'NOPE' does not exist or not authorized.");
    await expect(c.query('SELECT * FROM nope', { timeoutMs: 1000, maxRows: 5 })).rejects.toThrow(/NOPE/);
  });

  it('testConnection returns version, role and warehouse', async () => {
    const c = new SnowflakeConnector(cfg());
    await c.connect();
    const r = await c.testConnection();
    expect(r).toMatchObject({
      ok: true,
      serverVersion: 'Snowflake 9.1.0',
      details: { role: 'DVT_READONLY', warehouse: 'DVT_WH' },
    });
  });

  it('never puts secrets in thrown errors', async () => {
    state.connectError = Object.assign(
      new Error(`JWT token is invalid. key=${PEM} pass=pk-Passphrase-77 token=pat-token-xyz`),
      { code: '390144' },
    );
    for (const config of [cfg(), cfg({ authMethod: 'PAT', token: 'pat-token-xyz' })]) {
      const c = new SnowflakeConnector(config);
      const err = await c.connect().then(
        () => null,
        (e: Error & { detail?: string }) => e,
      );
      expect(err).not.toBeNull();
      const text = `${err!.message} ${err!.detail ?? ''}`;
      expect(text).not.toContain('pk-Passphrase-77');
      expect(text).not.toContain('MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7');
      if (config.authMethod === 'PAT') expect(text).not.toContain('pat-token-xyz');
      expect(err!.message).toMatch(/rejected the key pair/);
    }
  });
});
