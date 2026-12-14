import { describe, expect, it } from 'vitest';
import type { DbConnector, QueryResult } from '@/lib/connectors/types';
import { NO_WINDOW_MESSAGE, readOnlyViolation, runCheck } from './check-runner';
import { runStatusFrom } from './status';
import { checkEvidence, sha256 } from './evidence';
import { buildSnapshot, type SnapshotCheck } from './snapshot';

const result = (rows: unknown[][], o: Partial<QueryResult> = {}): QueryResult => ({
  columns: [
    { name: 'id', type: 'int' },
    { name: 'v', type: 'text' },
  ],
  rows,
  rowCount: rows.length,
  truncated: false,
  durationMs: 7,
  ...o,
});

const fake = (impl: (sql: string) => Promise<QueryResult>): DbConnector & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    connect: async () => undefined,
    close: async () => undefined,
    testConnection: async () => ({ ok: true, serverVersion: 'x', latencyMs: 0 }),
    query: (sql) => {
      calls.push(sql);
      return impl(sql);
    },
  };
};

const check: SnapshotCheck = {
  name: 'c',
  description: null,
  sourceSql: 'SELECT id, v FROM s',
  targetSql: 'SELECT id, v FROM t',
  keyColumns: ['id'],
  ignoreColumns: [],
  tolerance: '0',
  caseInsensitive: false,
  trim: false,
};
const opts = { sourceTimeoutMs: 1000, targetTimeoutMs: 1000, maxRows: 100, maxDefects: 2 };

describe('runCheck', () => {
  it('compares both results and caps stored defects', async () => {
    const src = fake(async () =>
      result([
        [1, 'a'],
        [2, 'b'],
        [3, 'c'],
      ]),
    );
    const tgt = fake(async () => result([[1, 'x']]));
    const o = await runCheck(check, src, tgt, opts);
    expect(o).toMatchObject({
      status: 'FAIL',
      sourceRowCount: 3,
      targetRowCount: 1,
      defectCount: 3,
      sourceDurationMs: 7,
      errorSide: null,
      sourceColumns: ['id', 'v'],
      targetColumns: ['id', 'v'],
    });
    expect(o.defects).toHaveLength(2);
    expect(o.defectSummary).toEqual({ MISSING_IN_TARGET: 2, VALUE_MISMATCH: 1 });
    expect(src.calls).toEqual(['SELECT id, v FROM s']);
    expect(tgt.calls).toEqual(['SELECT id, v FROM t']);
  });

  it('passes on equal data', async () => {
    const same = fake(async () => result([[1, 'a']]));
    expect((await runCheck(check, same, same, opts)).status).toBe('PASS');
  });

  it('reports the failing side, or both', async () => {
    const ok = fake(async () => result([]));
    const bad = fake(async () => {
      throw new Error('relation "t" does not exist');
    });
    expect(await runCheck(check, ok, bad, opts)).toMatchObject({
      status: 'ERROR',
      errorSide: 'TARGET',
      errorMessage: 'Target query failed: relation "t" does not exist',
      sourceRowCount: 0,
    });
    const both = await runCheck(check, bad, bad, opts);
    expect(both).toMatchObject({ status: 'ERROR', errorSide: 'SOURCE' });
    expect(both.errorMessage).toMatch(/Source query failed.*Target query failed/);
  });

  it('errors when a side is truncated', async () => {
    const big = fake(async () => result([[1, 'a']], { truncated: true }));
    const small = fake(async () => result([[1, 'a']]));
    expect(await runCheck(check, small, big, opts)).toMatchObject({
      status: 'ERROR',
      errorSide: 'TARGET',
      errorMessage: expect.stringMatching(/exceeds DVT_MAX_ROWS_PER_CHECK \(100 rows\) on the target side/),
    });
  });

  it('turns a comparison error (missing key column) into ERROR', async () => {
    const noKey = fake(async () => ({ ...result([['a']]), columns: [{ name: 'v', type: 'text' }] }));
    const o = await runCheck(check, noKey, noKey, opts);
    expect(o).toMatchObject({
      status: 'ERROR',
      errorSide: null,
      errorMessage: expect.stringMatching(/Key column "id"/),
    });
  });

  it('refuses SQL that fails the read-only guard without running anything', async () => {
    const src = fake(async () => result([]));
    const o = await runCheck({ ...check, targetSql: 'DELETE FROM t' }, src, src, opts);
    expect(o).toMatchObject({
      status: 'ERROR',
      errorSide: 'TARGET',
      errorMessage: expect.stringMatching(/read-only guard/),
    });
    expect(src.calls).toEqual([]);
    expect(readOnlyViolation('SELECT 1')).toBeNull();
  });
});

