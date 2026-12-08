import { ENGINE_LABELS } from '@/lib/format';

const COLORS: Record<string, string> = {
  POSTGRES: 'bg-surface-sunken text-foreground',
  MYSQL: 'bg-surface-sunken text-foreground',
  MSSQL: 'bg-surface-sunken text-foreground',
  SNOWFLAKE: 'bg-surface-sunken text-foreground',
  ORACLE: 'bg-surface-sunken text-foreground',
};
const SHORT: Record<string, string> = { POSTGRES: 'PG', MYSQL: 'MY', MSSQL: 'MS', SNOWFLAKE: 'SF', ORACLE: 'OR' };

/** Engine "icon": a short tag with the full name as accessible text. */
export function EngineTag({ engine }: { engine: string }) {
  return (
    <span
      title={ENGINE_LABELS[engine] ?? engine}
      className={`inline-flex h-5 min-w-7 items-center justify-center rounded px-1 font-mono text-[10px] font-bold ${COLORS[engine] ?? 'bg-muted'}`}
    >
      <span aria-hidden>{SHORT[engine] ?? engine.slice(0, 2)}</span>
      <span className="sr-only">{ENGINE_LABELS[engine] ?? engine}</span>
    </span>
  );
}
