import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseChecksFile, BLOCKED_KEYWORDS } from './index';

const root = path.resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');

function one(sql: string) {
  return parseChecksFile(`-- @check: c\n${sql}`);
}

describe('parseChecksFile — directives and structure', () => {
  it('parses the SPEC §5.1 example with all directives', () => {
    const r = parseChecksFile(`-- @check: customers_row_count
-- @description: Total customers must match
SELECT COUNT(*) AS total FROM customers;

-- @check: customers_full_compare
-- @key: customer_id
-- @ignore: updated_at, etl_batch_id
-- @tolerance: 0.01
SELECT customer_id, first_name, last_name, email, balance, updated_at, etl_batch_id
FROM customers;

-- @check: orders_by_month
-- @key: order_month
-- @case_insensitive
-- @trim
-- @disabled
SELECT DATE_TRUNC('month', created_at) AS order_month,
       COUNT(*) AS orders,
       SUM(total_amount) AS revenue
FROM orders
GROUP BY 1;
`);
    expect(r.errors).toEqual([]);
    expect(r.checks).toHaveLength(3);
    const [a, b, c] = r.checks;
    expect(a).toMatchObject({
      name: 'customers_row_count',
      description: 'Total customers must match',
      sql: 'SELECT COUNT(*) AS total FROM customers',
      keyColumns: [],
      ignoreColumns: [],
      tolerance: '0',
      caseInsensitive: false,
      trim: false,
      disabled: false,
      lineStart: 1,
    });
    expect(b).toMatchObject({
      name: 'customers_full_compare',
      description: null,
      keyColumns: ['customer_id'],
      ignoreColumns: ['updated_at', 'etl_batch_id'],
      tolerance: '0.01',
      lineStart: 5,
    });
    expect(b.sql).toBe(
      'SELECT customer_id, first_name, last_name, email, balance, updated_at, etl_batch_id\nFROM customers',
    );
    expect(c).toMatchObject({
      caseInsensitive: true,
      trim: true,
      disabled: true,
      keyColumns: ['order_month'],
    });
    expect(c.sql.endsWith('GROUP BY 1')).toBe(true);
    expect(c.setDirectives).toEqual(expect.arrayContaining(['key', 'case_insensitive', 'trim', 'disabled']));
  });

  it('accepts a missing trailing semicolon and trailing comments after the statement', () => {
    const r = one('SELECT 1 AS one\n-- note after\n\n');
    expect(r.errors).toEqual([]);
    expect(r.checks[0].sql).toBe('SELECT 1 AS one');
  });

  it('keeps comments inside the statement', () => {
    const r = one('SELECT a, -- the a column\n b FROM t;');
    expect(r.errors).toEqual([]);
    expect(r.checks[0].sql).toBe('SELECT a, -- the a column\n b FROM t');
  });

  it('allows WITH … SELECT', () => {
    const r = one('with x as (select 1 as a) select a from x;');
    expect(r.errors).toEqual([]);
    expect(r.checks[0].sql).toBe('with x as (select 1 as a) select a from x');
  });

  it('allows leading comments and a file preamble', () => {
    const r = parseChecksFile(
      '-- file header\n/* block\n header */\n\n-- @check: a\n-- just a note\n\nSELECT 1;',
    );
    expect(r.errors).toEqual([]);
    expect(r.checks[0].lineStart).toBe(5);
  });

  it('tolerates CRLF line endings', () => {
    const r = parseChecksFile('-- @check: a\r\n-- @key: id\r\nSELECT id FROM t;\r\n');
    expect(r.errors).toEqual([]);
    expect(r.checks[0].keyColumns).toEqual(['id']);
    expect(r.checks[0].sql).toBe('SELECT id FROM t');
  });

  it('parses the example and fixture files without errors', () => {
    for (const f of [
      'examples/source_checks.sql',
      'examples/target_checks.sql',
      'fixtures/checks/source_checks.sql',
      'fixtures/checks/target_checks.sql',
      'fixtures/checks/target_checks.mysql.sql',
      'fixtures/checks/target_checks.mssql.sql',
      'fixtures/checks/target_checks.snowflake.sql',
    ]) {
      const r = parseChecksFile(read(f));
      expect(r.errors, f).toEqual([]);
      expect(r.checks.length, f).toBeGreaterThan(0);
    }
  });

  it('reports warnings for unknown and duplicate directives', () => {
    const r = one('-- @foo: bar\n-- @key: a\n-- @key: b\nSELECT a FROM t');
    expect(r.errors).toEqual([]);
    expect(r.checks[0].keyColumns).toEqual(['b']);
    expect(r.warnings.map((w) => w.message).join('|')).toMatch(/unknown directive @foo/i);
    expect(r.warnings.map((w) => w.message).join('|')).toMatch(/@key.*more than once/i);
  });

  it('warns when @tolerance is set on a keyless check', () => {
    const r = one('-- @tolerance: 0.5\nSELECT a, b FROM t');
    expect(r.warnings.some((w) => /tolerance/i.test(w.message))).toBe(true);
  });

  it('warns about a directive written after the SQL started', () => {
    const r = one('SELECT a\n-- @key: a\nFROM t');
    expect(r.errors).toEqual([]);
    expect(r.warnings.some((w) => /ignored/i.test(w.message) && w.line === 3)).toBe(true);
  });

  it('rejects invalid tolerance and invalid check names', () => {
    expect(one('-- @tolerance: abc\nSELECT 1').errors[0].message).toMatch(/tolerance/);
    expect(one('-- @tolerance: -1\nSELECT 1').errors[0].message).toMatch(/tolerance/);
    expect(parseChecksFile('-- @check: Bad-Name\nSELECT 1').errors[0].message).toMatch(/name/);
    expect(parseChecksFile(`-- @check: ${'a'.repeat(101)}\nSELECT 1`).errors[0].message).toMatch(/100/);
  });

  it('rejects an empty @key list', () => {
    expect(one('-- @key:\nSELECT 1').errors[0].message).toMatch(/@key/);
  });

  it('@window_tz names the zone this side binds its window in (MR §2.4)', () => {
    const r = one('-- @window_tz: UTC\nSELECT 1 FROM t WHERE d >= {{window_start}}');
    expect(r.errors).toEqual([]);
    expect(r.checks[0]).toMatchObject({ windowTz: 'UTC' });
    expect(one('-- @window_tz: America/Chicago\nSELECT 1 FROM t WHERE d < {{window_end}}').checks[0].windowTz).toBe('America/Chicago');
    expect(one('SELECT 1').checks[0].windowTz).toBeNull();
    expect(one('-- @window_tz: Mars/Olympus\nSELECT 1').errors[0].message).toMatch(/@window_tz must be an IANA time zone/);
    expect(one('-- @window_tz:\nSELECT 1').errors[0].message).toMatch(/@window_tz must be an IANA time zone/);
    expect(one('-- @window_tz: UTC\nSELECT 1').warnings.map((w) => w.message)).toContain('@window_tz has no effect: the check uses neither {{window_start}} nor {{window_end}}');
  });
});

