import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/db';
import { audit, SYSTEM_AUDIT } from '@/lib/repos/audit';
import { parseRuleSet } from '@/lib/rules';
import { DEFAULT_MONITOR, DEFAULT_QUERY_SET, planProjectMigration, type MigrationPlan, type ProjectForMigration } from '@/lib/monitors/migration';

/**
 * Applies the monitors migration (SPEC_MONITORS_AND_RULES §11.1, D-115) to the database, one transaction
 * per project. Idempotent: running it again brings the Default query set, rule set and monitor in line
 * with the project's pre-monitor fields (files, schedule, check toggles, acceptance rules), links runs
 * created since, and records decisions for new acceptances. Until MR3/MR5 move the callers, the old
 * fields stay the source of truth and this is re-run before the cut-over.
 */

/** Marks the AnalystDecision rows written for Phase 2 acceptances (§11.1 step 4). */
/**
 * The checks the project form owns (D-119): not yet in a query set, or in the Default query set. Checks of
 * query sets added for other monitors share the project (until MR5) but the form never reads or replaces them.
 */
export const PROJECT_FORM_CHECKS = { OR: [{ querySetId: null }, { querySet: { name: DEFAULT_QUERY_SET } }] } satisfies Prisma.CheckWhereInput;

export const PHASE2_ACCEPTANCE_GROUP = 'migration:phase2-acceptance';
/** Author of a decision whose Phase 2 acceptance has no surviving user (rule since deleted). */
export const UNKNOWN_AUTHOR = 'system';

type Action = 'create' | 'update' | 'unchanged';

export interface ProjectMigrationReport {
  projectId: string;
  projectName: string;
  ok: boolean;
  problems: string[];
  connectionsRenamed: { id: string; from: string | null; to: string }[];
  querySet: { action: Action; version: number; checks: number };
  ruleSet: { action: Action | 'none'; name: string | null; version: number | null; rules: number };
  monitor: { action: Action; checkSelection: 'ALL' | string[]; schedule: string; windowMode: string };
  droppedAcceptanceRules: number;
  runsLinked: number;
  windowsBackfilled: number;
  acceptanceDecisions: number;
}

type Tx = Prisma.TransactionClient;

async function loadProject(db: Tx | typeof prisma, projectId: string) {
  return db.project.findUnique({
    where: { id: projectId },
    include: {
      connections: { orderBy: { role: 'asc' } }, // SOURCE before TARGET
      // The project form's checks: not yet in a query set, or in Default. Checks of other query sets are not its own.
      checks: { where: PROJECT_FORM_CHECKS, orderBy: { sortOrder: 'asc' } },
      acceptanceRules: { orderBy: { createdAt: 'asc' } },
      querySets: { where: { name: DEFAULT_QUERY_SET } },
      monitors: { where: { name: DEFAULT_MONITOR } },
    },
  });
}
type LoadedProject = NonNullable<Awaited<ReturnType<typeof loadProject>>>;

