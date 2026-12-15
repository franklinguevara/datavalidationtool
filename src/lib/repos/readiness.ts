import 'server-only';
import { prisma } from '@/lib/db';
import { DEFAULT_WORKDAYS } from '@/lib/flows/calendar';
import { DEFAULT_READINESS_YAML, evaluateReadiness, parseReadiness, readinessWarnings, type ReadinessConfig } from '@/lib/flows/readiness';
import type { FlowDefinition } from '@/lib/flows/types';
import { ServiceError } from '@/lib/projects/errors';
import { OPEN_TRIAGE_STATUSES } from '@/lib/validation/flow';
import { audit, type AuditCtx } from './audit';
import type { ProjectScope } from './scope';

/**
 * Readiness (SPEC_FLOW_HEALTH §6.2) and the business calendar (§5). Callers check `flow:read` to view,
 * `flow:edit` to change the criteria or calendar, `readiness:export` to export. Changes and exports are audited.
 */

/** The project's criteria: its own YAML, else the default. A stored YAML that no longer parses falls back too. */
export async function readinessConfig(projectId: string): Promise<{ yaml: string; isDefault: boolean; config: ReadinessConfig }> {
  const p = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { readinessYaml: true } });
  const own = p.readinessYaml ? parseReadiness(p.readinessYaml) : null;
  if (own?.ok) return { yaml: p.readinessYaml!, isDefault: false, config: own.config };
  const def = parseReadiness(DEFAULT_READINESS_YAML);
  if (!def.ok) throw new Error('The default readiness criteria do not parse');
  return { yaml: DEFAULT_READINESS_YAML, isDefault: true, config: def.config };
}

/** `PUT /api/projects/:id/readiness`: null restores the default. Audited `readiness.configUpdated`. */
export async function updateReadinessConfig(scope: ProjectScope, yaml: string | null, by: AuditCtx) {
  let config: ReadinessConfig | null = null;
  if (yaml !== null) {
    const r = parseReadiness(yaml);
    if (!r.ok) throw new ServiceError(400, 'INVALID_READINESS', r.errors.map((e) => (e.line ? `Line ${e.line}: ${e.message}` : e.message)).join('; '));
    config = r.config;
  }
  await prisma.$transaction(async (tx) => {
    await tx.project.update({ where: { id: scope.projectId }, data: { readinessYaml: yaml } });
    await audit(tx, {
      ...by,
      action: 'readiness.configUpdated',
      buId: scope.buId,
      target: { type: 'project', id: scope.projectId, label: scope.projectName },
      details: config ? { windowDays: config.windowDays, criteria: config.criteria, by: config.by } : { default: true },
    });
  });
  return readinessConfig(scope.projectId);
}

/** Readiness of one flow (the first by name when not given), at `now`. */
export async function getReadiness(projectId: string, flow: string | undefined, now: Date, timezone: string) {
  const flows = await prisma.flowDefinition.findMany({ where: { projectId }, orderBy: { name: 'asc' }, select: { name: true, parsed: true } });
  const choices = flows.map((f) => ({ name: f.name, label: (f.parsed as unknown as FlowDefinition).label ?? f.name }));
  const current = flows.find((f) => f.name === flow) ?? flows[0];
  const cfg = await readinessConfig(projectId);
  if (!current) return { flows: choices, flow: null, ...cfg, warnings: [] as string[], result: null };
  const def = current.parsed as unknown as FlowDefinition;
  const windowStart = new Date(now.getTime() - cfg.config.windowDays * 86_400_000);

  // Orders that count: open now, ended in the window, or with an open triage item.
  const orders = await prisma.flowInstance.findMany({
    where: { projectId, flowName: current.name, OR: [{ closedAt: null }, { closedAt: { gte: windowStart } }, { triage: { status: { in: [...OPEN_TRIAGE_STATUSES] } } }] },
    select: { id: true, flowKey: true, status: true, tier: true, startedAt: true, closedAt: true, attributes: true, triage: { select: { status: true, dueAt: true } } },
    orderBy: [{ startedAt: 'asc' }, { flowKey: 'asc' }],
  });
  const transitions = await prisma.flowTransition.findMany({
    where: { instanceId: { in: orders.map((o) => o.id) } },
    select: { instanceId: true, at: true, toStatus: true, toTier: true },
  });
  const result = evaluateReadiness({
    config: cfg.config,
    orders: orders.map((o) => ({ ...o, attributes: (o.attributes as Record<string, unknown> | null) ?? null })),
    transitions,
    now,
    timezone,
  });
  return {
    flows: choices,
    flow: { name: current.name, label: def.label ?? current.name, attributes: def.keyMap.attributes ?? [] },
    ...cfg,
    warnings: readinessWarnings(cfg.config, def.keyMap.attributes ?? []),
    result,
  };
}
export type ReadinessView = Awaited<ReturnType<typeof getReadiness>>;

/** Records a readiness export (`readiness.exported`), with what it showed. */
export async function auditReadinessExport(scope: ProjectScope, view: ReadinessView, format: 'csv' | 'pdf', by: AuditCtx) {
  await prisma.$transaction(async (tx) => {
    await audit(tx, {
      ...by,
      action: 'readiness.exported',
      buId: scope.buId,
      target: { type: 'project', id: scope.projectId, label: scope.projectName },
      details: {
        format,
        flow: view.flow?.name ?? null,
        pass: view.result?.pass ?? null,
        windowDays: view.config.windowDays,
        groups: view.result?.groups.map((g) => ({ label: g.label, pass: g.pass })).slice(0, 50) ?? [],
      },
    });
  });
}

// ── business calendar ────────────────────────────────────────────────────────

export async function getBusinessCalendar(projectId: string) {
  const p = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { timezone: true, triageDelayed: true, businessCalendar: true } });
  const c = p.businessCalendar;
  return {
    workdays: c ? (c.workdays as number[]) : [...DEFAULT_WORKDAYS],
    holidays: c ? (c.holidays as string[]) : [],
    timezone: c?.timezone ?? p.timezone,
    triageDelayed: p.triageDelayed,
    isDefault: !c,
  };
}

/**
 * `PUT /api/projects/:id/business-calendar`. New due dates use it; open items keep the due date they were given.
 * Audited `businessCalendar.updated`.
 */
export async function updateBusinessCalendar(scope: ProjectScope, input: { workdays: number[]; holidays: string[]; timezone: string; triageDelayed?: boolean }, by: AuditCtx) {
  await prisma.$transaction(async (tx) => {
    const data = { workdays: input.workdays, holidays: input.holidays, timezone: input.timezone };
    await tx.businessCalendar.upsert({ where: { projectId: scope.projectId }, create: { projectId: scope.projectId, ...data }, update: data });
    if (input.triageDelayed !== undefined) await tx.project.update({ where: { id: scope.projectId }, data: { triageDelayed: input.triageDelayed } });
    await audit(tx, {
      ...by,
      action: 'businessCalendar.updated',
      buId: scope.buId,
      target: { type: 'project', id: scope.projectId, label: scope.projectName },
      details: { workdays: input.workdays, holidays: input.holidays.length, timezone: input.timezone, ...(input.triageDelayed !== undefined ? { triageDelayed: input.triageDelayed } : {}) },
    });
  });
  return getBusinessCalendar(scope.projectId);
}

/** The business unit's display name, for the export header. */
export async function buName(buId: string): Promise<string> {
  return (await prisma.businessUnit.findUniqueOrThrow({ where: { id: buId }, select: { name: true } })).name;
}
