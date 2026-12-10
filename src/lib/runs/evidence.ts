/**
 * The evidence trail of a run (test report 1650, F9): what each check compared and how, and
 * fingerprints of the SQL that ran, so a printed report can be tied to an exact checks version.
 */
import { createHash } from 'node:crypto';
import type { SnapshotCheck } from './snapshot';

export const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export interface CheckEvidence {
  name: string;
  description: string | null;
  keyColumns: string[];
  ignoreColumns: string[];
  tolerance: string;
  trim: boolean;
  caseInsensitive: boolean;
  sourceSql: string;
  targetSql: string;
  sourceSqlSha256: string;
  targetSqlSha256: string;
}

/** A snapshot check as evidence; runs from before D-100 get their SQL hashes computed from the snapshot. */
export function checkEvidence(c: SnapshotCheck): CheckEvidence {
  return {
    name: c.name,
    description: c.description,
    keyColumns: c.keyColumns,
    ignoreColumns: c.ignoreColumns,
    tolerance: c.tolerance,
    trim: c.trim,
    caseInsensitive: c.caseInsensitive,
    sourceSql: c.sourceSql,
    targetSql: c.targetSql,
    sourceSqlSha256: c.sourceSqlSha256 ?? sha256(c.sourceSql),
    targetSqlSha256: c.targetSqlSha256 ?? sha256(c.targetSql),
  };
}
