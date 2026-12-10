/**
 * Cross-engine customers fixture (docs/Test_reports/DVT-test-feedback_1650.md, sections 4–5 and
 * appendices A–B), shared by the comparator unit test and the MySQL → PostgreSQL integration test.
 *
 * The baseline rows are parsed from the verbatim Appendix A file; Appendix B is modelled in
 * `applyDefects`. The integration test checks the model against the real databases.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { CompareOutcome } from '../../src/lib/compare/types';

export const FIXTURE_DIR = path.resolve(__dirname);
export const readFixtureFile = (p: string) => readFileSync(path.join(FIXTURE_DIR, p), 'utf8');

export const COLUMNS = [
  'customer_id',
  'first_name',
  'last_name',
  'email',
  'phone',
  'street_address',
  'city',
  'state',
  'postal_code',
  'country',
] as const;

export type Row = [number, ...(string | null)[]];

/** One `(1, 'Ana', …)` tuple: integers, NULL and single-quoted strings with '' escapes. */
function parseTuple(body: string): (number | string | null)[] {
  const out: (number | string | null)[] = [];
  let i = 0;
  while (i < body.length) {
    while (body[i] === ' ' || body[i] === ',') i++;
    if (i >= body.length) break;
    if (body[i] === "'") {
      let s = '';
      i++;
      for (;;) {
        if (body[i] === "'" && body[i + 1] === "'") {
          s += "'";
          i += 2;
        } else if (body[i] === "'") {
          i++;
          break;
        } else s += body[i++];
      }
      out.push(s);
    } else {
      const m = /^[^,]+/.exec(body.slice(i))![0].trim();
      out.push(m === 'NULL' ? null : Number(m));
      i += m.length;
    }
  }
  return out;
}

/** Appendix A: the 25 customers, identical on both engines. */
export function baselineRows(): Row[] {
  const sql = readFixtureFile('sql/appendix-a-postgres.sql');
  return [...sql.matchAll(/^\s*\((.*)\)[,;]\s*$/gm)].map((m) => parseTuple(m[1]) as Row);
}

/** Appendix B applied to a copy of the baseline (target only). */
export function applyDefects(baseline: Row[]): Row[] {
  const rows = baseline.filter((r) => ![7, 19, 21].includes(r[0])).map((r) => [...r] as Row);
  rows.push([26, 'Yuki', 'Tanaka', 'yuki.tanaka@example.com', '+1-808-555-0126', '1450 Ala Moana Blvd', 'Honolulu', 'HI', '96814', 'US']);
  rows.push([10, 'James', 'Thompson', 'james.thompson2@example.net', '+1-404-555-0110', '77 Peachtree Center Ave', 'Atlanta', 'GA', '30303', 'US']);
  const set = (id: number, col: (typeof COLUMNS)[number], v: string | null) => {
    const r = rows.find((x) => x[0] === id)!;
    r[COLUMNS.indexOf(col)] = v;
  };
  set(3, 'email', 'chloe.dubios@example.org');
  set(5, 'phone', '(713) 555-0105');
  set(12, 'city', 'Portland ');
  set(16, 'last_name', 'Lefevre');
  set(20, 'email', 'Thomas.Mueller@example.net');
  set(22, 'postal_code', null);
  set(24, 'city', 'Las Vegas');
  set(24, 'state', 'NV');
  return rows;
}

export interface DefectView {
  type: string;
  key: Record<string, string | null> | null;
  column: string | null;
  sourceValue: string | null;
  targetValue: string | null;
}

export interface CheckView {
  status: string;
  sourceRowCount: number;
  targetRowCount: number;
  byType: Record<string, number>;
  defects: DefectView[];
}

const defectOrder = (d: DefectView) => JSON.stringify([d.type, d.key, d.column]);

/** Reduces an outcome to the answer-key shape, defects sorted so order is not asserted. */
export function view(r: CompareOutcome): CheckView | { status: 'ERROR'; error: string } {
  if (r.status === 'ERROR') return { status: 'ERROR', error: r.errorMessage };
  return {
    status: r.status,
    sourceRowCount: r.sourceRowCount,
    targetRowCount: r.targetRowCount,
    byType: r.defectSummary as Record<string, number>,
    defects: r.defects
      .map(({ type, key, column, sourceValue, targetValue }) => ({ type, key, column, sourceValue, targetValue }))
      .sort((a, b) => (defectOrder(a) < defectOrder(b) ? -1 : 1)),
  };
}

export interface ExpectedRun {
  target: string;
  defectsTotal: number;
  checks: Record<string, CheckView>;
}

export function expected(): { run1: ExpectedRun; run2: ExpectedRun } {
  const e = JSON.parse(readFixtureFile('expected.json'));
  for (const run of [e.run1, e.run2] as ExpectedRun[]) {
    for (const c of Object.values(run.checks)) c.defects.sort((a, b) => (defectOrder(a) < defectOrder(b) ? -1 : 1));
  }
  return e;
}
