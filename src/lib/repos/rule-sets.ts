import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { ServiceError } from '@/lib/projects/errors';
import {
  DRY_RUN_EXAMPLES,
  parseRuleSet,
  reclassifiedRawCounts,
  reclassify,
  ruleSetContextWarnings,
  tierMatchStats,
  type ReclassifyResult,
  type RuleIssue,
  type RuleSet,
  type RuleTier,
  type StoredDifference,
  type StoredMatchStats,
} from '@/lib/rules';
import { checkStatusFromTiers, runStatusFromChecks, type TierCheckStatus } from '@/lib/runs/status';
import { readTierCounts } from '@/lib/runs/tier-counts';
import type { RuleSetCreateInput, RuleSetUpdateInput } from '@/lib/validation/rule-set';
import { audit, type AuditCtx } from './audit';
import { recomputeEffective } from './reports';
import type { ProjectScope, RuleSetScope, RunScope } from './scope';

/**
 * Rule sets as project assets (SPEC_MONITORS_AND_RULES §4.2, §6.6–6.7). The YAML is Maintainer and above
 * (`ruleSet:read`); audit details carry versions, names and counts, never the YAML. Saving never changes
 * past runs: each run keeps the version it used until someone re-classifies it (§6.7).
 */

type Tx = Prisma.TransactionClient;
const actorId = (by: AuditCtx) => ('label' in by.actor ? (by.actor.userId ?? null) : (by.actor.user?.id ?? null));

export function parseOrThrow(yaml: string): { ruleSet: RuleSet; warnings: RuleIssue[] } {
  const parsed = parseRuleSet(yaml);
  if (!parsed.ok) {
    throw new ServiceError(422, 'VALIDATION', `The rule set has ${parsed.errors.length} error${parsed.errors.length === 1 ? '' : 's'}`, {
      errors: parsed.errors,
      warnings: parsed.warnings,
    });
  }
  return { ruleSet: parsed.ruleSet, warnings: parsed.warnings };
}

/** §6.6 context: checks of the query sets of the monitors using the rule set, and their latest result columns. */
async function contextFor(ruleSetId: string | null) {
  if (!ruleSetId) return { checks: [] as string[], columns: null as string[] | null };
  const monitors = await prisma.monitor.findMany({
    where: { ruleSetId },
    select: { id: true, querySet: { select: { checks: { select: { name: true } } } } },
  });
  const checks = [...new Set(monitors.flatMap((m) => m.querySet.checks.map((c) => c.name)))];
  const latest = await Promise.all(
    monitors.map((m) =>
      prisma.run.findFirst({
        where: { monitorId: m.id, deletedAt: null, status: { notIn: ['RUNNING', 'SKIPPED', 'NOT_READY'] } },
        orderBy: { startedAt: 'desc' },
        select: { results: { select: { sourceColumns: true, targetColumns: true } } },
      }),
    ),
  );
  const columns = latest.flatMap((r) => r?.results.flatMap((x) => [...x.sourceColumns, ...x.targetColumns]) ?? []);
  return { checks, columns: columns.length ? [...new Set(columns)] : null };
}

async function warningsFor(ruleSet: RuleSet, engineWarnings: RuleIssue[], ruleSetId: string | null): Promise<RuleIssue[]> {
  return [...engineWarnings, ...ruleSetContextWarnings(ruleSet, await contextFor(ruleSetId))];
}

export async function validateRuleSetYaml(yaml: string, ruleSetId: string | null) {
  const parsed = parseRuleSet(yaml);
  if (!parsed.ok) return { ok: false as const, errors: parsed.errors, warnings: parsed.warnings };
  return { ok: true as const, errors: [], warnings: await warningsFor(parsed.ruleSet, parsed.warnings, ruleSetId), rules: parsed.ruleSet.rules.length };
}

// ── Queries ─────────────────────────────────────────────────────────────────

export async function listRuleSets(projectId: string) {
  const rows = await prisma.ruleSet.findMany({
    where: { projectId },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, description: true, version: true, parsed: true, updatedAt: true, monitors: { select: { id: true, name: true }, orderBy: { name: 'asc' } } },
  });
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    version: r.version,
    rules: ((r.parsed as { rules?: unknown[] } | null)?.rules ?? []).length,
    usedBy: r.monitors,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function getRuleSet(ruleSetId: string) {
  const r = await prisma.ruleSet.findUniqueOrThrow({
    where: { id: ruleSetId },
    select: { id: true, projectId: true, name: true, description: true, yaml: true, version: true, updatedAt: true, monitors: { select: { id: true, name: true }, orderBy: { name: 'asc' } } },
  });
  const parsed = parseRuleSet(r.yaml);
  return {
    id: r.id,
    projectId: r.projectId,
    name: r.name,
    description: r.description,
    yaml: r.yaml,
    version: r.version,
    usedBy: r.monitors,
    updatedAt: r.updatedAt.toISOString(),
    warnings: parsed.ok ? await warningsFor(parsed.ruleSet, parsed.warnings, r.id) : parsed.warnings,
  };
}

