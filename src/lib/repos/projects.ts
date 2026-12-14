import 'server-only';
import type { Prisma } from '@/generated/prisma/client';
import { decrypt, encrypt } from '@/lib/crypto';
import { sanitize } from '@/lib/connectors/errors';
import { DEFAULT_PORTS } from '@/lib/connectors/types';
import { prisma } from '@/lib/db';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { PROJECT_FORM_CHECKS } from './monitor-migration';
import { logger } from '@/lib/logger';
import { audit, diff, type AuditCtx } from './audit';
import { describeSchedule, nextRunTimes, toCronExpressions, type ScheduleConfig } from '@/lib/schedule';
import type { PairedCheck } from '@/lib/sql-parser';
import type { ConnectionInput } from '@/lib/validation/connection';
import type { DefectTierFilter, ProjectCreateInput, ProjectPatchInput, SqlFileInput } from '@/lib/validation/project';
import { effectiveTier, type RuleTier } from '@/lib/rules/tiers';
import { readTierCounts } from '@/lib/runs/tier-counts';
import type { ParseSummary } from '@/lib/api-types';
import { toConnectionDto } from '@/lib/projects/dto';
import { notFound, ServiceError } from '@/lib/projects/errors';
import { pairStoredFiles, type StoredPairing } from '@/lib/projects/pairing';

type Role = 'SOURCE' | 'TARGET';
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
/** `role` null = a workspace connection (D-121): its label is the input's label. */
export function connectionData(input: ConnectionInput, role: Role | null, lastTest: LastTest, existing: ExistingSecrets = {}) {
  const knownSecrets = [...secretsOfInput(input), ...storedSecrets(existing)];
  const sf = input.engine === 'SNOWFLAKE';
  const ssh = !sf && input.connectionType === 'SSH_TUNNEL' ? input.ssh : null;
  return {
    label: input.label?.trim() || (role === 'SOURCE' ? 'Source database' : role === 'TARGET' ? 'Target database' : 'Database'),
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

function checkRows(projectId: string, checks: PairedCheck[], previouslyDisabled: Map<string, boolean> = new Map()) {
  return checks.map((c) => ({
    projectId,
    name: c.name,
    description: c.description,
    sourceSql: c.sourceSql,
    targetSql: c.targetSql,
    keyColumns: c.keyColumns,
    ignoreColumns: c.ignoreColumns,
    tolerance: c.tolerance,
    caseInsensitive: c.caseInsensitive,
    trim: c.trim,
    // A check toggled in the UI keeps its state across re-uploads (docs/decisions.md D-031).
    disabled: previouslyDisabled.get(c.name) ?? c.disabled,
    sortOrder: c.sortOrder,
  }));
}

/** Raises 400 with line-numbered details when a file does not parse. */
function assertParses(p: StoredPairing, sides: Role[] = ['SOURCE', 'TARGET']): void {
  const details = [
    ...(sides.includes('SOURCE') ? p.source.errors.map((e) => ({ side: 'SOURCE', ...e })) : []),
    ...(sides.includes('TARGET') && p.target ? p.target.errors.map((e) => ({ side: 'TARGET', ...e })) : []),
  ];
  if (details.length) throw new ServiceError(400, 'SQL_PARSE_ERRORS', 'The queries file has errors', details);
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

function scheduleColumns(schedule: ScheduleConfig) {
  return {
    scheduleType: schedule.type,
    scheduleConfig: schedule as unknown as Prisma.InputJsonValue,
    cronExpressions: toCronExpressions(schedule),
  };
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
const roleLabel = (role: Role) => (role === 'SOURCE' ? 'source' : 'target');

export async function createProject(input: ProjectCreateInput, buId: string, by: AuditCtx): Promise<{ id: string }> {
  const pairing = pairStoredFiles(input.source.sqlFile?.content, input.target.sqlFile?.content);
  assertParses(pairing);
  if (pairing.pairing.errors.length) {
    throw new ServiceError(400, 'PAIRING_ERRORS', 'Source and target checks do not pair', pairing.pairing.errors);
  }
  const now = new Date();
  try {
    const project = await prisma.$transaction(async (tx) => {
      const p = await tx.project.create({
        data: {
          buId,
          name: input.name,
          description: input.description || null,
          timezone: input.timezone,
          ...scheduleColumns(input.schedule),
        },
        select: { id: true },
      });
      const connections: Record<string, unknown> = {};
      for (const [role, side] of [
        ['SOURCE', input.source],
        ['TARGET', input.target],
      ] as const) {
        const data = connectionData(side.connection, role, side.lastTest);
        connections[roleLabel(role)] = { label: data.label, engine: data.engine, host: data.host, database: data.database };
        await tx.connection.create({
          data: {
            projectId: p.id,
            role,
            ...data,
            sqlFileName: side.sqlFile?.fileName ?? null,
            sqlFileContent: side.sqlFile?.content ?? null,
            sqlUploadedAt: side.sqlFile ? now : null,
          },
        });
      }
      await tx.check.createMany({ data: checkRows(p.id, pairing.pairing.checks) });
      await audit(tx, {
        ...by,
        action: 'project.created',
        buId,
        target: { type: 'project', id: p.id, label: input.name },
        details: {
          timezone: input.timezone,
          schedule: describeSchedule(input.schedule, input.timezone),
          checks: pairing.pairing.checks.length,
          connections,
        } as Prisma.InputJsonValue,
      });
      return p;
    });
    await syncSchedulesSafely(project.id);
    return project;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ServiceError(409, 'NAME_TAKEN', `A project named "${input.name}" already exists`);
    throw e;
  }
}

/**
 * PATCH a project. Name, description and enabled changes are `project.updated`; schedule and
 * timezone changes are `schedule.updated`; each with a field-level diff, and only when something changed.
 */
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
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
          ...(input.schedule ? scheduleColumns(input.schedule) : {}),
        },
      });
      const target = { type: 'project', id, label: after.name };
      const general = diff(
        { name: before.name, description: before.description, enabled: before.enabled },
        { name: after.name, description: after.description, enabled: after.enabled },
      );
      if (Object.keys(general).length) await audit(tx, { ...by, action: 'project.updated', buId: before.buId, target, details: general as Prisma.InputJsonValue });
      const sched = diff(
        { schedule: describeSchedule(before.scheduleConfig as unknown as ScheduleConfig, before.timezone), timezone: before.timezone },
        { schedule: describeSchedule(after.scheduleConfig as unknown as ScheduleConfig, after.timezone), timezone: after.timezone },
      );
      if (Object.keys(sched).length) await audit(tx, { ...by, action: 'schedule.updated', buId: before.buId, target, details: sched as Prisma.InputJsonValue });
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ServiceError(409, 'NAME_TAKEN', `A project named "${input.name}" already exists`);
    throw e;
  }
  await syncSchedulesSafely(id);
}

