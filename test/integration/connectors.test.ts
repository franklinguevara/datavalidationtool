import { describe, expect, it } from 'vitest';
import { utils } from 'ssh2';
import { createConnector, testConnection, withConnector, type ConnectionConfig } from '@/lib/connectors';
import { parseChecksFile } from '@/lib/sql-parser';
import { FIXTURES, expectedChecks, reachable, runFixtureChecks } from './helpers';

const OPTS = { timeoutMs: 30_000, maxRows: 10_000 };
const mssqlUp = await reachable(14330);
if (!mssqlUp)
  console.warn(
    '[integration] SQL Server fixture not running (docker compose --profile mssql up -d): MSSQL tests skipped',
  );

const engines: [string, ConnectionConfig, boolean][] = [
  ['Postgres (source)', FIXTURES.sourcePg, true],
  ['Postgres (target)', FIXTURES.targetPg, true],
  ['MySQL', FIXTURES.targetMysql, true],
  ['SQL Server', FIXTURES.targetMssql, mssqlUp],
  ['Postgres via SSH tunnel', FIXTURES.sourcePgViaSsh, true],
];

describe.each(engines)('%s', (_name, config, enabled) => {
  it.skipIf(!enabled)('testConnection reports ok with a server version', async () => {
    const r = await testConnection(config);
    expect(r).toMatchObject({ ok: true });
    if (r.ok) {
      expect(r.serverVersion).toMatch(/PostgreSQL|MySQL|SQL Server/);
      expect(r.latencyMs).toBeGreaterThanOrEqual(0);
    }
  });

  it.skipIf(!enabled)('fails with a friendly message and never leaks the password', async () => {
    const r = await testConnection({ ...config, password: 'Wrong-Secret-pw-123!' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/Authentication failed/);
      expect(`${r.error} ${r.detail}`).not.toContain('Wrong-Secret-pw-123!');
    }
  });
});

describe('value conversion (SPEC §6.2)', () => {
  const productsSql = 'SELECT sku, price, description, created_at FROM products ORDER BY sku';
  const targetProductsSql: Record<string, string> = {
    POSTGRES: productsSql,
    MYSQL: productsSql,
    MSSQL: 'SELECT sku, price, description, created_at FROM dbo.products ORDER BY sku',
  };

  it.each([
    ['Postgres', FIXTURES.sourcePg, '10.50'],
    ['MySQL', FIXTURES.targetMysql, '10.5000'],
  ] as const)('%s returns decimals as exact strings and timestamps as ISO UTC', async (_n, config, price) => {
    const r = await withConnector(config, (c) => c.query(targetProductsSql[config.engine], OPTS));
    expect(r.columns.map((c) => c.name.toLowerCase())).toEqual(['sku', 'price', 'description', 'created_at']);
    expect(r.rows[0]).toEqual(['P-001', price, 'Basic widget', '2025-06-01T08:00:00.000Z']);
    const p3 = r.rows.find((row) => row[0] === 'P-003')!;
    expect(p3[3]).toBe('2025-06-03T23:59:59.999Z');
    expect(r.truncated).toBe(false);
    expect(r.rowCount).toBe(r.rows.length);
  });

  it.skipIf(!mssqlUp)('SQL Server returns decimals as strings and datetimes as ISO UTC', async () => {
    const r = await withConnector(FIXTURES.targetMssql, (c) => c.query(targetProductsSql.MSSQL, OPTS));
    expect(r.rows[0]).toEqual(['P-001', '10.5', 'Basic widget', '2025-06-01T08:00:00.000Z']);
  });

  it('Postgres converts booleans, json, bytea, dates and big numbers', async () => {
    const r = await withConnector(FIXTURES.sourcePg, (c) =>
      c.query(
        `SELECT true AS b, '{"b":1,"a":2}'::jsonb AS j, '\\xdead'::bytea AS bin, DATE '2026-01-02' AS d,
                12345678901234567890123.456789::numeric AS n, 9007199254740993::int8 AS big,
                TIMESTAMPTZ '2026-01-01 10:00:00+02' AS tz, NULL::text AS nul`,
        OPTS,
      ),
    );
    expect(r.rows[0]).toEqual([
      true,
      '{"a":2,"b":1}',
      'dead',
      '2026-01-02',
      '12345678901234567890123.456789',
      '9007199254740993',
      '2026-01-01T08:00:00.000Z',
      null,
    ]);
  });
});