export async function listRuleSetVersions(ruleSetId: string) {
  const versions = await prisma.ruleSetVersion.findMany({ where: { ruleSetId }, orderBy: { version: 'desc' } });
  const ids = [...new Set(versions.map((v) => v.authorUserId).filter((x): x is string => Boolean(x)))];
  const names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return versions.map((v) => ({
    version: v.version,
    yaml: v.yaml,
    changeNote: v.changeNote,
    author: v.authorUserId ? { id: v.authorUserId, name: names.get(v.authorUserId) ?? 'Deleted user' } : null,
    createdAt: v.createdAt.toISOString(),
  }));
}

// ── Commands ────────────────────────────────────────────────────────────────

const nameTaken = (e: unknown) => (e as { code?: string })?.code === 'P2002';

export async function createRuleSet(scope: ProjectScope, input: RuleSetCreateInput, by: AuditCtx) {
  const { ruleSet, warnings } = parseOrThrow(input.yaml);
  try {
    const row = await prisma.$transaction(async (tx) => {
      const created = await tx.ruleSet.create({
        data: {
          projectId: scope.projectId,
          name: input.name,
          description: input.description ?? null,
          yaml: input.yaml,
          parsed: ruleSet as unknown as Prisma.InputJsonValue,
          version: 1,
          versions: { create: { version: 1, yaml: input.yaml, changeNote: input.changeNote ?? null, authorUserId: actorId(by) } },
        },
        select: { id: true },
      });
      await audit(tx, {
        ...by,
        action: 'ruleSet.created',
        buId: scope.buId,
        target: { type: 'ruleSet', id: created.id, label: `${scope.projectName} / ${input.name}` },
        details: { version: 1, changeNote: input.changeNote ?? null, rules: ruleSet.rules.length },
      });
      return created;
    });
    return { id: row.id, version: 1, warnings };
  } catch (e) {
    if (nameTaken(e)) throw new ServiceError(409, 'RULE_SET_NAME_TAKEN', 'A rule set with this name already exists in the project');
    throw e;
  }
}

/**
 * Renames, re-describes and/or saves a new YAML (a new version). A project-synced Default monitor using
 * this rule set is detached from the project form (D-119), or the next sync would overwrite the edit.
 */
export async function updateRuleSet(scope: RuleSetScope, input: RuleSetUpdateInput, by: AuditCtx) {
  const parsed = input.yaml !== undefined ? parseOrThrow(input.yaml) : null;
  try {
    return await prisma.$transaction((tx) => updateRuleSetTx(tx, scope, input, parsed, by));
  } catch (e) {
    if (nameTaken(e)) throw new ServiceError(409, 'RULE_SET_NAME_TAKEN', 'A rule set with this name already exists in the project');
    throw e;
  }
}

/**
 * The update inside the caller's transaction (accepting a rule suggestion writes its version and the
 * suggestion's status together, §9.4). `parsed` is the validated YAML when it changes.
 */
