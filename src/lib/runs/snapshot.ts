/** What a run executed (SPEC §10 Run.snapshot): no secrets, so old reports survive later edits. */
import { sha256 } from './evidence';

export interface SnapshotConnection {
  label: string;
  engine: string;
  connectionType: string;
  host: string | null;
  port: number | null;
  database: string;
  /** The database user the run connected as (never a password). Absent in runs before D-100. */
  username?: string | null;
  sfAccount: string | null;
  sfWarehouse: string | null;
  sfRole: string | null;
  sshHost: string | null;
  /** The checks file in use when the run started: name, upload time, SHA-256 (D-100). */
  checksFile?: { name: string | null; sha256: string; uploadedAt: string | null } | null;
}

export interface SnapshotCheck {
  name: string;
  description: string | null;
  sourceSql: string;
  targetSql: string;
  keyColumns: string[];
  ignoreColumns: string[];
  tolerance: string;
  caseInsensitive: boolean;
  trim: boolean;
  /** SHA-256 of each side's SQL as run (D-100); computed from the SQL for older runs. */
  sourceSqlSha256?: string;
  targetSqlSha256?: string;
}

export interface RunSnapshot {
  project: { name: string; timezone: string };
  source: SnapshotConnection | null;
  target: SnapshotConnection | null;
  checks: SnapshotCheck[];
  limits: { maxRowsPerCheck: number; maxDefectsStoredPerCheck: number };
  /**
   * The run window for `{{window_start}}`/`{{window_end}}` (SPEC_MONITORS_AND_RULES §2.4, A6): the
   * previous interval of the project's schedule at run start, ISO instants. null = no schedule;
   * absent in runs from before windows.
   */
  window?: { start: string; end: string } | null;
}

interface ProjectForSnapshot {
  name: string;
  timezone: string;
  connections: {
    role: string;
    label: string;
    engine: string;
    connectionType: string;
    host: string | null;
    port: number | null;
    database: string;
    username?: string | null;
    sfAccount: string | null;
    sfWarehouse: string | null;
    sfRole: string | null;
    sshHost: string | null;
    sqlFileName?: string | null;
    sqlFileContent?: string | null;
    sqlUploadedAt?: Date | null;
  }[];
  checks: {
    name: string;
    description: string | null;
    sourceSql: string;
    targetSql: string;
    keyColumns: string[];
    ignoreColumns: string[];
    tolerance: { toString(): string };
    caseInsensitive: boolean;
    trim: boolean;
    disabled: boolean;
    sortOrder: number;
  }[];
}

export function buildSnapshot(p: ProjectForSnapshot, limits: RunSnapshot['limits']): RunSnapshot {
  const conn = (role: string): SnapshotConnection | null => {
    const c = p.connections.find((x) => x.role === role);
    if (!c) return null;
    return {
      label: c.label,
      engine: c.engine,
      connectionType: c.connectionType,
      host: c.host,
      port: c.port,
      database: c.database,
      username: c.username ?? null,
      sfAccount: c.sfAccount,
      sfWarehouse: c.sfWarehouse,
      sfRole: c.sfRole,
      sshHost: c.connectionType === 'SSH_TUNNEL' ? c.sshHost : null,
      checksFile: c.sqlFileContent
        ? { name: c.sqlFileName ?? null, sha256: sha256(c.sqlFileContent), uploadedAt: c.sqlUploadedAt?.toISOString() ?? null }
        : null,
    };
  };
  return {
    project: { name: p.name, timezone: p.timezone },
    source: conn('SOURCE'),
    target: conn('TARGET'),
    checks: [...p.checks]
      .filter((c) => !c.disabled)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((c) => ({
        name: c.name,
        description: c.description,
        sourceSql: c.sourceSql,
        targetSql: c.targetSql,
        keyColumns: c.keyColumns,
        ignoreColumns: c.ignoreColumns,
        tolerance: c.tolerance.toString(),
        caseInsensitive: c.caseInsensitive,
        trim: c.trim,
        sourceSqlSha256: sha256(c.sourceSql),
        targetSqlSha256: sha256(c.targetSql),
      })),
    limits,
  };
}
