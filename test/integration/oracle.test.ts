import { describe, expect, it } from 'vitest';
import { testConnection, withConnector, type ConnectionConfig } from '@/lib/connectors';
import { runCheck } from '@/lib/runs/check-runner';
import type { SnapshotCheck } from '@/lib/runs/snapshot';
import { pairChecks, parseChecksFile } from '@/lib/sql-parser';
import { expected, readFixtureFile, view } from '../../fixtures/cross-engine-customers/model';
import { FIXTURES, reachable } from './helpers';

/**
 * The Oracle connector (BUILD_PLAN Phase 7, D-103) against Oracle 23ai Free in thin mode:
 * fixtures/target-oracle holds the test report 1650 target (Appendix A + B) and a types table.
 * Start it with `docker compose --profile oracle up -d` (large image); skipped when not running.
 */
const oracleUp = await reachable(15210);
if (!oracleUp) console.warn('[integration] Oracle fixture not running (docker compose --profile oracle up -d): Oracle tests skipped');

const ORA = FIXTURES.targetOracle;
const OWNER: ConnectionConfig = { ...ORA, username: 'dvt_owner', password: 'Owner-Ora-pw-2026' };
const Q = { timeoutMs: 30_000, maxRows: 10_000 };

describe.skipIf(!oracleUp)('Oracle connector (thin mode)', () => {
  it('tests the connection and reports the server version', async () => {
    expect(await testConnection(ORA)).toMatchObject({ ok: true, serverVersion: expect.stringMatching(/^Oracle 23\./) });
  });

  it('converts every type to plain, exact values (SPEC §6.2)', async () => {
    const r = await withConnector(ORA, (c) => c.query('SELECT * FROM sample_customers ORDER BY id', Q));
    expect(r.columns.map((c) => c.name)).toEqual(['ID', 'NAME', 'MIDDLE_NAME', 'IS_ACTIVE', 'BIRTH_DATE', 'CREATED_AT', 'UPDATED_AT', 'BALANCE', 'CREDIT', 'RATIO', 'NOTES', 'RAW_BYTES']);
    expect(r.rows).toEqual([
      // '' is stored as NULL by Oracle; DATE carries a time; TIMESTAMP WITH TIME ZONE → UTC instant.
      ['1', 'Ana', null, true, '1990-05-01T00:00:00.000Z', '2024-01-15T09:30:00.000Z', '2024-03-10T06:30:00.000Z', '10.5', '100', '0.1', 'long text', 'deadbeef'],
      ['2', 'Benjamin', 'Lee', false, '1985-12-31T18:45:00.000Z', '2024-07-04T23:59:59.123Z', '2024-07-04T16:00:00.000Z', '0', '5', '-2.5', null, null],
      ['3', 'Chloé', null, null, null, null, null, null, null, null, null, null],
    ]);
  });

  it('keeps big and small numbers exact', async () => {
    const r = await withConnector(ORA, (c) => c.query('SELECT 0.5 AS a, -0.001 AS b, 12345678901234567890.123456789 AS c, 1e30 AS d FROM dual', Q));
    expect(r.rows).toEqual([['0.5', '-0.001', '12345678901234567890.123456789', '1000000000000000000000000000000']]);
  });

  it('test report 1650 with Oracle as the target: MySQL → Oracle gives exactly the Run 2 answer key', async () => {
    const pair = pairChecks(parseChecksFile(readFixtureFile('checks/legacy_mysql_checks.sql')), parseChecksFile(readFixtureFile('checks/target_postgres_checks.sql')));
    const key = expected().run2;
    const out: Record<string, unknown> = {};
    let total = 0;
    await withConnector({ ...FIXTURES.targetMysql, database: 'dvt_xe_source' }, (s) =>
      withConnector(ORA, async (t) => {
        for (const c of pair.checks) {
          const o = await runCheck(c as unknown as SnapshotCheck, s, t, { sourceTimeoutMs: 30_000, targetTimeoutMs: 30_000, maxRows: 10_000, maxDefects: 10_000 });
          total += o.defectCount;
          out[c.name] = view(o as never);
        }
      }),
    );
    expect({ checks: out, defectsTotal: total }).toEqual({ checks: key.checks, defectsTotal: key.defectsTotal });
  });

  it('flags truncation at maxRows and keeps working', async () => {
    await withConnector(ORA, async (c) => {
      const r = await c.query('SELECT id FROM customers ORDER BY id', { ...Q, maxRows: 5 });
      expect(r).toMatchObject({ truncated: true, rowCount: 5 });
      expect((await c.query('SELECT 1 AS one FROM dual', Q)).rows).toEqual([['1']]);
    });
  });

  it('enforces the query timeout and reconnects for the next query', async () => {
    await withConnector(ORA, async (c) => {
      await expect(c.query('SELECT COUNT(*) FROM all_objects a, all_objects b, all_objects c', { ...Q, timeoutMs: 500 })).rejects.toThrow(/timed out/i);
      expect((await c.query('SELECT 1 AS one FROM dual', Q)).rows).toEqual([['1']]);
    });
  });

  it('runs every query in a read-only transaction, even for an account that can write', async () => {
    await withConnector(OWNER, async (c) => {
      await expect(c.query("INSERT INTO audit_trail VALUES ('through DVT')", Q)).rejects.toThrow(/ORA-01456/);
      await expect(c.query('SELECT write_note_in_tx() FROM dual', Q)).rejects.toThrow(/ORA-/);
      expect((await c.query('SELECT COUNT(*) AS n FROM audit_trail', Q)).rows).toEqual([['0']]);
    });
  });

  it('explains a wrong password without echoing it', async () => {
    const r = await testConnection({ ...ORA, password: 'Wrong-Ora-secret-1' });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/Authentication failed/) });
    expect(JSON.stringify(r)).not.toContain('Wrong-Ora-secret-1');
  });

  it('explains an unknown service name', async () => {
    expect(await testConnection({ ...ORA, database: 'NOPE' })).toMatchObject({ ok: false, error: expect.stringMatching(/service name/) });
  });
});