describe('runStatusFrom', () => {
  it('follows SPEC §8.1', () => {
    expect(runStatusFrom({ passed: 3, failed: 0, errored: 0 })).toBe('PASSED');
    expect(runStatusFrom({ passed: 1, failed: 1, errored: 0 })).toBe('FAILED');
    expect(runStatusFrom({ passed: 1, failed: 1, errored: 1 })).toBe('ERROR');
    expect(runStatusFrom({ passed: 0, failed: 0, errored: 0 })).toBe('ERROR');
  });
});

describe('buildSnapshot', () => {
  it('keeps enabled checks in order and no secrets', () => {
    const conn = (role: string) => ({
      role,
      label: role,
      engine: 'POSTGRES',
      connectionType: 'SSH_TUNNEL',
      host: 'h',
      port: 1,
      database: 'd',
      sfAccount: null,
      sfWarehouse: null,
      sfRole: null,
      sshHost: 'bastion',
      passwordEnc: 'v1:secret',
    });
    const mk = (name: string, sortOrder: number, disabled = false) => ({
      ...check,
      name,
      sortOrder,
      disabled,
      tolerance: { toString: () => '0.01' },
    });
    const s = buildSnapshot(
      {
        name: 'p',
        timezone: 'UTC',
        connections: [conn('SOURCE'), conn('TARGET')],
        checks: [mk('b', 2), mk('a', 1), mk('off', 0, true)],
      },
      { maxRowsPerCheck: 1, maxDefectsStoredPerCheck: 2 },
    );
    expect(s.checks.map((c) => c.name)).toEqual(['a', 'b']);
    expect(s.checks[0].tolerance).toBe('0.01');
    expect(s.source).toMatchObject({ label: 'SOURCE', sshHost: 'bastion' });
    expect(JSON.stringify(s)).not.toContain('secret');
  });

  it('records the evidence trail: user, checks file hash and SQL hashes (test report 1650, F9, F11)', () => {
    const file = '-- @check: a\nSELECT 1';
    const conn = (role: string) => ({
      role,
      label: role,
      engine: 'MYSQL',
      connectionType: 'DIRECT',
      host: 'h',
      port: 3306,
      database: 'd',
      username: 'validator',
      sfAccount: null,
      sfWarehouse: null,
      sfRole: null,
      sshHost: null,
      sqlFileName: `${role.toLowerCase()}.sql`,
      sqlFileContent: file,
      sqlUploadedAt: new Date('2026-12-10T06:00:00Z'),
    });
    const s = buildSnapshot(
      { name: 'p', timezone: 'UTC', connections: [conn('SOURCE'), conn('TARGET')], checks: [{ ...check, sortOrder: 0, disabled: false, tolerance: { toString: () => '0' } }] },
      { maxRowsPerCheck: 1, maxDefectsStoredPerCheck: 2 },
    );
    expect(s.source).toMatchObject({
      username: 'validator',
      checksFile: { name: 'source.sql', sha256: sha256(file), uploadedAt: '2026-12-10T06:00:00.000Z' },
    });
    expect(s.checks[0]).toMatchObject({ sourceSqlSha256: sha256(check.sourceSql), targetSqlSha256: sha256(check.targetSql) });
    // The file itself is not copied into the snapshot.
    expect(JSON.stringify(s)).not.toContain('SELECT 1');
  });
});