describe('parseChecksFile — errors', () => {
  it('errors when there is no @check header', () => {
    const r = parseChecksFile('SELECT 1;');
    expect(r.checks).toEqual([]);
    expect(r.errors[0].message).toMatch(/no @check/i);
  });

  it('errors on an empty file', () => {
    expect(parseChecksFile('  \n').errors[0].message).toMatch(/no @check/i);
  });

  it('errors on SQL before the first @check', () => {
    const r = parseChecksFile('SELECT 1;\n-- @check: a\nSELECT 2;');
    expect(r.errors[0]).toMatchObject({ line: 1 });
  });

  it('errors on duplicate check names with the line of the duplicate', () => {
    const r = parseChecksFile('-- @check: a\nSELECT 1;\n-- @check: a\nSELECT 2;');
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ line: 3, check: 'a' });
    expect(r.errors[0].message).toMatch(/duplicate/i);
  });

  it('errors on a check with no SQL', () => {
    const r = parseChecksFile('-- @check: a\n-- @key: id\n\n-- @check: b\nSELECT 1');
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ check: 'a', line: 1 });
    expect(r.errors[0].message).toMatch(/no sql/i);
  });

  it('errors on more than one statement', () => {
    expect(one('SELECT 1; SELECT 2;').errors[0].message).toMatch(/more than one statement/i);
    expect(one('SELECT 1;\nSELECT 2').errors[0].message).toMatch(/more than one statement/i);
  });

  it('allows a semicolon inside a string', () => {
    expect(one("SELECT 'a;b' AS x;").errors).toEqual([]);
  });

  it('errors when the statement does not start with SELECT or WITH', () => {
    expect(one('SHOW TABLES').errors[0].message).toMatch(/must start with SELECT or WITH/);
    expect(one('(SELECT 1)').errors[0].message).toMatch(/must start with SELECT or WITH/);
  });

  it('reports the line where the statement starts', () => {
    const r = parseChecksFile('-- @check: a\n-- @key: x\n\nDELETE FROM t');
    expect(r.errors.some((e) => e.line === 4)).toBe(true);
  });
});

