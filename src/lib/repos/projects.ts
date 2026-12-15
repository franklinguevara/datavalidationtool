import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { decrypt, encrypt } from '@/lib/crypto';
import { sanitize } from '@/lib/connectors/errors';
import { DEFAULT_PORTS } from '@/lib/connectors/types';
import { prisma } from '@/lib/db';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { logger } from '@/lib/logger';
import { audit, diff, type AuditCtx } from './audit';
import { nextRunTimes } from '@/lib/schedule';
import type { ConnectionInput } from '@/lib/validation/connection';
import type { DefectTierFilter, ProjectCreateInput, ProjectPatchInput, ProjectTypeValue } from '@/lib/validation/project';
import { effectiveTier, type RuleTier } from '@/lib/rules/tiers';
import { readTierCounts } from '@/lib/runs/tier-counts';
import type { ParseSummary } from '@/lib/api-types';
import { notFound, ServiceError } from '@/lib/projects/errors';
import type { StoredPairing } from '@/lib/projects/pairing';

export type LastTest = { ok: boolean; message: string } | null | undefined;

const blank = (v: string | null | undefined) => v === undefined || v === null || v === '';

/** Encrypted value for a secret field: typed → encrypt; blank on update → keep; not applicable → null. */
function secretField(applies: boolean, provided: string | null | undefined, existing: string | null | undefined): string | null {
  if (!applies) return null;
  if (!blank(provided)) return encrypt(provided!);
  return existing ?? null;
}

export type ExistingSecrets = Partial<
  Record<
    | 'passwordEnc'
    | 'privateKeyEnc'
    | 'privateKeyPassphraseEnc'
    | 'tokenEnc'
    | 'caCertEnc'
    | 'sshPasswordEnc'
    | 'sshPrivateKeyEnc'
    | 'sshPassphraseEnc',
    string | null
  >
>;

/** Connection fields for Prisma (never stores plaintext secrets). */
export function connectionData(input: ConnectionInput, lastTest: LastTest, existing: ExistingSecrets = {}) {
  const knownSecrets = [...secretsOfInput(input), ...storedSecrets(existing)];
  const sf = input.engine === 'SNOWFLAKE';
  const ssh = !sf && input.connectionType === 'SSH_TUNNEL' ? input.ssh : null;
  return {
    label: input.label?.trim() || 'Database',
    engine: input.engine,
    connectionType: ssh ? ('SSH_TUNNEL' as const) : ('DIRECT' as const),
    host: sf ? null : (input.host ?? null),
    port: sf ? null : (input.port ?? DEFAULT_PORTS[input.engine]),
    database: input.database,
    username: input.username,
    authMethod: input.authMethod,
    passwordEnc: secretField(input.authMethod === 'PASSWORD', input.password, existing.passwordEnc),
    privateKeyEnc: secretField(input.authMethod === 'KEY_PAIR', input.privateKey, existing.privateKeyEnc),
    // A passphrase belongs to its key: a newly uploaded key never inherits the stored passphrase.
    privateKeyPassphraseEnc: secretField(
      input.authMethod === 'KEY_PAIR',
      input.privateKeyPassphrase,
      blank(input.privateKey) ? existing.privateKeyPassphraseEnc : null,
    ),
    tokenEnc: secretField(input.authMethod === 'PAT', input.token, existing.tokenEnc),
    sfAccount: sf ? (input.sfAccount ?? null) : null,
    sfWarehouse: sf ? (input.sfWarehouse ?? null) : null,
    sfSchema: sf ? input.sfSchema || null : null,
    sfRole: sf ? (input.sfRole ?? null) : null,
    sslMode: sf ? ('REQUIRE' as const) : input.sslMode,
    caCertEnc: secretField(!sf && input.sslMode === 'VERIFY_FULL', input.caCert, existing.caCertEnc),
    options: (input.options ?? undefined) as Prisma.InputJsonValue | undefined,
    queryTimeoutSec: input.queryTimeoutSec,
    sshHost: ssh?.host ?? null,
    sshPort: ssh ? ssh.port : null,
    sshUsername: ssh?.username ?? null,
    sshAuthMethod: ssh?.authMethod ?? null,
    sshPasswordEnc: secretField(ssh?.authMethod === 'PASSWORD', ssh?.password, existing.sshPasswordEnc),
    sshPrivateKeyEnc: secretField(ssh?.authMethod === 'PRIVATE_KEY', ssh?.privateKey, existing.sshPrivateKeyEnc),
    sshPassphraseEnc: secretField(
      ssh?.authMethod === 'PRIVATE_KEY',
      ssh?.passphrase,
      blank(ssh?.privateKey) ? existing.sshPassphraseEnc : null,
    ),
    lastTestedAt: lastTest ? new Date() : null,
    lastTestOk: lastTest ? lastTest.ok : null,
    // Client-supplied text: scrub every secret this connection knows, typed now or stored (SPEC §9).
    lastTestMessage: lastTest ? sanitize(lastTest.message, knownSecrets).slice(0, 500) : null,
  };
}