export async function deleteProject(id: string, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const p = await tx.project.findUnique({ where: { id }, select: { name: true, buId: true, _count: { select: { runs: true } } } });
    if (!p) throw notFound();
    await tx.project.delete({ where: { id } });
    await audit(tx, { ...by, action: 'project.deleted', buId: p.buId, target: { type: 'project', id, label: p.name }, details: { runs: p._count.runs } });
  });
  await syncSchedulesSafely(id); // no project → its schedules are removed
}

/** PUT /api/projects/:id/connections/:role — blank secrets keep the stored values. Secrets appear in the audit only as "changed". */
export async function updateConnection(projectId: string, role: Role, input: ConnectionInput, lastTest: LastTest, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.connection.findUnique({ where: { projectId_role: { projectId, role } }, include: { project: { select: { name: true, buId: true } } } });
    if (!existing) throw notFound('Connection');
    const data = connectionData(input, role, lastTest, existing);
    await tx.connection.update({ where: { id: existing.id }, data });
    const changes = diff(pick(existing, AUDITED_CONNECTION_COLUMNS), pick(data, AUDITED_CONNECTION_COLUMNS), SECRET_COLUMNS);
    await audit(tx, {
      ...by,
      action: 'connection.updated',
      buId: existing.project.buId,
      target: { type: 'connection', id: existing.id, label: `${existing.project.name} / ${roleLabel(role)}` },
      details: { role: roleLabel(role), changes } as Prisma.InputJsonValue,
    });
  });
}