describe('checkEvidence', () => {
  it('uses stored hashes and computes them for runs before they were stored', () => {
    const base = { ...check, description: 'd' };
    expect(checkEvidence({ ...base, sourceSqlSha256: 'stored', targetSqlSha256: 'stored2' })).toMatchObject({ sourceSqlSha256: 'stored', targetSqlSha256: 'stored2' });
    expect(checkEvidence(base)).toMatchObject({ sourceSqlSha256: sha256(check.sourceSql), targetSqlSha256: sha256(check.targetSql) });
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('runCheck classification (SPEC_MONITORS_AND_RULES §7.1)', () => {
  const src = fake(async () =>
    result([
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ]),
  );
  const tgt = fake(async () => result([[3, 'x']]));
  const ruleSet = {
    version: 1 as const,
    name: 'demo',
    unmatchedTier: 'REVIEW' as const,
    rules: [{ name: 'Values must match', when: { columns: ['v'] }, tier: 'EXTREME' as const, enabled: true }],
  };

  it('without a rule set every difference is REVIEW with exact counts (A2)', async () => {
    const o = await runCheck(check, src, tgt, { ...opts, ruleSet: null });
    expect(o.tierCounts).toEqual({ expected: 0, review: 3, extreme: 0 });
    expect(o.defects).toHaveLength(2);
    expect(o.defects.every((d) => d.tier === 'REVIEW' && d.ruleName === null)).toBe(true);
  });

  it('classifies every difference, counts exactly and caps Extreme first', async () => {
    const o = await runCheck(check, src, tgt, { ...opts, maxDefects: 1, ruleSet });
    expect(o.defectCount).toBe(3);
    expect(o.tierCounts).toEqual({ expected: 0, review: 2, extreme: 1 });
    expect(o.defects).toEqual([expect.objectContaining({ type: 'VALUE_MISMATCH', tier: 'EXTREME', ruleName: 'Values must match' })]);
  });

  it('does not classify when no rule set option is given', async () => {
    const o = await runCheck(check, src, tgt, opts);
    expect(o.tierCounts).toBeUndefined();
  });
});

describe('runCheck time window (SPEC_MONITORS_AND_RULES §2.4)', () => {
  const windowed: SnapshotCheck = { ...check, sourceSql: 'SELECT id, v FROM s WHERE at >= {{window_start}} AND at < {{window_end}}' };
  const w = { start: new Date('2026-03-28T00:00:00Z'), end: new Date('2026-03-29T00:00:00Z') };

  it('binds the window per engine and never puts values in the SQL text', async () => {
    const seen: { sql: string; params?: unknown[] }[] = [];
    const src: DbConnector = { ...fake(async () => result([[1, 'a']])), query: async (sql, q) => (seen.push({ sql, params: q.params }), result([[1, 'a']])) };
    const tgt = fake(async () => result([[1, 'a']]));
    const o = await runCheck(windowed, src, tgt, { ...opts, window: w, timezone: 'UTC', sourceEngine: 'MYSQL', targetEngine: 'POSTGRES' });
    expect(o.status).toBe('PASS');
    expect(seen[0]).toEqual({ sql: 'SELECT id, v FROM s WHERE at >= ? AND at < ?', params: ['2026-03-28 00:00:00', '2026-03-29 00:00:00'] });
    expect(tgt.calls).toEqual(['SELECT id, v FROM t']); // no placeholders: unchanged
  });

  it('is ERROR with a clear message when the project has no schedule', async () => {
    const src = fake(async () => result([]));
    const o = await runCheck(windowed, src, src, { ...opts, window: null, sourceEngine: 'POSTGRES', targetEngine: 'POSTGRES' });
    expect(o).toMatchObject({ status: 'ERROR', errorSide: 'SOURCE', errorMessage: NO_WINDOW_MESSAGE });
    expect(src.calls).toEqual([]);
  });
});