const secretsOfInput = (c: ConnectionInput) =>
  [c.password, c.privateKey, c.privateKeyPassphrase, c.token, c.caCert, c.ssh?.password, c.ssh?.privateKey, c.ssh?.passphrase].filter(
    (s): s is string => typeof s === 'string' && s.length > 0,
  );

/** Decrypted stored secrets, only to scrub them from text; unreadable values are skipped. */
function storedSecrets(existing: ExistingSecrets): string[] {
  return Object.values(existing).flatMap((enc) => {
    if (!enc) return [];
    try {
      return [decrypt(enc)];
    } catch {
      return [];
    }
  });
}

const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';

async function syncSchedulesSafely(projectId: string): Promise<void> {
  try {
    await syncProjectSchedules(projectId);
  } catch (err) {
    // The worker reconciles schedules at boot; the save itself must not fail because of this.
    logger.error({ projectId, err: err instanceof Error ? err.message : String(err) }, 'schedule sync failed');
  }
}

// ── Commands ────────────────────────────────────────────────────────────────

export const SECRET_COLUMNS = [
  'passwordEnc',
  'privateKeyEnc',
  'privateKeyPassphraseEnc',
  'tokenEnc',
  'caCertEnc',
  'sshPasswordEnc',
  'sshPrivateKeyEnc',
  'sshPassphraseEnc',
] as const;
/** Connection columns that describe it in audit details (no test bookkeeping). */
export const AUDITED_CONNECTION_COLUMNS = [
  'label', 'engine', 'connectionType', 'host', 'port', 'database', 'username', 'authMethod', 'sfAccount', 'sfWarehouse',
  'sfSchema', 'sfRole', 'sslMode', 'options', 'queryTimeoutSec', 'sshHost', 'sshPort', 'sshUsername', 'sshAuthMethod',
  ...SECRET_COLUMNS,
] as const;
export const pick = (o: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, o[k]]));

/** A new, empty workspace (MR §1, §12.2): connections, query sets, rule sets and monitors come next. */
export async function createProject(input: ProjectCreateInput, buId: string, by: AuditCtx): Promise<{ id: string }> {
  try {
    return await prisma.$transaction(async (tx) => {
      const p = await tx.project.create({
        data: { buId, name: input.name, description: input.description || null, timezone: input.timezone, type: input.type },
        select: { id: true },
      });
      await audit(tx, { ...by, action: 'project.created', buId, target: { type: 'project', id: p.id, label: input.name }, details: { timezone: input.timezone, type: input.type } });
      return p;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ServiceError(409, 'NAME_TAKEN', `A project named "${input.name}" already exists`);
    throw e;
  }
}

/**
 * Change the project type (FH §1, System Admin). Back to migration validation only while the project has
 * no flow definitions: its flows, tracked orders and flow monitors would lose their home. `projectType.changed`.
 */
export async function changeProjectType(id: string, type: ProjectTypeValue, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const before = await tx.project.findUniqueOrThrow({ where: { id }, select: { type: true, name: true, buId: true, _count: { select: { flowDefinitions: true } } } });
    if (before.type === type) throw new ServiceError(400, 'NO_CHANGE', 'The project already has this type');
    if (type === 'MIGRATION_VALIDATION' && before._count.flowDefinitions > 0) {
      throw new ServiceError(409, 'PROJECT_HAS_FLOWS', `The project has ${before._count.flowDefinitions} flow definition${before._count.flowDefinitions === 1 ? '' : 's'}: delete them first`);
    }
    await tx.project.update({ where: { id }, data: { type } });
    await audit(tx, { ...by, action: 'projectType.changed', buId: before.buId, target: { type: 'project', id, label: before.name }, details: { from: before.type, to: type } });
  });
}

