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
  /** Monitor runs (MR §2.2): the monitor's settings when the run started. Absent before monitors. */
  monitor?: SnapshotMonitor;
  /** Monitor runs: the query set and rule set versions in use (MR §2.2). */
  querySet?: { id: string; name: string; version: number; sourceFileSha256: string; targetFileSha256: string | null };
  ruleSet?: { id: string; name: string; version: number } | null;
}

export interface SnapshotMonitor {
  id: string;
  name: string;
  trigger: 'MANUAL' | 'SCHEDULED' | 'CHAINED';
  windowMode: string;
  windowConfig: { rollingMinutes?: number; lagMinutes?: number } | null;
  /** How the window was chosen: from the monitor's settings, a custom range (Run now), or the upstream run. */
  windowSource: 'monitor' | 'custom' | 'upstream' | 'none';
  /** The selected checks when this run was asked for a subset (Run now on a check). */
  checksSubset: string[] | null;
  freshness: { sourceSql: string | null; targetSql: string | null; retryEveryMinutes: number; maxWaitMinutes: number } | null;
  upstreamRunId: string | null;
  /** MR §7.3: the keys of identical rows are kept for this run. */
  keepMatchedKeys?: boolean;
}

interface ProjectForSnapshot {
  name: string;
  timezone: string;
  connections: {
    role: string | null;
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

type ConnectionForSnapshot = ProjectForSnapshot['connections'][number];

/** A connection as recorded in a snapshot: never secrets. */
export function snapshotConnection(c: Omit<ConnectionForSnapshot, 'role'>): SnapshotConnection {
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
}

type CheckForSnapshot = ProjectForSnapshot['checks'][number];

export function snapshotCheck(c: Omit<CheckForSnapshot, 'disabled' | 'sortOrder'>): SnapshotCheck {
  return {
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
  };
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