function toInput(p: LoadedProject): ProjectForMigration {
  return {
    id: p.id,
    name: p.name,
    scheduleType: p.scheduleType,
    scheduleConfig: p.scheduleConfig,
    cronExpressions: p.cronExpressions,
    timezone: p.timezone,
    ruleSetYaml: p.ruleSetYaml,
    // Only the project form's two connections; connections added for monitors have no role (D-121).
    connections: p.connections.flatMap((c) => (c.role ? [{ id: c.id, role: c.role, label: c.label, name: c.name, sqlFileName: c.sqlFileName, sqlFileContent: c.sqlFileContent }] : [])),
    checks: p.checks.map((c) => ({ id: c.id, name: c.name, disabled: c.disabled, sourceSql: c.sourceSql, targetSql: c.targetSql })),
    acceptanceRules: p.acceptanceRules.map((r) => ({
      id: r.id,
      checkName: r.checkName,
      defectType: r.defectType,
      key: r.key,
      column: r.column,
      reason: r.reason,
      expiresAt: r.expiresAt,
      enabled: r.enabled,
    })),
  };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function parsedChecks(p: LoadedProject) {
  return p.checks.map((c) => ({
    name: c.name,
    description: c.description,
    keyColumns: c.keyColumns,
    ignoreColumns: c.ignoreColumns,
    tolerance: c.tolerance.toString(),
    caseInsensitive: c.caseInsensitive,
    trim: c.trim,
  }));
}

/** Accepted defects of the project's runs that have no migration decision yet. */
async function pendingAcceptances(db: Tx | typeof prisma, projectId: string) {
  const accepted = await db.defect.findMany({
    where: { status: 'ACCEPTED', checkResult: { run: { projectId } } },
    select: {
      id: true,
      type: true,
      column: true,
      tier: true,
      sourceValue: true,
      targetValue: true,
      acceptedById: true,
      acceptedAt: true,
      acceptanceReason: true,
      acceptedByRuleId: true,
      checkResult: { select: { checkName: true, runId: true } },
    },
  });
  if (accepted.length === 0) return [];
  const done = await db.analystDecision.findMany({
    where: { projectId, bulkGroupId: PHASE2_ACCEPTANCE_GROUP, defectId: { in: accepted.map((d) => d.id) } },
    select: { defectId: true },
  });
  const seen = new Set(done.map((d) => d.defectId));
  return accepted.filter((d) => !seen.has(d.id));
}

const truncate = (v: string | null) => (v === null ? null : v.slice(0, 1000));

function emptyReport(p: { id: string; name: string }, problems: string[]): ProjectMigrationReport {
  return {
    projectId: p.id,
    projectName: p.name,
    ok: false,
    problems,
    connectionsRenamed: [],
    querySet: { action: 'unchanged', version: 0, checks: 0 },
    ruleSet: { action: 'none', name: null, version: null, rules: 0 },
    monitor: { action: 'unchanged', checkSelection: 'ALL', schedule: '', windowMode: '' },
    droppedAcceptanceRules: 0,
    runsLinked: 0,
    windowsBackfilled: 0,
    acceptanceDecisions: 0,
  };
}

/**
 * Plans (dryRun) or applies the migration of one project. In dry-run mode nothing is written; the
 * report says what would change.
 */
export async function migrateProject(projectId: string, opts: { dryRun: boolean; now?: Date }): Promise<ProjectMigrationReport> {
  const now = opts.now ?? new Date();
  const run = async (db: Tx | typeof prisma, write: boolean): Promise<ProjectMigrationReport> => {
    const p = await loadProject(db, projectId);
    if (!p) return emptyReport({ id: projectId, name: '?' }, ['Project not found']);
    const plan = planProjectMigration(toInput(p), now);
    if (!plan.ok) return emptyReport(p, plan.problems);
    return applyPlan(db as Tx, p, plan, write, now);
  };
  if (opts.dryRun) return run(prisma, false);
  return prisma.$transaction((tx) => run(tx, true), { timeout: 120_000, maxWait: 10_000 });
}

async function applyPlan(tx: Tx, p: LoadedProject, plan: MigrationPlan, write: boolean, now: Date): Promise<ProjectMigrationReport> {
  // 1. Connection names.
  const connectionsRenamed = plan.connections
    .map((c) => ({ id: c.id, from: p.connections.find((x) => x.id === c.id)!.name, to: c.name }))
    .filter((c) => c.from !== c.to);
  if (write) for (const c of connectionsRenamed) await tx.connection.update({ where: { id: c.id }, data: { name: c.to } });

  // 2. Query set "Default" (+ a version row per change) and its checks.
  const qsExisting = p.querySets[0] ?? null;
  const qs = plan.querySet;
  const checks = parsedChecks(p);
  let qsAction: Action = 'create';
  let qsVersion = 1;
  let querySetId = qsExisting?.id ?? '';
  if (qsExisting) {
    const changed =
      qsExisting.sourceFile !== qs.sourceFile ||
      qsExisting.targetFile !== qs.targetFile ||
      qsExisting.sourceFileName !== qs.sourceFileName ||
      qsExisting.targetFileName !== qs.targetFileName;
    qsAction = changed ? 'update' : 'unchanged';
    qsVersion = changed ? qsExisting.version + 1 : qsExisting.version;
  }
  if (write && qsAction !== 'unchanged') {
    const files = { sourceFileName: qs.sourceFileName, sourceFile: qs.sourceFile, targetFileName: qs.targetFileName, targetFile: qs.targetFile };
    const row = qsExisting
      ? await tx.querySet.update({ where: { id: qsExisting.id }, data: { ...files, version: qsVersion } })
      : await tx.querySet.create({ data: { projectId: p.id, name: qs.name, ...files, version: 1 } });
    querySetId = row.id;
    await tx.querySetVersion.create({
      data: { querySetId, version: qsVersion, sourceFile: qs.sourceFile, targetFile: qs.targetFile, parsedChecks: checks as Prisma.InputJsonValue, authorUserId: null },
    });
  }
  if (write) await tx.check.updateMany({ where: { id: { in: qs.checkIds } }, data: { querySetId } });

  // 5. Rule set (before the monitor, which points at it).
  let ruleSetReport: ProjectMigrationReport['ruleSet'] = { action: 'none', name: null, version: null, rules: 0 };
  let ruleSetId: string | null = null;
  if (plan.ruleSet) {
    const parsed = parseRuleSet(plan.ruleSet.yaml);
    if (!parsed.ok) throw new Error(`rule set for ${p.id} stopped parsing`); // planProjectMigration validated it
    const existing = await tx.ruleSet.findUnique({ where: { projectId_name: { projectId: p.id, name: plan.ruleSet.name } } });
    const action: Action = !existing ? 'create' : existing.yaml === plan.ruleSet.yaml ? 'unchanged' : 'update';
    const version = !existing ? 1 : action === 'update' ? existing.version + 1 : existing.version;
    ruleSetId = existing?.id ?? null;
    if (write && action !== 'unchanged') {
      const data = { yaml: plan.ruleSet.yaml, parsed: parsed.ruleSet as unknown as Prisma.InputJsonValue, version };
      const row = existing
        ? await tx.ruleSet.update({ where: { id: existing.id }, data })
        : await tx.ruleSet.create({ data: { projectId: p.id, name: plan.ruleSet.name, description: parsed.ruleSet.description ?? null, ...data } });
      ruleSetId = row.id;
      await tx.ruleSetVersion.create({
        data: { ruleSetId: row.id, version, yaml: plan.ruleSet.yaml, changeNote: 'Migrated to monitors (SPEC_MONITORS_AND_RULES §11.1)', authorUserId: null },
      });
    }
    ruleSetReport = { action, name: plan.ruleSet.name, version, rules: parsed.ruleSet.rules.length };
  }

  // 3. Monitor "Default".
  const m = plan.monitor;
  const monitorData = {
    sourceConnectionId: m.sourceConnectionId,
    targetConnectionId: m.targetConnectionId,
    querySetId,
    checkSelection: m.checkSelection as Prisma.InputJsonValue,
    ruleSetId,
    enabled: p.enabled,
    scheduleType: m.scheduleType as LoadedProject['scheduleType'],
    scheduleConfig: (m.scheduleConfig ?? undefined) as Prisma.InputJsonValue | undefined,
    cronExpressions: m.cronExpressions,
    timezone: m.timezone,
    windowMode: m.windowMode,
  };
  const monExisting = p.monitors[0] ?? null;
  let monAction: Action = 'create';
  if (monExisting && !monExisting.syncFromProject) {
    // Edited through the monitor API: it no longer follows the project form (D-119).
    monAction = 'unchanged';
  } else if (monExisting) {
    const same =
      monExisting.sourceConnectionId === monitorData.sourceConnectionId &&
      monExisting.targetConnectionId === monitorData.targetConnectionId &&
      monExisting.querySetId === monitorData.querySetId &&
      monExisting.ruleSetId === monitorData.ruleSetId &&
      monExisting.enabled === monitorData.enabled &&
      monExisting.scheduleType === monitorData.scheduleType &&
      monExisting.timezone === monitorData.timezone &&
      monExisting.windowMode === monitorData.windowMode &&
      sameJson(monExisting.checkSelection, monitorData.checkSelection) &&
      sameJson(monExisting.scheduleConfig, monitorData.scheduleConfig) &&
      sameJson(monExisting.cronExpressions, monitorData.cronExpressions);
    monAction = same ? 'unchanged' : 'update';
  }
  let monitorId = monExisting?.id ?? '';
  if (write && monAction !== 'unchanged') {
    const row = monExisting
      ? await tx.monitor.update({ where: { id: monExisting.id }, data: monitorData })
      : await tx.monitor.create({ data: { projectId: p.id, name: m.name, ...monitorData, syncFromProject: true } });
    monitorId = row.id;
  }

  // 4. Runs → monitor; window columns from the snapshot (D-111); decisions for Phase 2 acceptances.
  const runsLinked = write
    ? (await tx.run.updateMany({ where: { projectId: p.id, monitorId: null }, data: { monitorId } })).count
    : await tx.run.count({ where: { projectId: p.id, monitorId: null } });
  const windowsBackfilled = write
    ? await tx.$executeRaw`
        UPDATE "Run"
           SET "windowStart" = (("snapshot"->'window'->>'start')::timestamptz AT TIME ZONE 'UTC'),
               "windowEnd"   = (("snapshot"->'window'->>'end')::timestamptz AT TIME ZONE 'UTC')
         WHERE "projectId" = ${p.id} AND "windowStart" IS NULL AND jsonb_typeof("snapshot"->'window') = 'object'`
    : Number(
        (
          await tx.$queryRaw<{ n: bigint }[]>`
            SELECT count(*) AS n FROM "Run"
             WHERE "projectId" = ${p.id} AND "windowStart" IS NULL AND jsonb_typeof("snapshot"->'window') = 'object'`
        )[0]?.n ?? 0,
      );

  const pending = await pendingAcceptances(tx, p.id);
  if (write && pending.length) {
    const ruleIds = [...new Set(pending.map((d) => d.acceptedByRuleId).filter((x): x is string => Boolean(x)))];
    const ruleAuthors = new Map(
      (await tx.acceptanceRule.findMany({ where: { id: { in: ruleIds } }, select: { id: true, createdById: true } })).map((r) => [r.id, r.createdById]),
    );
    await tx.analystDecision.createMany({
      data: pending.map((d) => ({
        projectId: p.id,
        monitorId,
        runId: d.checkResult.runId,
        defectId: d.id,
        checkName: d.checkResult.checkName,
        column: d.column,
        defectType: d.type,
        fromTier: d.tier ?? 'REVIEW',
        toTier: 'EXPECTED' as const,
        reason: d.acceptanceReason ?? 'Accepted in Phase 2',
        sourceValue: truncate(d.sourceValue),
        targetValue: truncate(d.targetValue),
        bulkGroupId: PHASE2_ACCEPTANCE_GROUP,
        authorUserId: d.acceptedById ?? (d.acceptedByRuleId ? ruleAuthors.get(d.acceptedByRuleId) : undefined) ?? UNKNOWN_AUTHOR,
        createdAt: d.acceptedAt ?? now,
      })),
    });
  }

  const report: ProjectMigrationReport = {
    projectId: p.id,
    projectName: p.name,
    ok: true,
    problems: [],
    connectionsRenamed,
    querySet: { action: qsAction, version: qsVersion, checks: qs.checkIds.length },
    ruleSet: ruleSetReport,
    monitor: { action: monAction, checkSelection: m.checkSelection, schedule: m.scheduleType, windowMode: m.windowMode },
    droppedAcceptanceRules: plan.droppedAcceptanceRules.length,
    runsLinked,
    windowsBackfilled,
    acceptanceDecisions: pending.length,
  };

  const changed =
    connectionsRenamed.length > 0 ||
    qsAction !== 'unchanged' ||
    (ruleSetReport.action !== 'none' && ruleSetReport.action !== 'unchanged') ||
    monAction !== 'unchanged' ||
    runsLinked > 0 ||
    windowsBackfilled > 0 ||
    pending.length > 0;
  if (write && changed) {
    await audit(tx, {
      ...SYSTEM_AUDIT,
      action: 'project.migratedToMonitors',
      buId: p.buId,
      target: { type: 'project', id: p.id, label: p.name },
      details: {
        connectionsRenamed: connectionsRenamed.length,
        querySet: { action: qsAction, version: qsVersion, checks: qs.checkIds.length },
        ruleSet: { action: ruleSetReport.action, name: ruleSetReport.name, version: ruleSetReport.version, rules: ruleSetReport.rules },
        monitor: { action: monAction, windowMode: m.windowMode },
        droppedAcceptanceRules: plan.droppedAcceptanceRules.length,
        runsLinked,
        windowsBackfilled,
        acceptanceDecisions: pending.length,
      },
    });
  }
  return report;
}

/** Every project, oldest first (stable output). */
/**
 * A project from before monitors: it has source/target connections (the project form's shape) and no
 * monitors yet. Workspaces created since MR5 have neither roles nor a legacy schedule (D-130).
 */
export const LEGACY_PROJECT = { monitors: { none: {} }, connections: { some: { role: { not: null } } } } satisfies Prisma.ProjectWhereInput;

export async function projectIdsToMigrate(): Promise<{ id: string; name: string }[]> {
  return prisma.project.findMany({ where: { connections: { some: { role: { not: null } } } }, select: { id: true, name: true }, orderBy: { createdAt: 'asc' } });
}