export async function updateRuleSetTx(
  tx: Tx,
  scope: RuleSetScope,
  input: RuleSetUpdateInput,
  parsed: { ruleSet: RuleSet; warnings: RuleIssue[] } | null,
  by: AuditCtx,
) {
  const before = await tx.ruleSet.findUniqueOrThrow({ where: { id: scope.ruleSetId }, select: { name: true, description: true, yaml: true, version: true } });
  const yamlChanged = parsed !== null && input.yaml !== before.yaml;
  const changed = [
    ...(input.name !== undefined && input.name !== before.name ? ['name'] : []),
    ...(input.description !== undefined && (input.description ?? null) !== before.description ? ['description'] : []),
    ...(yamlChanged ? ['yaml'] : []),
  ];
  if (changed.length === 0) return { id: scope.ruleSetId, version: before.version, warnings: parsed ? await warningsFor(parsed.ruleSet, parsed.warnings, scope.ruleSetId) : [], changed };
  const version = yamlChanged ? before.version + 1 : before.version;
  await tx.ruleSet.update({
    where: { id: scope.ruleSetId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description ?? null } : {}),
      ...(yamlChanged ? { yaml: input.yaml!, parsed: parsed!.ruleSet as unknown as Prisma.InputJsonValue, version } : {}),
    },
  });
  let detached: string[] = [];
  if (yamlChanged) {
    await tx.ruleSetVersion.create({ data: { ruleSetId: scope.ruleSetId, version, yaml: input.yaml!, changeNote: input.changeNote ?? null, authorUserId: actorId(by) } });
    const synced = await tx.monitor.findMany({ where: { ruleSetId: scope.ruleSetId, syncFromProject: true }, select: { id: true } });
    if (synced.length) {
      await tx.monitor.updateMany({ where: { id: { in: synced.map((m) => m.id) } }, data: { syncFromProject: false } });
      detached = synced.map((m) => m.id);
    }
  }
  const usedBy = await tx.monitor.count({ where: { ruleSetId: scope.ruleSetId } });
  await audit(tx, {
    ...by,
    action: 'ruleSet.updated',
    buId: scope.buId,
    target: { type: 'ruleSet', id: scope.ruleSetId, label: `${scope.projectName} / ${input.name ?? before.name}` },
    details: {
      changed,
      version: { before: before.version, after: version },
      changeNote: input.changeNote ?? null,
      ...(parsed ? { rules: parsed.ruleSet.rules.length } : {}),
      monitorsAffected: usedBy,
      ...(detached.length ? { monitorsDetachedFromProjectForm: detached } : {}),
    },
  });
  return { id: scope.ruleSetId, version, warnings: parsed ? await warningsFor(parsed.ruleSet, parsed.warnings, scope.ruleSetId) : [], changed };
}

/** §4.2: deleting is blocked while monitors use it. Runs keep their rule set name and version. */
export async function deleteRuleSet(scope: RuleSetScope, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const usedBy = await tx.monitor.findMany({ where: { ruleSetId: scope.ruleSetId }, select: { name: true }, orderBy: { name: 'asc' } });
    if (usedBy.length) {
      throw new ServiceError(409, 'RULE_SET_IN_USE', `Used by ${usedBy.length} monitor${usedBy.length === 1 ? '' : 's'}: ${usedBy.map((m) => m.name).join(', ')}`, {
        monitors: usedBy.map((m) => m.name),
      });
    }
    const r = await tx.ruleSet.delete({ where: { id: scope.ruleSetId }, select: { version: true } });
    await audit(tx, {
      ...by,
      action: 'ruleSet.deleted',
      buId: scope.buId,
      target: { type: 'ruleSet', id: scope.ruleSetId, label: `${scope.projectName} / ${scope.ruleSetName}` },
      details: { version: r.version },
    });
  });
}

// ── Dry run and re-classification (§6.7) ─────────────────────────────────────

/** The run's stored differences with the tier the rules gave them (acceptances and analyst decisions aside). */
async function storedDifferences(db: Tx | typeof prisma, runId: string): Promise<{ stored: StoredDifference[]; capped: string[] }> {
  const results = await db.checkResult.findMany({
    where: { runId, rawStatus: { not: 'ERROR' } },
    select: { checkName: true, defectCount: true, defectsStored: true },
  });
  const defects = await db.defect.findMany({
    where: { checkResult: { runId } },
    select: { id: true, type: true, key: true, column: true, sourceValue: true, targetValue: true, tier: true, rawTier: true, ruleName: true, checkResult: { select: { checkName: true } } },
  });
  return {
    stored: defects.map((d) => ({
      decided: d.rawTier !== null,
      id: d.id,
      checkName: d.checkResult.checkName,
      type: d.type,
      key: (d.key as Record<string, string | null> | null) ?? null,
      column: d.column,
      sourceValue: d.sourceValue,
      targetValue: d.targetValue,
      tier: ((d.rawTier ?? d.tier) && (d.rawTier ?? d.tier) !== 'MATCH' ? (d.rawTier ?? d.tier) : 'REVIEW') as RuleTier,
      ruleName: d.ruleName,
    })),
    capped: results.filter((r) => r.defectsStored < r.defectCount).map((r) => r.checkName),
  };
}

function summary(r: ReclassifyResult, capped: string[]) {
  return {
    before: r.before,
    after: r.after,
    byCheck: r.byCheck,
    changed: r.changed,
    examples: r.changes.slice(0, DRY_RUN_EXAMPLES),
    /** Checks whose differences were capped: only the stored ones were re-classified. */
    partialChecks: capped,
  };
}

