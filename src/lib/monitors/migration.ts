/**
 * Mapping of a pre-monitor project onto the monitors model (SPEC_MONITORS_AND_RULES §11.1, A7; D-112,
 * D-113, D-115, D-116). Pure: the script `scripts/migrate-to-monitors.mts` loads the project, calls
 * `planProjectMigration`, prints the plan (dry run) or applies it in one transaction per project.
 */
import { Document, isSeq, parseDocument } from 'yaml';
import { parseRuleSet } from '@/lib/rules';
import { usesWindow } from '@/lib/windows';

export const DEFAULT_QUERY_SET = 'Default';
export const DEFAULT_MONITOR = 'Default';
export const MIGRATED_RULE_SET = 'Migrated acceptance rules';

export interface ProjectForMigration {
  id: string;
  name: string;
  scheduleType: string;
  scheduleConfig: unknown;
  cronExpressions: string[];
  timezone: string;
  /** Rules demo rule set (D-106). */
  ruleSetYaml: string | null;
  connections: {
    id: string;
    role: 'SOURCE' | 'TARGET';
    label: string;
    name: string | null;
    sqlFileName: string | null;
    sqlFileContent: string | null;
  }[];
  checks: { id: string; name: string; disabled: boolean; sourceSql: string; targetSql: string }[];
  acceptanceRules: {
    id: string;
    checkName: string;
    defectType: string;
    key: unknown;
    column: string | null;
    reason: string;
    expiresAt: Date | null;
    enabled: boolean;
  }[];
}

export interface MigrationPlan {
  ok: true;
  connections: { id: string; name: string }[];
  querySet: {
    name: string;
    sourceFileName: string;
    sourceFile: string;
    targetFileName: string | null;
    targetFile: string | null;
    checkIds: string[];
  };
  /** Null = the Default monitor has no rule set (every difference Review, A2). */
  ruleSet: { name: string; yaml: string } | null;
  monitor: {
    name: string;
    sourceConnectionId: string;
    targetConnectionId: string;
    checkSelection: 'ALL' | string[];
    scheduleType: string;
    scheduleConfig: unknown;
    cronExpressions: string[];
    timezone: string;
    windowMode: 'NONE' | 'PREVIOUS_INTERVAL';
  };
  droppedAcceptanceRules: { id: string; reason: 'expired' }[];
}

export type MigrationResult = MigrationPlan | { ok: false; problems: string[] };

function connectionNames(conns: ProjectForMigration['connections']): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  const used = new Set<string>();
  for (const c of conns) {
    let name = c.name?.trim() || c.label.trim() || (c.role === 'SOURCE' ? 'Source database' : 'Target database');
    if (used.has(name)) name = `${name} (${c.role === 'SOURCE' ? 'source' : 'target'})`;
    used.add(name);
    out.push({ id: c.id, name });
  }
  return out;
}

/** A key from a Phase 2 rule as YAML-safe text values (defect keys are strings; D-116). */
function keyForYaml(key: unknown): Record<string, string | null> | null {
  if (key === null || key === undefined || typeof key !== 'object' || Array.isArray(key)) return null;
  const out: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(key as Record<string, unknown>)) out[k] = v === null || v === undefined ? null : String(v);
  return out;
}

