/**
 * Monitor time window for the run report facts (SPEC_MONITORS_AND_RULES §12.5): "Dec 14, 09:00–10:00 CST"
 * in the project's timezone, the date once when both ends fall on the same day. Pure.
 */
export interface RunWindow {
  start: string;
  end: string;
}

function parts(d: Date, timeZone: string) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'short',
  }).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) => p.find((x) => x.type === type)?.value ?? '';
  return {
    date: `${get('month')} ${get('day')}`,
    year: get('year'),
    time: `${get('hour')}:${get('minute')}`,
    zone: get('timeZoneName'),
  };
}

export function formatWindow(w: RunWindow, timeZone: string): string {
  const a = new Date(w.start);
  const b = new Date(w.end);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return `${w.start}–${w.end}`;
  let s, e;
  try {
    s = parts(a, timeZone);
    e = parts(b, timeZone);
  } catch {
    return `${a.toISOString()}–${b.toISOString()}`;
  }
  const zone = s.zone === e.zone ? ` ${e.zone}` : '';
  const end = (x: typeof e) => `${x.time}${zone ? '' : ` ${x.zone}`}`;
  if (s.date === e.date && s.year === e.year) return `${s.date}, ${end(s)}–${end(e)}${zone}`;
  const yr = (x: typeof s) => (s.year === e.year ? '' : `, ${x.year}`);
  return `${s.date}${yr(s)}, ${end(s)} – ${e.date}${yr(e)}, ${end(e)}${zone}`;
}

/** Reads the window defensively: getRun().window once exposed, else the run snapshot's. */
export function readWindow(run: unknown): RunWindow | null {
  const r = run as { window?: unknown; snapshot?: { window?: unknown } | null } | null;
  const w = (r?.window ?? r?.snapshot?.window ?? null) as { start?: unknown; end?: unknown } | null;
  return w && typeof w.start === 'string' && typeof w.end === 'string'
    ? { start: w.start, end: w.end }
    : null;
}

/** A time of day in the project's timezone with its zone, e.g. "10:04 CST" (freshness "ready at"). */
export function formatTimeOfDay(d: Date, timeZone: string): string {
  try {
    const p = parts(d, timeZone);
    return `${p.time} ${p.zone}`;
  } catch {
    return d.toISOString();
  }
}