async function finishedRunInProject(runId: string, projectId: string) {
  const run = await prisma.run.findUnique({ where: { id: runId }, select: { id: true, projectId: true, status: true, deletedAt: true } });
  if (!run || run.deletedAt || run.projectId !== projectId) throw new ServiceError(404, 'NOT_FOUND', 'Run not found in this project');
  if (run.status === 'RUNNING') throw new ServiceError(409, 'RUN_IN_PROGRESS', 'Wait for the run to finish');
  return run;
}

/** "Test against a run": unsaved YAML against a run of the same project. Nothing changes; audited as `ruleSet.dryRun`. */
export async function dryRunRuleSet(scope: RuleSetScope, yaml: string, runId: string, by: AuditCtx) {
  const { ruleSet } = parseOrThrow(yaml);
  await finishedRunInProject(runId, scope.projectId);
  const { stored, capped } = await storedDifferences(prisma, runId);
  const result = summary(reclassify(ruleSet, stored), capped);
  await audit(prisma, {
    ...by,
    action: 'ruleSet.dryRun',
    buId: scope.buId,
    target: { type: 'ruleSet', id: scope.ruleSetId, label: `${scope.projectName} / ${scope.ruleSetName}` },
    details: { runId, changed: result.changed, before: { ...result.before }, after: { ...result.after } },
  });
  return result;
}

/**
 * "Apply current rules to this run" (§6.7): the run's monitor's current rule set version re-classifies the
 * stored differences. With `dryRun`, only the report. Otherwise the differences, tier counts, match
 * statistics and statuses follow, the run records the new rule set version and classification version,
 * and `run.reclassified` is audited in the same transaction.
 */
export async function reclassifyRun(scope: RunScope, dryRun: boolean, by: AuditCtx) {
  const run = await prisma.run.findUniqueOrThrow({
    where: { id: scope.runId },
    select: {
      status: true,
      statusReason: true,
      ruleSetVersion: true,
      classificationVersion: true,
      monitor: { select: { name: true, ruleSet: { select: { id: true, name: true, yaml: true, version: true } } } },
    },
  });
  if (run.status === 'RUNNING') throw new ServiceError(409, 'RUN_IN_PROGRESS', 'Wait for the run to finish');
  if (!run.monitor) throw new ServiceError(422, 'NO_MONITOR', 'This run has no monitor, so there are no current rules to apply');
  if (run.statusReason) throw new ServiceError(422, 'NOTHING_TO_CLASSIFY', 'This run did not compare anything');
  const rs = run.monitor.ruleSet;
  const monitorName = run.monitor.name;
  const ruleSet = rs ? parseOrThrow(rs.yaml).ruleSet : null;

  return prisma.$transaction(async (tx) => {
    const { stored, capped } = await storedDifferences(tx, scope.runId);
    const result = reclassify(ruleSet, stored);
    if (dryRun) return { ...summary(result, capped), applied: false, ruleSet: rs ? { name: rs.name, version: rs.version } : null };

    // 1. Differences: group the changes by their new tier and rule for few writes.
    const groups = new Map<string, { tier: RuleTier; ruleName: string | null; ids: string[] }>();
    for (const c of result.changes) {
      const k = `${c.to.tier}|${c.to.ruleName ?? ''}`;
      (groups.get(k) ?? groups.set(k, { tier: c.to.tier, ruleName: c.to.ruleName, ids: [] }).get(k)!).ids.push(c.id);
    }
    // A difference an analyst decided keeps its decided tier (D-132): only its rules' tier (`rawTier`) moves.
    const decided = new Set(stored.filter((d) => d.decided).map((d) => d.id));
    for (const g of groups.values()) {
      const ids = g.ids.filter((id) => !decided.has(id));
      const kept = g.ids.filter((id) => decided.has(id));
      if (ids.length) await tx.defect.updateMany({ where: { id: { in: ids } }, data: { tier: g.tier, ruleName: g.ruleName } });
      if (kept.length) await tx.defect.updateMany({ where: { id: { in: kept } }, data: { rawTier: g.tier, ruleName: g.ruleName } });
    }
    await tx.defect.updateMany({ where: { checkResult: { runId: scope.runId } }, data: { ruleSetVersion: rs?.version ?? null } });

    // 2. Each check: raw counts, raw status, match statistics (exact only when nothing was capped).
    const results = await tx.checkResult.findMany({
      where: { runId: scope.runId, rawStatus: { not: 'ERROR' } },
      select: { id: true, checkName: true, tierCounts: true, columnStats: true, rowsCompared: true, rowsIdentical: true, defectCount: true, defectsStored: true },
    });
    const newTier = new Map(result.changes.map((c) => [c.id, c.to.tier]));
    for (const cr of results) {
      const old = readTierCounts(cr.tierCounts);
      const moved = result.byCheck[cr.checkName];
      if (!old || !moved) continue;
      const raw = reclassifiedRawCounts(old.raw, moved);
      const data: Prisma.CheckResultUpdateInput = { rawStatus: checkStatusFromTiers(raw), tierCounts: { ...old, raw } as unknown as Prisma.InputJsonValue };
      const ms = cr.columnStats as StoredMatchStats | null;
      if (ms && cr.defectsStored === cr.defectCount && cr.rowsCompared !== null && cr.rowsIdentical !== null) {
        const rowsDifferent = ms.rowsByTier.expected + ms.rowsByTier.review + ms.rowsByTier.extreme;
        const classified = stored
          .filter((d) => d.checkName === cr.checkName)
          .map((d) => ({ ...d, count: 1, tier: newTier.get(d.id) ?? d.tier }));
        const next = tierMatchStats(
          { rowsCompared: cr.rowsCompared, rowsIdentical: cr.rowsIdentical, rowsDifferent, columns: ms.columns.map((c) => ({ column: c.column, compared: c.compared, identical: c.identical })) },
          classified,
        );
        data.columnStats = { ...next, ...(ms.matchedKeys ? { matchedKeys: ms.matchedKeys } : {}) } as unknown as Prisma.InputJsonValue;
      }
      await tx.checkResult.update({ where: { id: cr.id }, data });
    }

    // 3. Current counts and statuses (acceptances still count as Expected), then the run's raw status.
    await recomputeEffective(tx, scope.runId, results.map((r) => r.id));
    const all = await tx.checkResult.findMany({ where: { runId: scope.runId }, select: { rawStatus: true } });
    const classificationVersion = run.classificationVersion + 1;
    await tx.run.update({
      where: { id: scope.runId },
      data: {
        rawStatus: runStatusFromChecks(all.map((r) => r.rawStatus as TierCheckStatus)),
        ruleSetVersion: rs?.version ?? null,
        ruleSetName: ruleSet ? ruleSet.name || rs!.name : null,
        classificationVersion,
      },
    });
    const after = await tx.run.findUniqueOrThrow({ where: { id: scope.runId }, select: { status: true, rawStatus: true } });
    await audit(tx, {
      ...by,
      action: 'run.reclassified',
      buId: scope.buId,
      target: { type: 'run', id: scope.runId, label: `${scope.projectName} · ${monitorName}` },
      details: {
        ruleSet: rs ? rs.name : null,
        ruleSetVersion: { before: run.ruleSetVersion, after: rs?.version ?? null },
        classificationVersion,
        changed: result.changed,
        before: { ...result.before },
        after: { ...result.after },
        status: { before: run.status, after: after.status },
        partialChecks: capped,
      },
    });
    return { ...summary(result, capped), applied: true, classificationVersion, status: after.status, rawStatus: after.rawStatus, ruleSet: rs ? { name: rs.name, version: rs.version } : null };
  });
}