describe('limits', () => {
  it('Postgres stops at maxRows + 1 and flags truncation', async () => {
    const r = await withConnector(FIXTURES.sourcePg, (c) =>
      c.query('SELECT generate_series(1, 100000) AS n', { ...OPTS, maxRows: 3 }),
    );
    expect(r).toMatchObject({ truncated: true, rowCount: 3 });
    expect(r.rows).toEqual([['1'], ['2'], ['3']]);
  });

  it('MySQL flags truncation and keeps working for the next query', async () => {
    await withConnector(FIXTURES.targetMysql, async (c) => {
      const r = await c.query('SELECT order_id FROM orders ORDER BY order_id', { ...OPTS, maxRows: 3 });
      expect(r).toMatchObject({ truncated: true, rowCount: 3 });
      const again = await c.query('SELECT COUNT(*) AS n FROM orders', OPTS);
      expect(again.rows).toEqual([['11']]);
    });
  });

  it.skipIf(!mssqlUp)('SQL Server flags truncation and keeps working for the next query', async () => {
    await withConnector(FIXTURES.targetMssql, async (c) => {
      const r = await c.query('SELECT order_id FROM dbo.orders ORDER BY order_id', { ...OPTS, maxRows: 3 });
      expect(r).toMatchObject({ truncated: true, rowCount: 3 });
      const again = await c.query('SELECT COUNT(*) AS n FROM dbo.orders', OPTS);
      expect(again.rows).toEqual([['11']]);
    });
  });

  it('Postgres enforces the query timeout', async () => {
    await withConnector(FIXTURES.sourcePg, async (c) => {
      await expect(c.query('SELECT pg_sleep(5)', { ...OPTS, timeoutMs: 300 })).rejects.toThrow(
        /timed out|timeout/i,
      );
      expect((await c.query('SELECT 1 AS one', OPTS)).rows).toEqual([['1']]);
    });
  });

  it('MySQL enforces the query timeout and reconnects', async () => {
    await withConnector(FIXTURES.targetMysql, async (c) => {
      await expect(c.query('SELECT SLEEP(5)', { ...OPTS, timeoutMs: 500 })).rejects.toThrow(
        /timed out|timeout/i,
      );
      expect((await c.query('SELECT 1 AS one', OPTS)).rows).toEqual([['1']]);
    });
  });

  it.skipIf(!mssqlUp)('SQL Server enforces the query timeout', async () => {
    await withConnector(FIXTURES.targetMssql, async (c) => {
      await expect(
        c.query(
          'WITH n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 100000000) SELECT COUNT_BIG(*) AS c FROM n OPTION (MAXRECURSION 0)',
          {
            ...OPTS,
            timeoutMs: 300,
          },
        ),
      ).rejects.toThrow(/timed out/i);
      expect((await c.query('SELECT 1 AS one', OPTS)).rows).toEqual([['1']]);
    });
  });
});