/**
 * Upload (or, for the target, clear) a queries file → parse → re-pair → replace the checks.
 * A file that does not parse is rejected; pairing errors are saved and shown (the project cannot
 * run until they are fixed, SPEC §5.3), so files can be updated one side at a time.
 */
export async function uploadSql(projectId: string, role: Role, file: SqlFileInput | null, by: AuditCtx) {
  if (role === 'SOURCE' && !file) throw new ServiceError(400, 'VALIDATION_ERROR', 'The source queries file is required');
  const conns = await prisma.connection.findMany({ where: { projectId }, include: { project: { select: { name: true, buId: true } } } });
  const me = conns.find((c) => c.role === role);
  const other = conns.find((c) => c.role !== role);
  if (!me || !other) throw notFound('Connection');

  const sourceContent = role === 'SOURCE' ? file!.content : other.sqlFileContent;
  const targetContent = role === 'TARGET' ? (file?.content ?? null) : other.sqlFileContent;
  const p = pairStoredFiles(sourceContent, targetContent);
  assertParses(p, [role]);

  await prisma.$transaction(async (tx) => {
    await tx.connection.update({
      where: { id: me.id },
      data: { sqlFileName: file?.fileName ?? null, sqlFileContent: file?.content ?? null, sqlUploadedAt: new Date() },
    });
    // Runs are blocked until the files pair; keep the last good checks (and their toggles) meanwhile (D-031).
    if (!p.pairing.errors.length) {
      const previous = await tx.check.findMany({ where: { projectId, ...PROJECT_FORM_CHECKS }, select: { name: true, disabled: true } });
      const previouslyDisabled = new Map(previous.map((c) => [c.name, c.disabled]));
      await tx.check.deleteMany({ where: { projectId, ...PROJECT_FORM_CHECKS } });
      await tx.check.createMany({ data: checkRows(projectId, p.pairing.checks, previouslyDisabled) });
    }
    await audit(tx, {
      ...by,
      action: 'checks.fileUploaded',
      buId: me.project.buId,
      target: { type: 'project', id: projectId, label: me.project.name },
      details: {
        role: roleLabel(role),
        fileName: file?.fileName ?? null,
        previousFileName: me.sqlFileName,
        checks: p.pairing.errors.length ? null : p.pairing.checks.length,
        pairingErrors: p.pairing.errors.length,
      },
    });
  });
  return parseSummary(p);
}

export async function setCheckDisabled(projectId: string, checkId: string, disabled: boolean, by: AuditCtx): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const check = await tx.check.findFirst({ where: { id: checkId, projectId, ...PROJECT_FORM_CHECKS }, include: { project: { select: { name: true, buId: true } } } });
    if (!check) throw notFound('Check');
    if (check.disabled === disabled) return;
    await tx.check.update({ where: { id: checkId }, data: { disabled } });
    await audit(tx, {
      ...by,
      action: 'check.toggled',
      buId: check.project.buId,
      target: { type: 'check', id: checkId, label: `${check.project.name} / ${check.name}` },
      details: { disabled: { before: !disabled, after: disabled } },
    });
  });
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

function scheduleInfo(p: { enabled: boolean; scheduleConfig: unknown; scheduleType: string; cronExpressions: string[]; timezone: string }, count: number) {
  const config = (p.scheduleConfig as ScheduleConfig | null) ?? { type: 'MANUAL' };
  const summary = describeSchedule(config, p.timezone);
  let next: string[] = [];
  if (p.enabled && p.cronExpressions.length) {
    try {
      next = nextRunTimes(p.cronExpressions, p.timezone, count).map((d) => d.toISOString());
    } catch {
      next = [];
    }
  }
  return { config, summary, nextRuns: next };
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
      connections: { select: { role: true, label: true, engine: true } },
      runs: { where: { deletedAt: null }, orderBy: { startedAt: 'desc' }, take: 1, select: { id: true, status: true, startedAt: true } },
    },
  });
  return projects.map((p) => {
    const s = scheduleInfo(p, 1);
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      enabled: p.enabled,
      timezone: p.timezone,
      source: p.connections.find((c) => c.role === 'SOURCE') ?? null,
      target: p.connections.find((c) => c.role === 'TARGET') ?? null,
      scheduleSummary: s.summary,
      nextRun: s.nextRuns[0] ?? null,
      lastRun: p.runs[0] ? { ...p.runs[0], startedAt: p.runs[0].startedAt.toISOString() } : null,
    };
  });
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

