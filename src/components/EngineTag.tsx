import { ENGINE_LABELS } from '@/lib/format';

const COLORS: Record<string, string> = {
  POSTGRES: 'bg-sky-100 text-sky-900',
  MYSQL: 'bg-orange-100 text-orange-900',
  MSSQL: 'bg-rose-100 text-rose-900',
  SNOWFLAKE: 'bg-cyan-100 text-cyan-900',
  ORACLE: 'bg-red-100 text-red-900',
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