/** PATCH a project: name, description, display time zone; `project.updated` with a field-level diff when something changed. */
export async function updateProject(id: string, input: ProjectPatchInput, by: AuditCtx): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      const before = await tx.project.findUnique({ where: { id } });
      if (!before) throw notFound();
      const after = await tx.project.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description || null } : {}),
          ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
        },
      });
      const changes = diff(
        { name: before.name, description: before.description, timezone: before.timezone },
        { name: after.name, description: after.description, timezone: after.timezone },
      );
      if (Object.keys(changes).length) {
        await audit(tx, { ...by, action: 'project.updated', buId: before.buId, target: { type: 'project', id, label: after.name }, details: changes as Prisma.InputJsonValue });
      }
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ServiceError(409, 'NAME_TAKEN', `A project named "${input.name}" already exists`);
    throw e;
  }
}

export async function deleteProject(id: string, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const p = await tx.project.findUnique({ where: { id }, select: { name: true, buId: true, _count: { select: { runs: true, flowInstances: true } } } });
    if (!p) throw notFound();
    await tx.project.delete({ where: { id } });
    // Tracked flow instances go with the project: the audit event records how many (FH: never silently).
    await audit(tx, { ...by, action: 'project.deleted', buId: p.buId, target: { type: 'project', id, label: p.name }, details: { runs: p._count.runs, ...(p._count.flowInstances ? { flowInstances: p._count.flowInstances } : {}) } });
  });
  await syncSchedulesSafely(id); // no project → its schedules are removed
}

/**
 * Move a project and its history to another BU (System Admin, P2 §2). Reader assignments are
 * removed (they belonged to the old BU). One `project.moved` event under the source BU names both.
 */
export async function moveProject(projectId: string, toBuId: string, by: AuditCtx): Promise<{ buSlug: string }> {
  try {
    return await prisma.$transaction(async (tx) => {
      const p = await tx.project.findUnique({ where: { id: projectId }, include: { bu: { select: { id: true, name: true } } } });
      if (!p) throw notFound();
      if (p.buId === toBuId) throw new ServiceError(400, 'NO_CHANGE', 'The project is already in this business unit');
      const to = await tx.businessUnit.findUnique({ where: { id: toBuId }, select: { id: true, name: true, slug: true, archivedAt: true } });
      if (!to) throw new ServiceError(404, 'NOT_FOUND', 'Business unit not found');
      if (to.archivedAt) throw new ServiceError(400, 'BU_ARCHIVED', 'Projects cannot be moved into an archived business unit');
      const { count: readersRemoved } = await tx.projectAccess.deleteMany({ where: { projectId } });
      await tx.project.update({ where: { id: projectId }, data: { buId: to.id } });
      await audit(tx, {
        ...by,
        action: 'project.moved',
        buId: p.buId,
        target: { type: 'project', id: projectId, label: p.name },
        details: { from: { buId: p.bu.id, name: p.bu.name }, to: { buId: to.id, name: to.name }, readersRemoved },
      });
      return { buSlug: to.slug };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ServiceError(409, 'NAME_TAKEN', 'The target business unit already has a project with this name');
    throw e;
  }
}

// ── Queries ─────────────────────────────────────────────────────────────────

export function parseSummary(p: StoredPairing): ParseSummary {
  return {
    source: { checks: p.source.checks.length, errors: p.source.errors, warnings: p.source.warnings },
    target: p.target ? { checks: p.target.checks.length, errors: p.target.errors, warnings: p.target.warnings } : null,
    pairing: { errors: p.pairing.errors, warnings: p.pairing.warnings, reusedSourceForTarget: p.pairing.reusedSourceForTarget },
  };
}

/**
 * Projects of one BU (P2 §4 rule 4). `projectIds` limits the list to a Report Reader's assignments;
 * null means every project of the BU. Callers resolve both from the actor, never from the client.
 */
export async function listProjects(scope: { buId: string; projectIds: ReadonlySet<string> | null }) {
  const projects = await prisma.project.findMany({
    where: { buId: scope.buId, ...(scope.projectIds ? { id: { in: [...scope.projectIds] } } : {}) },
    orderBy: { name: 'asc' },
    include: {
      monitors: { select: { enabled: true, scheduleType: true, cronExpressions: true, timezone: true } },
      connections: { select: { engine: true } },
      runs: { where: { deletedAt: null }, orderBy: { startedAt: 'desc' }, take: 1, select: { id: true, status: true, startedAt: true } },
    },
  });
  return projects.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    timezone: p.timezone,
    monitors: p.monitors.length,
    monitorsEnabled: p.monitors.filter((m) => m.enabled).length,
    engines: [...new Set(p.connections.map((c) => c.engine))],
    nextRun: nextMonitorRun(p.monitors),
    lastRun: p.runs[0] ? { ...p.runs[0], startedAt: p.runs[0].startedAt.toISOString() } : null,
  }));
}

