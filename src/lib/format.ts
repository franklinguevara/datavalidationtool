/** Display helpers shared by server and client components (no I/O). */

export const ENGINE_LABELS: Record<string, string> = {
  POSTGRES: 'PostgreSQL',
  MYSQL: 'MySQL',
  MSSQL: 'SQL Server',
  SNOWFLAKE: 'Snowflake',
  ORACLE: 'Oracle',
};

/** "Dec 7, 2026, 06:00 CST" — always in the project's timezone with the zone abbreviation (SPEC §11). */
export function formatDateTime(iso: string | Date | null | undefined, timeZone: string): string {
  if (!iso) return '—';
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    }).format(d);
  } catch {
    return d.toISOString();
  }
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s % 60);
  if (m < 60) return `${m} min ${rest} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export const formatCount = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n.toLocaleString('en-US'));

/** Where a connection points, for cards and the run report. */
export function connectionTarget(c: {
  engine: string;
  host: string | null;
  port: number | null;
  database: string;
  sfAccount?: string | null;
}): string {
  if (c.engine === 'SNOWFLAKE') return `${c.sfAccount ?? '?'} / ${c.database}`;
  return `${c.host ?? '?'}${c.port ? `:${c.port}` : ''} / ${c.database}`;
}

/** Role names shown to people (P2 §1.1). */
export const ROLE_LABELS = {
  OWNER: 'BU Owner',
  ADMIN: 'BU Admin',
  MAINTAINER: 'Project Maintainer',
  READER: 'Report Reader',
} as const;
