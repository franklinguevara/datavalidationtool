/**
 * Monitor validation on save (MR §2.6). Pure: the repo loads the context, this decides.
 * Errors block the save; warnings are returned with it.
 */
import { freshnessSqlProblems } from './freshness';
import { chainProblems, type ChainEdge } from './chain';
import { usesWindow } from '../windows';
import type { MonitorInput } from '../validation/monitor';

export interface MonitorIssue {
  path: string;
  message: string;
}

export interface MonitorValidationContext {
  /** null for a new monitor. */
  monitorId: string | null;
  connections: { id: string; engine: string }[];
  querySet: { id: string; checks: { name: string; sourceSql: string; targetSql: string; disabled?: boolean }[]; firstUsedEngines: { source?: string; target?: string } | null } | null;
  /** The rule set as loaded: null when none is selected, or its parse result. */
  ruleSet: { id: string; parses: boolean } | null;
  /** Other monitors of the project (upstream candidates) and the project's existing links. */
  monitors: { id: string; name: string }[];
  edges: ChainEdge[];
  maxDepth: number;
}

export function validateMonitor(m: MonitorInput, ctx: MonitorValidationContext): { errors: MonitorIssue[]; warnings: MonitorIssue[] } {
  const errors: MonitorIssue[] = [];
  const warnings: MonitorIssue[] = [];
  const src = ctx.connections.find((c) => c.id === m.sourceConnectionId);
  const tgt = ctx.connections.find((c) => c.id === m.targetConnectionId);
  if (!src) errors.push({ path: 'sourceConnectionId', message: 'Choose a connection of this project' });
  if (!tgt) errors.push({ path: 'targetConnectionId', message: 'Choose a connection of this project' });
  if (m.sourceConnectionId === m.targetConnectionId) errors.push({ path: 'targetConnectionId', message: 'Source and target must be different connections' });

  const qs = ctx.querySet;
  let selected: { name: string; sourceSql: string; targetSql: string }[] = [];
  if (!qs) errors.push({ path: 'querySetId', message: 'Choose a query set of this project' });
  else if (m.checkSelection === 'ALL') {
    selected = qs.checks.filter((c) => !c.disabled); // `-- @disabled` checks are skipped (D-131)
    if (!selected.length) errors.push({ path: 'checkSelection', message: 'The query set has no checks to run' });
  } else {
    const names = new Set(qs.checks.map((c) => c.name));
    const missing = m.checkSelection.filter((n) => !names.has(n));
    if (missing.length) errors.push({ path: 'checkSelection', message: `Not in the query set: ${missing.join(', ')}` });
    selected = qs.checks.filter((c) => m.checkSelection.includes(c.name));
  }

  if (m.ruleSetId && !ctx.ruleSet) errors.push({ path: 'ruleSetId', message: 'Choose a rule set of this project' });
  else if (ctx.ruleSet && !ctx.ruleSet.parses) errors.push({ path: 'ruleSetId', message: 'The rule set has errors; fix it before using it' });

  const known = new Set(ctx.monitors.map((x) => x.id));
  const unknownUp = m.upstream.filter((u) => !known.has(u.monitorId));
  if (unknownUp.length) errors.push({ path: 'upstream', message: 'Upstream monitors must belong to this project' });
  else {
    const ids = m.upstream.map((u) => u.monitorId);
    if (new Set(ids).size !== ids.length) errors.push({ path: 'upstream', message: 'An upstream monitor is listed twice' });
    for (const p of chainProblems(ctx.edges, ctx.monitorId ?? '\u0000new', ids, ctx.maxDepth)) errors.push({ path: 'upstream', message: p });
  }

  if (m.freshness) {
    for (const [side, sql] of [['sourceSql', m.freshness.sourceSql], ['targetSql', m.freshness.targetSql]] as const) {
      if (sql) for (const p of freshnessSqlProblems(sql)) errors.push({ path: `freshness.${side}`, message: p });
    }
  }

  // Window warnings (no effect / placeholders without a window).
  const placeholders = selected.some((c) => usesWindow(c.sourceSql) || usesWindow(c.targetSql));
  const chained = m.upstream.length > 0;
  if (m.window.mode === 'NONE' && placeholders && !chained) {
    warnings.push({ path: 'window', message: 'Some checks use {{window_start}}/{{window_end}} but the monitor has no window: they will fail unless the run gets a custom window' });
  }
  if (m.window.mode !== 'NONE' && selected.length && !placeholders) {
    warnings.push({ path: 'window', message: 'Window has no effect: no selected check uses {{window_start}} or {{window_end}}' });
  }
  if (m.window.mode === 'PREVIOUS_INTERVAL' && m.schedule.type === 'MANUAL') {
    warnings.push({ path: 'window', message: 'A previous-interval window needs a schedule; manual runs need a custom window' });
  }

  // Engine mismatch: the query set remembers the engines it was first used with.
  const first = qs?.firstUsedEngines;
  if (first?.source && src && first.source !== src.engine) {
    warnings.push({ path: 'sourceConnectionId', message: `The query set was written for ${first.source} on the source; this connection is ${src.engine} (SQL dialects differ)` });
  }
  if (first?.target && tgt && first.target !== tgt.engine) {
    warnings.push({ path: 'targetConnectionId', message: `The query set was written for ${first.target} on the target; this connection is ${tgt.engine} (SQL dialects differ)` });
  }
  return { errors, warnings };
}