/** The soonest scheduled run across a project's enabled monitors (ISO), or null. */
function nextMonitorRun(monitors: { enabled: boolean; scheduleType: string; cronExpressions: string[]; timezone: string }[]): string | null {
  let best: Date | null = null;
  for (const m of monitors) {
    if (!m.enabled || m.scheduleType === 'MANUAL' || !m.cronExpressions.length) continue;
    try {
      const [n] = nextRunTimes(m.cronExpressions, m.timezone, 1);
      if (n && (!best || n < best)) best = n;
    } catch {
      // an unreadable cron never blocks the list
    }
  }
  return best?.toISOString() ?? null;
}
export type ProjectListItem = Awaited<ReturnType<typeof listProjects>>[number];

/**
 * Presentation-only extras for the projects home (DESIGN_SPEC §6.1): the last 10 run statuses per
 * project, open defects of each latest run, and runs started in the last 24 h. Read-only; callers
 * pass only project IDs they already resolved for the actor (listProjects scope).
 */
export async function projectsHomeStats(projectIds: string[], now: Date = new Date()) {
  if (!projectIds.length) return { recent: new Map<string, { id: string; status: string }[]>(), openDefects: new Map<string, number>(), runsLast24h: 0 };
  const [recentLists, runsLast24h] = await Promise.all([
    Promise.all(
      projectIds.map((projectId) =>
        prisma.run.findMany({
          where: { projectId, deletedAt: null },
          orderBy: { startedAt: 'desc' },
          take: 10,
          select: { id: true, status: true },
        }),
      ),
    ),
    prisma.run.count({ where: { projectId: { in: projectIds }, deletedAt: null, startedAt: { gte: new Date(now.getTime() - 86_400_000) } } }),
  ]);
  const recent = new Map(projectIds.map((id, i) => [id, recentLists[i].map((r) => ({ id: r.id, status: r.status as string }))]));
  const latest = recentLists.map((l) => l[0]?.id).filter((x): x is string => Boolean(x));
  const sums = latest.length
    ? await prisma.checkResult.groupBy({ by: ['runId'], where: { runId: { in: latest } }, _sum: { defectCount: true, defectsAccepted: true } })
    : [];
  const byRun = new Map(sums.map((r) => [r.runId, (r._sum.defectCount ?? 0) - (r._sum.defectsAccepted ?? 0)]));
  const openDefects = new Map(projectIds.map((id, i) => [id, byRun.get(recentLists[i][0]?.id ?? '') ?? 0]));
  return { recent, openDefects, runsLast24h };
}

/** The workspace header facts (MR §12.2). Callers pass an authorized project ID. */
export async function getProjectDetail(id: string) {
  const p = await prisma.project.findUnique({
    where: { id },
    select: { id: true, name: true, description: true, timezone: true, type: true, createdAt: true, bu: { select: { id: true, slug: true, name: true } }, _count: { select: { monitors: true, connections: true } } },
  });
  if (!p) return null;
  const running = await prisma.run.findFirst({ where: { projectId: id, status: 'RUNNING', deletedAt: null }, select: { id: true } });
  return {
    id: p.id,
    bu: p.bu,
    name: p.name,
    description: p.description,
    timezone: p.timezone,
    type: p.type,
    createdAt: p.createdAt.toISOString(),
    monitors: p._count.monitors,
    connections: p._count.connections,
    runningRunId: running?.id ?? null,
  };
}
export type ProjectDetail = NonNullable<Awaited<ReturnType<typeof getProjectDetail>>>;

export const RUNS_PAGE_SIZE = 20;