describe('read-only (SPEC §6.2, §15)', () => {
  it('the parser rejects a crafted UPDATE check', () => {
    const r = parseChecksFile('-- @check: evil\nUPDATE customers SET balance = 0');
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it('a side-effecting function inside a SELECT fails in the Postgres read-only transaction', async () => {
    await withConnector(FIXTURES.sourcePg, async (c) => {
      await expect(c.query('SELECT dvt_side_effect()', OPTS)).rejects.toThrow(/read-only transaction/i);
      const r = await c.query('SELECT COUNT(*) AS n FROM side_effects', OPTS);
      expect(r.rows).toEqual([['0']]);
    });
  });

  it('a failing query leaves the connection usable (rolled back)', async () => {
    await withConnector(FIXTURES.targetMysql, async (c) => {
      await expect(c.query('SELECT * FROM no_such_table', OPTS)).rejects.toThrow(/no_such_table/);
      expect((await c.query('SELECT 1 AS one', OPTS)).rows).toEqual([['1']]);
    });
  });
});

describe('connection errors are friendly', () => {
  it('connection refused', async () => {
    const r = await testConnection({ ...FIXTURES.sourcePg, port: 1 });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Connection refused/) });
  });

  it('DNS failure', async () => {
    const r = await testConnection({ ...FIXTURES.targetMysql, host: 'no-such-host.invalid.' });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Host not found/) });
  });

  it('SSL required by the client but not offered by the server', async () => {
    const r = await testConnection({ ...FIXTURES.sourcePg, sslMode: 'REQUIRE' });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/TLS\/SSL/) });
  });

  it('Oracle can be turned off with DVT_ENABLE_ORACLE=false (D-103)', async () => {
    process.env.DVT_ENABLE_ORACLE = 'false';
    try {
      const r = await testConnection({ ...FIXTURES.sourcePg, engine: 'ORACLE' });
      expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/turned off/) });
      expect(() => createConnector({ ...FIXTURES.sourcePg, engine: 'ORACLE' })).toThrow(/turned off/);
    } finally {
      delete process.env.DVT_ENABLE_ORACLE;
    }
  });
});

describe('SSH tunnel (SPEC §6.3)', () => {
  it('rejects an unknown key with a friendly message and no key material', async () => {
    const other = utils.generateKeyPairSync('ed25519');
    const r = await testConnection({
      ...FIXTURES.sourcePgViaSsh,
      ssh: { ...FIXTURES.sourcePgViaSsh.ssh, privateKey: other.private },
    });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/SSH authentication failed/) });
    if (!r.ok) expect(`${r.error}${r.detail}`).not.toContain(other.private.split('\n')[1]);
  });

  it('reports a refused bastion', async () => {
    const r = await testConnection({
      ...FIXTURES.sourcePgViaSsh,
      ssh: { ...FIXTURES.sourcePgViaSsh.ssh, port: 1 },
    });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Connection refused|SSH/) });
  });

  it('reports a database the bastion cannot reach', async () => {
    const r = await testConnection({ ...FIXTURES.sourcePgViaSsh, host: 'fixture-source-pg', port: 6543 });
    expect(r).toMatchObject({
      ok: false,
      error: expect.stringMatching(/SSH tunnel could not reach the database/),
    });
  });

  it('reports an unreadable private key', async () => {
    const r = await testConnection({
      ...FIXTURES.sourcePgViaSsh,
      ssh: { ...FIXTURES.sourcePgViaSsh.ssh, privateKey: 'not a key at all' },
    });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/SSH/) });
  });
});

describe('fixtures end to end: connectors + comparator match fixtures/expected.json', () => {
  const expected = expectedChecks();
  const cases: [string, ConnectionConfig, ConnectionConfig, string, boolean][] = [
    ['PG ↔ PG', FIXTURES.sourcePg, FIXTURES.targetPg, 'target_checks.sql', true],
    ['PG ↔ MySQL', FIXTURES.sourcePg, FIXTURES.targetMysql, 'target_checks.mysql.sql', true],
    ['PG ↔ SQL Server', FIXTURES.sourcePg, FIXTURES.targetMssql, 'target_checks.mssql.sql', mssqlUp],
    ['PG (SSH) ↔ PG', FIXTURES.sourcePgViaSsh, FIXTURES.targetPg, 'target_checks.sql', true],
  ];
  it.each(cases)('%s', async (_n, source, target, file, enabled) => {
    if (!enabled) return;
    const actual = await runFixtureChecks(source, target, file);
    expect(actual).toEqual(expected);
  });
});