function uniqueName(base: string, used: Set<string>): string {
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base} (${n})`;
  used.add(name);
  return name;
}

/** One Expected rule per acceptance rule, in creation order (as Phase 2 applied them: oldest first). */
function acceptanceRuleNodes(rules: ProjectForMigration['acceptanceRules'], usedNames: Set<string>) {
  return rules.map((r) => {
    const key = keyForYaml(r.key);
    const label = [r.checkName, r.defectType, r.column, key ? Object.entries(key).map(([k, v]) => `${k}=${v ?? 'null'}`).join(', ') : null]
      .filter(Boolean)
      .join(' / ');
    const when: Record<string, unknown> = { checks: [r.checkName], defect_types: [r.defectType] };
    if (r.column !== null) when.columns = [r.column];
    if (key) when.keys = [key];
    return {
      name: uniqueName(`Accepted: ${label}`, usedNames),
      when,
      tier: 'expected',
      ...(r.enabled ? {} : { enabled: false }),
      note: r.reason,
    };
  });
}

function buildRuleSet(p: ProjectForMigration, active: ProjectForMigration['acceptanceRules']): { name: string; yaml: string } | { problem: string } | null {
  const demo = p.ruleSetYaml?.trim() ? p.ruleSetYaml : null;
  if (!demo && active.length === 0) return null;

  let name: string;
  let yaml: string;
  if (demo) {
    const parsed = parseRuleSet(demo);
    if (!parsed.ok) return { problem: `The project's rule set does not parse: ${parsed.errors.map((e) => e.message).join('; ')}` };
    name = parsed.ruleSet.name || MIGRATED_RULE_SET;
    if (active.length === 0) return { name, yaml: demo };
    const doc = parseDocument(demo);
    const rules = doc.get('rules');
    if (!isSeq(rules)) return { problem: "The project's rule set has no rules list" };
    const nodes = acceptanceRuleNodes(active, new Set(parsed.ruleSet.rules.map((r) => r.name)));
    rules.items.unshift(...nodes.map((n) => doc.createNode(n)));
    yaml = doc.toString();
  } else {
    name = MIGRATED_RULE_SET;
    yaml = new Document({
      version: 1,
      name,
      description: 'Phase 2 acceptance rules, migrated to rules (SPEC_MONITORS_AND_RULES §11.1)',
      unmatched_tier: 'review',
      rules: acceptanceRuleNodes(active, new Set()),
    }).toString();
  }
  const check = parseRuleSet(yaml);
  if (!check.ok) return { problem: `The migrated rule set does not parse: ${check.errors.map((e) => e.message).join('; ')}` };
  return { name, yaml };
}

export function planProjectMigration(p: ProjectForMigration, now: Date): MigrationResult {
  const problems: string[] = [];
  const source = p.connections.find((c) => c.role === 'SOURCE');
  const target = p.connections.find((c) => c.role === 'TARGET');
  if (!source) problems.push('The project has no source connection');
  if (!target) problems.push('The project has no target connection');
  if (source && !source.sqlFileContent) problems.push('The project has no source queries file');

  const expired = p.acceptanceRules.filter((r) => r.expiresAt !== null && r.expiresAt.getTime() <= now.getTime());
  const kept = p.acceptanceRules.filter((r) => !expired.includes(r));
  const ruleSet = buildRuleSet(p, kept);
  if (ruleSet && 'problem' in ruleSet) problems.push(ruleSet.problem);

  if (problems.length || !source || !target) return { ok: false, problems };

  const enabled = p.checks.filter((c) => !c.disabled);
  const scheduled = p.scheduleType !== 'MANUAL' && p.cronExpressions.length > 0;
  const windowed = enabled.some((c) => usesWindow(c.sourceSql) || usesWindow(c.targetSql));

  return {
    ok: true,
    connections: connectionNames(p.connections),
    querySet: {
      name: DEFAULT_QUERY_SET,
      sourceFileName: source.sqlFileName ?? 'source.sql',
      sourceFile: source.sqlFileContent!,
      targetFileName: target.sqlFileContent ? (target.sqlFileName ?? 'target.sql') : null,
      targetFile: target.sqlFileContent ?? null,
      checkIds: p.checks.map((c) => c.id),
    },
    ruleSet: ruleSet as { name: string; yaml: string } | null,
    monitor: {
      name: DEFAULT_MONITOR,
      sourceConnectionId: source.id,
      targetConnectionId: target.id,
      checkSelection: enabled.length === p.checks.length ? 'ALL' : enabled.map((c) => c.name),
      scheduleType: p.scheduleType,
      scheduleConfig: p.scheduleConfig,
      cronExpressions: p.cronExpressions,
      timezone: p.timezone,
      windowMode: scheduled && windowed ? 'PREVIOUS_INTERVAL' : 'NONE',
    },
    droppedAcceptanceRules: expired.map((r) => ({ id: r.id, reason: 'expired' as const })),
  };
}