export async function listRuns(projectId: string, page = 1) {
  const where = { projectId, deletedAt: null };
  const [total, runs] = await Promise.all([
    prisma.run.count({ where }),
    prisma.run.findMany({
      where,
      orderBy: { startedAt: 'desc' },
      skip: (Math.max(1, page) - 1) * RUNS_PAGE_SIZE,
      take: RUNS_PAGE_SIZE,
      select: {
        id: true,
        trigger: true,
        status: true,
        statusReason: true,
        startedAt: true,
        finishedAt: true,
        durationMs: true,
        checksTotal: true,
        checksPassed: true,
        checksFailed: true,
        checksErrored: true,
        defectsTotal: true,
        rawStatus: true,
        ruleSetName: true,
        signOff: { select: { revokedAt: true } },
      },
    }),
  ]);
  return {
    page: Math.max(1, page),
    pageSize: RUNS_PAGE_SIZE,
    total,
    runs: runs.map(({ signOff, ...r }) => ({
      ...r,
      signedOff: Boolean(signOff && !signOff.revokedAt),
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
    })),
  };
}
export type RunListItem = Awaited<ReturnType<typeof listRuns>>['runs'][number];

/** Report order: worst first (D-122). */
const STATUS_ORDER = { ERROR: 0, EXTREME: 1, REVIEW: 2, EXPECTED: 3, PASS: 4 } as const;

/** A run report; soft-deleted runs are not returned (P2 §5.3). */
export async function getRun(runId: string) {
  const run = await prisma.run.findUnique({
    where: { id: runId },
    include: {
      project: { select: { id: true, name: true, timezone: true, bu: { select: { id: true, slug: true, name: true } } } },
      results: true,
      signOff: true,
    },
  });
  if (!run || run.deletedAt) return null;
  const s = run.signOff && !run.signOff.revokedAt ? run.signOff : null;
  const signer = s ? await prisma.user.findUnique({ where: { id: s.signedById }, select: { name: true, email: true } }) : null;
  const results = [...run.results].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.checkName.localeCompare(b.checkName));
  return {
    id: run.id,
    project: run.project,
    trigger: run.trigger,
    status: run.status,
    rawStatus: run.rawStatus,
    triggeredByUserId: run.triggeredByUserId,
    signOff: s ? { signedById: s.signedById, signedBy: signer ? `${signer.name} <${signer.email}>` : 'Deleted user', signedAt: s.signedAt.toISOString(), note: s.note } : null,
    statusReason: run.statusReason,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    durationMs: run.durationMs,
    checksTotal: run.checksTotal,
    checksPassed: run.checksPassed,
    checksFailed: run.checksFailed,
    checksErrored: run.checksErrored,
    defectsTotal: run.defectsTotal,
    /** The rule set's `name` when the run used one. */
    ruleSetName: run.ruleSetName,
    snapshot: run.snapshot as unknown as import('@/lib/runs/snapshot').RunSnapshot,
    /** The window `{{window_start}}`/`{{window_end}}` bound to (ISO instants); null = none or before windows. */
    window: ((run.snapshot as { window?: { start: string; end: string } | null } | null)?.window ?? null) as { start: string; end: string } | null,
    results: results.map((r) => ({
      id: r.id,
      checkName: r.checkName,
      status: r.status,
      rawStatus: r.rawStatus,
      defectsAccepted: r.defectsAccepted,
      errorSide: r.errorSide,
      errorMessage: r.errorMessage,
      sourceRowCount: r.sourceRowCount,
      targetRowCount: r.targetRowCount,
      sourceDurationMs: r.sourceDurationMs,
      targetDurationMs: r.targetDurationMs,
      defectCount: r.defectCount,
      defectsStored: r.defectsStored,
      defectSummary: (r.defectSummary ?? {}) as Record<string, number>,
      sourceColumns: r.sourceColumns,
      targetColumns: r.targetColumns,
      /** Exact tier counts (current, with `raw`); null = not classified or ERROR. */
      tierCounts: readTierCounts(r.tierCounts),
    })),
  };
}
export type RunDetail = NonNullable<Awaited<ReturnType<typeof getRun>>>;

export const DEFECTS_PAGE_SIZE = 50;

/** Stored defect tier as a rule tier (MATCH is never stored on a defect). */
const storedTier = (t: string | null): RuleTier | null => (t === 'EXPECTED' || t === 'REVIEW' || t === 'EXTREME' ? t : null);

/** Defects whose effective tier is `t` (ACCEPTED counts as EXPECTED). */
function effectiveTierWhere(t: DefectTierFilter): Prisma.DefectWhereInput {
  return t === 'EXPECTED' ? { OR: [{ status: 'ACCEPTED' }, { tier: 'EXPECTED' }] } : { status: 'OPEN', tier: t };
}