// ── Match report (§7.3) ───────────────────────────────────────────────────────

/** Per check: rows compared/identical, rows and columns per tier, and whether matched keys were kept. */
export async function matchReport(runId: string) {
  const results = await prisma.checkResult.findMany({
    where: { runId },
    orderBy: { checkName: 'asc' },
    select: {
      id: true,
      checkName: true,
      status: true,
      rowsCompared: true,
      rowsIdentical: true,
      columnStats: true,
      matchedKeys: { select: { truncated: true, keyColumns: true } },
    },
  });
  return results.map((r) => {
    const ms = r.columnStats as StoredMatchStats | null;
    return {
      checkResultId: r.id,
      checkName: r.checkName,
      status: r.status,
      rowsCompared: r.rowsCompared,
      rowsIdentical: r.rowsIdentical,
      rowsByTier: ms?.rowsByTier ?? null,
      columns: ms?.columns ?? [],
      matchedKeys: r.matchedKeys ? { kept: ms?.matchedKeys?.kept ?? 0, truncated: r.matchedKeys.truncated, keyColumns: r.matchedKeys.keyColumns } : null,
    };
  });
}

/** The kept matched keys of one check result of the run, or null (none kept / not in this run). */
export async function matchedKeys(runId: string, checkResultId: string) {
  const r = await prisma.checkMatchedKeys.findFirst({
    where: { checkResultId, checkResult: { runId } },
    select: { keyColumns: true, keys: true, truncated: true, checkResult: { select: { checkName: true } } },
  });
  return r ? { checkName: r.checkResult.checkName, keyColumns: r.keyColumns, keys: r.keys as (string | null)[][], truncated: r.truncated } : null;
}
