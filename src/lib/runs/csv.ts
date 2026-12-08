/** Pure helpers for the run exports (no I/O). */

/** Phase 1 columns first; Phase 2 acceptance columns are appended so existing imports keep working (gap analysis C-8). */
export const CSV_COLUMNS = [
  'check_name',
  'type',
  'key',
  'column',
  'source_value',
  'target_value',
  'count',
  'row',
  'status',
  'accepted_by',
  'accepted_at',
  'acceptance_reason',
] as const;

const PLAIN_NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/**
 * One CSV field (RFC 4180). SQL NULL → empty unquoted field; empty string → `""` (D-035).
 * Text a spreadsheet would run as a formula (= + - @ tab CR) is prefixed with `'`; plain numbers such as `-5` are kept.
 */
export function csvField(v: string | number | null): string {
  if (v === null) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s) && !PLAIN_NUMBER.test(s)) s = `'${s}`;
  if (s === '' || /[",\r\n]/.test(s) || /^\s|\s$/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Safe download name: `dvt-<project>-<yyyy-mm-dd_hhmm>-<suffix>` (ASCII only). */
export function exportFileName(run: { project: { name: string }; startedAt: string }, suffix: string): string {
  const slug =
    run.project.name
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_]+/g, '-')
      .toLowerCase()
      .slice(0, 60) || 'project';
  const stamp = run.startedAt.slice(0, 16).replace('T', '_').replace(':', '');
  return `dvt-${slug}-${stamp}-${suffix}`;
}