export async function listDefects(
  runId: string,
  checkResultId: string,
  filter: { type?: string; column?: string; status?: 'OPEN' | 'ACCEPTED'; tier?: readonly DefectTierFilter[]; page?: number; pageSize?: number },
) {
  const cr = await prisma.checkResult.findFirst({ where: { id: checkResultId, runId }, select: { id: true } });
  if (!cr) throw notFound('Check result');
  const where: Prisma.DefectWhereInput = {
    checkResultId,
    ...(filter.type ? { type: filter.type } : {}),
    ...(filter.column ? { column: { contains: filter.column, mode: 'insensitive' } } : {}),
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.tier?.length ? { OR: filter.tier.map(effectiveTierWhere) } : {}),
  };
  const page = Math.max(1, filter.page ?? 1);
  const pageSize = Math.min(500, Math.max(1, filter.pageSize ?? DEFECTS_PAGE_SIZE));
  const [total, defects] = await Promise.all([
    prisma.defect.count({ where }),
    prisma.defect.findMany({
      where,
      orderBy: { id: 'asc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        type: true,
        key: true,
        column: true,
        sourceValue: true,
        targetValue: true,
        count: true,
        row: true,
        status: true,
        acceptedById: true,
        acceptedAt: true,
        acceptanceReason: true,
        acceptedByRuleId: true,
        tier: true,
        rawTier: true,
        ruleName: true,
        patterns: true,
        _count: { select: { comments: { where: { deletedAt: null } } } },
      },
    }),
  ]);
  // MR §8: who set the tier of the differences an analyst decided (their latest decision).
  const decidedIds = defects.filter((d) => d.rawTier !== null).map((d) => d.id);
  const decisions = decidedIds.length
    ? await prisma.analystDecision.findMany({ where: { defectId: { in: decidedIds } }, orderBy: { createdAt: 'desc' }, select: { defectId: true, authorUserId: true } })
    : [];
  const decider = new Map<string, string>();
  for (const x of decisions) if (!decider.has(x.defectId)) decider.set(x.defectId, x.authorUserId);
  const acceptors = new Map(
    (
      await prisma.user.findMany({
        where: { id: { in: [...new Set([...defects.map((d) => d.acceptedById), ...decider.values()].filter((x): x is string => Boolean(x)))] } },
        select: { id: true, name: true },
      })
    ).map((u) => [u.id, u.name]),
  );
  return {
    page,
    pageSize,
    total,
    defects: defects.map(({ _count, acceptedById, acceptedAt, tier, rawTier, ...d }) => ({
      ...d,
      tier: storedTier(tier),
      /** The rules' tier when an analyst decision changed `tier` (D-132); null otherwise. */
      rawTier: storedTier(rawTier),
      decidedBy: rawTier !== null ? (acceptors.get(decider.get(d.id) ?? '') ?? 'Deleted user') : null,
      /** ACCEPTED counts as EXPECTED; null = not classified. */
      effectiveTier: effectiveTier({ tier: storedTier(tier), status: d.status }),
      acceptedBy: d.acceptedByRuleId ? 'Acceptance rule' : acceptedById ? (acceptors.get(acceptedById) ?? 'Deleted user') : null,
      acceptedAt: acceptedAt?.toISOString() ?? null,
      comments: _count.comments,
    })),
  };
}

/**
 * Header facts for the project overview (DESIGN_SPEC §6.3): the latest run's effective status and
 * live progress, and how many runs a delete would remove. Callers pass an authorized project ID.
 */
export async function projectOverviewFacts(projectId: string) {
  const [latest, runCount] = await Promise.all([
    prisma.run.findFirst({
      where: { projectId, deletedAt: null },
      orderBy: { startedAt: 'desc' },
      select: { id: true, status: true, checksTotal: true, checksPassed: true, checksFailed: true, checksErrored: true },
    }),
    prisma.run.count({ where: { projectId, deletedAt: null } }),
  ]);
  return {
    latest: latest
      ? { id: latest.id, status: latest.status as string, total: latest.checksTotal ?? 0, done: (latest.checksPassed ?? 0) + (latest.checksFailed ?? 0) + (latest.checksErrored ?? 0) }
      : null,
    runCount,
  };
}

/** The project's display time zone (callers pass an authorized project ID). */
export async function projectTimezone(projectId: string): Promise<string> {
  return (await prisma.project.findUnique({ where: { id: projectId }, select: { timezone: true } }))?.timezone ?? 'UTC';
}
