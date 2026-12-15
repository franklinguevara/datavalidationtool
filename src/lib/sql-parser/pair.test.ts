import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pairChecks, parseChecksFile } from './index';

const root = path.resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');

describe('pairChecks', () => {
  it('pairs by name, keeps source order and takes options from the source', () => {
    const src = parseChecksFile(`-- @check: a
-- @description: from source
-- @key: id
-- @tolerance: 0.01
SELECT id, v FROM s;
-- @check: b
-- @trim
SELECT 1 AS x;`);
    const tgt = parseChecksFile(`-- @check: b
SELECT 2 AS x;
-- @check: a
SELECT ID, V FROM t;`);
    const r = pairChecks(src, tgt);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.reusedSourceForTarget).toBe(false);
    expect(r.checks.map((c) => c.name)).toEqual(['a', 'b']);
    expect(r.checks[0]).toMatchObject({
      description: 'from source',
      sourceSql: 'SELECT id, v FROM s',
      targetSql: 'SELECT ID, V FROM t',
      keyColumns: ['id'],
      tolerance: '0.01',
      sortOrder: 0,
    });
    expect(r.checks[1]).toMatchObject({ trim: true, sortOrder: 1, targetSql: 'SELECT 2 AS x' });
  });

  it('keeps @window_tz per side; a reused source file sets both sides', () => {
    const src = parseChecksFile('-- @check: a\n-- @window_tz: America/Chicago\nSELECT 1 FROM s WHERE d >= {{window_start}};');
    const tgt = parseChecksFile('-- @check: a\n-- @window_tz: UTC\nSELECT 1 FROM t WHERE d >= {{window_start}};');
    const r = pairChecks(src, tgt);
    expect(r.warnings).toEqual([]);
    expect(r.checks[0]).toMatchObject({ sourceWindowTz: 'America/Chicago', targetWindowTz: 'UTC' });
    expect(pairChecks(src, parseChecksFile('-- @check: a\nSELECT 1 FROM t WHERE d >= {{window_start}};')).checks[0]).toMatchObject({ sourceWindowTz: 'America/Chicago', targetWindowTz: null });
    expect(pairChecks(src, null).checks[0]).toMatchObject({ sourceWindowTz: 'America/Chicago', targetWindowTz: 'America/Chicago' });
  });

  it('reuses the source file when the target file is empty or absent', () => {
    const src = parseChecksFile('-- @check: a\nSELECT 1;');
    for (const tgt of [null, '', '   \n']) {
      const r = pairChecks(src, tgt === null ? null : parseChecksFile(tgt));
      expect(r.errors).toEqual([]);
      expect(r.reusedSourceForTarget).toBe(true);
      expect(r.checks[0].targetSql).toBe('SELECT 1');
    }
  });

  it('errors for checks present on one side only', () => {
    const r = pairChecks(
      parseChecksFile('-- @check: a\nSELECT 1;\n-- @check: b\nSELECT 1;'),
      parseChecksFile('-- @check: a\nSELECT 1;\n-- @check: c\nSELECT 1;'),
    );
    expect(r.errors).toHaveLength(2);
    expect(r.errors[0]).toMatchObject({ check: 'b', side: 'SOURCE', line: 3 });
    expect(r.errors[0].message).toMatch(/missing in the target/i);
    expect(r.errors[1]).toMatchObject({ check: 'c', side: 'TARGET', line: 3 });
    expect(r.errors[1].message).toMatch(/missing in the source/i);
    expect(r.checks.map((c) => c.name)).toEqual(['a']);
  });

  it('warns on directive conflicts and the source wins', () => {
    const r = pairChecks(
      parseChecksFile('-- @check: a\n-- @key: id\n-- @tolerance: 0.01\nSELECT id FROM t;'),
      parseChecksFile('-- @check: a\n-- @key: ID\n-- @tolerance: 1\n-- @trim\nSELECT id FROM t;'),
    );
    expect(r.errors).toEqual([]);
    // @key differs only by case → not a conflict; tolerance and trim differ.
    expect(r.warnings.map((w) => w.message)).toEqual([
      expect.stringMatching(/@tolerance.*source value wins/),
      expect.stringMatching(/@trim.*source value wins/),
    ]);
    expect(r.checks[0]).toMatchObject({ tolerance: '0.01', trim: false, keyColumns: ['id'] });
  });

  it('does not warn when the target repeats the same directive values', () => {
    const r = pairChecks(
      parseChecksFile('-- @check: a\n-- @ignore: x, y\n-- @tolerance: 0.10\nSELECT 1;'),
      parseChecksFile('-- @check: a\n-- @ignore: Y, X\n-- @tolerance: 0.1\nSELECT 1;'),
    );
    expect(r.warnings).toEqual([]);
  });

  it('uses the target description when the source has none', () => {
    const r = pairChecks(
      parseChecksFile('-- @check: a\nSELECT 1;'),
      parseChecksFile('-- @check: a\n-- @description: from target\nSELECT 1;'),
    );
    expect(r.checks[0].description).toBe('from target');
  });

  it('pairs every fixture target file with the fixture source file', () => {
    const src = parseChecksFile(read('fixtures/checks/source_checks.sql'));
    for (const f of [
      'target_checks.sql',
      'target_checks.mysql.sql',
      'target_checks.mssql.sql',
      'target_checks.snowflake.sql',
    ]) {
      const r = pairChecks(src, parseChecksFile(read(`fixtures/checks/${f}`)));
      expect(r.errors, f).toEqual([]);
      expect(r.checks, f).toHaveLength(8);
      expect(r.checks.find((c) => c.name === 'legacy_disabled_check')?.disabled).toBe(true);
    }
  });
});
