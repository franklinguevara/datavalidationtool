/** What a run executed (SPEC §10 Run.snapshot): no secrets, so old reports survive later edits. */
export interface SnapshotConnection {
  label: string;
  engine: string;
  connectionType: string;
  host: string | null;
  port: number | null;
  database: string;
  sfAccount: string | null;
  sfWarehouse: string | null;
  sfRole: string | null;
  sshHost: string | null;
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
}

export interface RunSnapshot {
  project: { name: string; timezone: string };
  source: SnapshotConnection | null;
  target: SnapshotConnection | null;
  checks: SnapshotCheck[];
  limits: { maxRowsPerCheck: number; maxDefectsStoredPerCheck: number };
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
    sfAccount: string | null;
    sfWarehouse: string | null;
    sfRole: string | null;
    sshHost: string | null;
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
      sfAccount: c.sfAccount,
      sfWarehouse: c.sfWarehouse,
      sfRole: c.sfRole,
      sshHost: c.connectionType === 'SSH_TUNNEL' ? c.sshHost : null,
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
      })),
    limits,
  };
}