export async function getProjectDetail(id: string) {
  const p = await prisma.project.findUnique({
    where: { id },
    include: { connections: true, checks: { where: PROJECT_FORM_CHECKS, orderBy: { sortOrder: 'asc' } }, bu: { select: { id: true, slug: true, name: true } } },
  });
  if (!p) return null;
  const source = p.connections.find((c) => c.role === 'SOURCE');
  const target = p.connections.find((c) => c.role === 'TARGET');
  const pairing = pairStoredFiles(source?.sqlFileContent, target?.sqlFileContent);

  const lastRun = await prisma.run.findFirst({
    where: { projectId: id, status: { not: 'SKIPPED' }, deletedAt: null },
    orderBy: { startedAt: 'desc' },
    include: { results: { select: { checkName: true, status: true } } },
  });
  const lastStatus = new Map(lastRun?.results.map((r) => [r.checkName, r.status]) ?? []);
  const running = await prisma.run.findFirst({ where: { projectId: id, status: 'RUNNING', deletedAt: null }, select: { id: true } });
  const s = scheduleInfo(p, 5);

  return {
    id: p.id,
    bu: p.bu,
    name: p.name,
    description: p.description,
    enabled: p.enabled,
    timezone: p.timezone,
    schedule: s.config,
    scheduleSummary: s.summary,
    nextRuns: s.nextRuns,
    connections: {
      SOURCE: source ? toConnectionDto({ ...source, role: 'SOURCE' }) : null,
      TARGET: target ? toConnectionDto({ ...target, role: 'TARGET' }) : null,
    },
    checks: p.checks.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      sourceSql: c.sourceSql,
      targetSql: c.targetSql,
      keyColumns: c.keyColumns,
      ignoreColumns: c.ignoreColumns,
      tolerance: c.tolerance.toString(),
      caseInsensitive: c.caseInsensitive,
      trim: c.trim,
      disabled: c.disabled,
      lastStatus: lastStatus.get(c.name) ?? null,
    })),
    parse: parseSummary(pairing),
    runningRunId: running?.id ?? null,
  };
}
export type ProjectDetail = NonNullable<Awaited<ReturnType<typeof getProjectDetail>>>;

/**
 * Read-only project overview for Report Readers (P2 §1.3 note, C8): checks without SQL and the
 * connection summary (label, engine, host, database) only.
 */
export function readerProjectView(p: ProjectDetail) {
  const summary = (c: ProjectDetail['connections']['SOURCE']) =>
    c ? { label: c.label, engine: c.engine, host: c.host, database: c.database } : null;
  return {
    ...p,
    connections: { SOURCE: summary(p.connections.SOURCE), TARGET: summary(p.connections.TARGET) },
    checks: p.checks.map((c) => ({ ...c, sourceSql: null, targetSql: null })),
  };
}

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
        ruleName: true,
        _count: { select: { comments: { where: { deletedAt: null } } } },
      },
    }),
  ]);
  const acceptors = new Map(
    (await prisma.user.findMany({ where: { id: { in: [...new Set(defects.map((d) => d.acceptedById).filter((x): x is string => Boolean(x)))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]),
  );
  return {
    page,
    pageSize,
    total,
    defects: defects.map(({ _count, acceptedById, acceptedAt, tier, ...d }) => ({
      ...d,
      tier: storedTier(tier),
      /** ACCEPTED counts as EXPECTED; null = not classified. */
      effectiveTier: effectiveTier({ tier: storedTier(tier), status: d.status }),
      acceptedBy: d.acceptedByRuleId ? 'Acceptance rule' : acceptedById ? (acceptors.get(acceptedById) ?? 'Deleted user') : null,
      acceptedAt: acceptedAt?.toISOString() ?? null,
      comments: _count.comments,
    })),
  };
}

/** Saved connection row (with encrypted secrets) for "Test connection" with blank-keeps-stored secrets. */
export function storedConnection(projectId: string, role: 'SOURCE' | 'TARGET') {
  return prisma.connection.findUnique({ where: { projectId_role: { projectId, role } } });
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