describe('parseChecksFile — blocked keywords', () => {
  it.each(BLOCKED_KEYWORDS.map((k) => [k]))('blocks %s as a standalone token', (kw) => {
    const r = one(`SELECT 1 FROM t WHERE x = 1 ${kw.toLowerCase()} y`);
    expect(r.errors.some((e) => e.message.includes(kw))).toBe(true);
  });

  it('blocks SELECT … INTO', () => {
    const r = one('SELECT * INTO backup_t FROM t');
    expect(r.errors[0].message).toMatch(/INTO/);
  });

  it('blocks a data-modifying CTE', () => {
    expect(one('WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d').errors[0].message).toMatch(/DELETE/);
  });

  it('blocks FOR UPDATE', () => {
    expect(one('SELECT * FROM t FOR UPDATE').errors[0].message).toMatch(/UPDATE/);
  });

  it('does not block keywords inside string literals, comments or quoted identifiers', () => {
    const r = one(`SELECT 'DROP TABLE x; delete' AS a, -- update me
  /* INSERT INTO y */ "create" AS b, \`grant\` AS c
FROM t
WHERE note <> 'it''s an INSERT'`);
    expect(r.errors).toEqual([]);
  });

  it('does not block identifiers that merely contain a keyword', () => {
    const r = one('SELECT created_at, updated_by, deleted, insert_ts, call_count, copyright FROM t');
    expect(r.errors).toEqual([]);
  });

  it('blocks keywords hidden from one dialect but visible to another', () => {
    // MySQL/Snowflake treat \' as an escaped quote; Postgres does not → DROP is code in Postgres.
    expect(one(String.raw`SELECT 'a\'; DROP TABLE x; -- '`).errors.length).toBeGreaterThan(0);
    // MySQL executable comment
    expect(one('SELECT 1 /*!50000 , (DELETE) */').errors.length).toBeGreaterThan(0);
    // Postgres nested comment hides a quote that would otherwise swallow the DROP
    expect(one("SELECT 1 /* /* */ ' */ ; DROP TABLE x; -- '").errors.length).toBeGreaterThan(0);
    // MySQL # comment
    expect(one("SELECT 1 # '\n; DROP TABLE x; -- '").errors.length).toBeGreaterThan(0);
  });

  it('reports each blocked keyword once per check', () => {
    const r = one('SELECT * FROM t WHERE a IN (DELETE, DELETE)');
    expect(r.errors.filter((e) => e.message.includes('DELETE'))).toHaveLength(1);
  });
});

describe('parseChecksFile — window placeholders (SPEC_MONITORS_AND_RULES §2.4)', () => {
  it('accepts {{window_start}} / {{window_end}}, with spaces and any case', () => {
    const r = one('SELECT * FROM t\nWHERE ts >= {{window_start}} AND ts < {{ Window_End }};');
    expect(r.errors).toEqual([]);
    expect(r.checks[0]!.sql).toBe('SELECT * FROM t\nWHERE ts >= {{window_start}} AND ts < {{ Window_End }}');
  });

  it('rejects any other placeholder, with its line', () => {
    const r = one('SELECT *\nFROM t\nWHERE ts >= {{ window_begin }};');
    expect(r.errors).toEqual([
      { line: 4, check: 'c', message: 'Unknown placeholder {{ window_begin }}: only {{window_start}} and {{window_end}} are supported' },
    ]);
    expect(one('SELECT {{}} FROM t').errors[0]!.message).toMatch(/Unknown placeholder \{\{\}\}/);
    expect(one('SELECT {{x}}, {{y}} FROM t').errors).toHaveLength(2);
  });

  it('leaves placeholders inside string literals and comments alone', () => {
    const r = one("SELECT '{{nope}}' AS a, \"{{x}}\" AS b -- {{also_nope}}\n/* {{z}} */ FROM t WHERE ts >= {{window_start}}");
    expect(r.errors).toEqual([]);
  });

  it('still applies the read-only guard around placeholders', () => {
    expect(one('DELETE FROM t WHERE ts < {{window_end}}').errors.map((e) => e.message)).toContain(
      'Statement must start with SELECT or WITH',
    );
    expect(one('SELECT {{window_start}}; DROP TABLE t').errors.map((e) => e.message)).toContain(
      'Blocked keyword DROP; only read-only SELECT/WITH queries are allowed',
    );
  });

  it('a single brace or an unclosed {{ is ordinary SQL text (no placeholder)', () => {
    expect(one("SELECT {fn NOW()} FROM t").errors).toEqual([]);
    expect(one('SELECT a FROM t WHERE x = {{window_start}\n').errors).toEqual([]);
  });
});
