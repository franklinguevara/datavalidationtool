import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { purgeExpiredFlowInstances } from '@/lib/jobs/maintenance';
import { evaluateFlow, type KeyMapRow, type StageRow } from '@/lib/flows/engine';
import { parseFlow } from '@/lib/flows/parse';
import type { FlowDefinition } from '@/lib/flows/types';
import { getFlowBoard, getFlowInstance } from '@/lib/repos/flow-board';
import { createFlowDefinition, deleteFlowDefinition } from '@/lib/repos/flows';
import { changeProjectType } from '@/lib/repos/projects';
import { boardQuerySchema } from '@/lib/validation/flow';
import { projectScope } from '@/lib/repos/scope';
import { createMonitorRun } from '@/lib/runs/create-monitor-run';
import { executeRun } from '@/lib/runs/execute-run';
import { loadPriorInstances, persistFlowEvaluation } from '@/lib/runs/flow-persist';
import { FIXTURES, readFixture } from './helpers';
import { createUser } from './personas';
import { addConnection, addMonitor, buildWorkspace, type Workspace } from './workspace-builder';

/**
 * Flow monitors end to end (SPEC_FLOW_HEALTH §12 integration, BUILD_PLAN FH3 checkpoint): the synthetic
 * Ascend-, Vertrax- and SmartDrops-like fixtures (fixtures/flows) run hour by hour on a fake clock, and every
 * instance must match fixtures/flows/expected.json after every run.
 */
const tag = randomUUID().slice(0, 8);
const T0 = Date.UTC(2026, 11, 1, 0, 0);
const at = (hours: number) => new Date(T0 + hours * 3_600_000);
const EXPECTED = JSON.parse(readFixture('fixtures/flows/expected.json')) as {
  runs: { hour: number; unmapped: number; instances: Record<string, string> }[];
  transitions: Record<string, string[]>;
};

let buId = '';
let user = '';
let ws: Workspace;
let bridgeId = '';
let flowId = '';
let monitorId = '';
const by = () => ({ actor: { label: 'flows test', userId: user }, request: null });

async function runAt(hour: number): Promise<string> {
  const created = await createMonitorRun(monitorId, { trigger: 'MANUAL', onBusy: 'reject', at: at(hour) });
  if (created.status !== 'RUNNING') throw new Error(`run not started: ${JSON.stringify(created)}`);
  await executeRun(created.runId);
  return created.runId;
}

async function states(): Promise<Record<string, string>> {
  const rows = await prisma.flowInstance.findMany({ where: { monitorId }, orderBy: { flowKey: 'asc' } });
  return Object.fromEntries(rows.map((r) => [r.flowKey, `${r.status}/${r.tier}/${r.closedAt ? 'closed' : 'open'}`]));
}

beforeAll(async () => {
  // `npm run dvt:demo-live` adds orders to these fixtures; the expectations here are for the fixtures alone.
  const fx = new pg.Client({ host: FIXTURES.sourcePg.host, port: FIXTURES.sourcePg.port, database: FIXTURES.sourcePg.database, user: FIXTURES.sourcePg.username, password: FIXTURES.sourcePg.password });
  await fx.connect();
  try {
    const live = Number((await fx.query("SELECT count(*) FROM flow_smartdrops.orders WHERE smartdrops_order_id LIKE 'L%'")).rows[0].count);
    if (live) throw new Error(`The flow fixtures hold ${live} live demo orders: run npm run dvt:demo-live -- --reset first`);
  } finally {
    await fx.end();
  }
  buId = (await prisma.businessUnit.create({ data: { name: `Flows ${tag}`, slug: `flows-${tag}` } })).id;
  user = await createUser(`Flows Maintainer ${tag}`);
  await prisma.buMembership.create({ data: { buId, userId: user, role: 'MAINTAINER' } });
  ws = await buildWorkspace(user, {
    buId,
    name: `Fuel orders ${tag}`,
    source: { connection: FIXTURES.sourcePg, label: 'Ascend' },
    target: { connection: FIXTURES.targetPg, label: 'Vertrax' },
    sourceFile: { fileName: 'ascend_checks.sql', content: readFixture('fixtures/flows/ascend_checks.sql') },
    targetFile: { fileName: 'vertrax_checks.sql', content: readFixture('fixtures/flows/vertrax_checks.sql') },
    rulesYaml: readFixture('fixtures/flows/rules.yaml'),
    monitor: false,
  });
  // Project type is set at creation in FH4's UI; until then, directly.
  await prisma.project.update({ where: { id: ws.projectId }, data: { type: 'PARALLEL_ENVIRONMENT' } });
  bridgeId = await addConnection(user, ws.projectId, 'SmartDrops', FIXTURES.sourcePg);
  flowId = (await createFlowDefinition((await projectScope(ws.projectId))!, { yaml: readFixture('fixtures/flows/flow.yaml') }, by())).id;
}, 120_000);

afterAll(async () => {
  if (ws) {
    await prisma.flowInstance.deleteMany({ where: { projectId: ws.projectId } });
    await prisma.run.deleteMany({ where: { projectId: ws.projectId } });
    await prisma.monitor.deleteMany({ where: { projectId: ws.projectId } });
    await prisma.project.delete({ where: { id: ws.projectId } });
  }
  await stopBoss();
});

describe('flow monitor setup (FH §1, §2.3)', () => {
  it('validates the bridge and the flow’s checks, then saves', async () => {
    const body = { name: 'Fuel orders', sourceConnectionId: ws.sourceConnectionId, targetConnectionId: ws.targetConnectionId, querySetId: ws.querySetId, ruleSetId: ws.ruleSetId, flowDefinitionId: flowId };
    const { POST } = await import('@/app/api/projects/[id]/monitors/route');
    const { as } = await import('./personas');
    const post = (b: unknown) =>
      POST(new Request('http://dvt.test/api', { method: 'POST', headers: as(user, { 'Content-Type': 'application/json' }), body: JSON.stringify({ timezone: 'UTC', ...(b as object) }) }), { params: Promise.resolve({ id: ws.projectId }) });
    const noBridge = await post(body);
    expect(noBridge.status).toBe(400);
    expect((await noBridge.json()).error.message).toBe('The flow’s key map runs on the bridge connection: choose one');
    const partial = await post({ ...body, bridgeConnectionId: bridgeId, checkSelection: ['order_key_map', 'orders'] });
    expect((await partial.json()).error.message).toBe('The flow uses check "dispatch_assignments", which this monitor does not run');
    monitorId = await addMonitor(user, ws.projectId, { ...body, bridgeConnectionId: bridgeId });
    const m = await prisma.monitor.findUniqueOrThrow({ where: { id: monitorId } });
    expect(m).toMatchObject({ bridgeConnectionId: bridgeId, flowDefinitionId: flowId });
  });
});

describe('fake clock, hour by hour (fixtures/flows/expected.json)', () => {
  const runIds = new Map<number, string>();
  it.each(EXPECTED.runs.map((r) => [r.hour, r] as const))('after the run at %sh every instance is as expected', async (hour, exp) => {
    const runId = await runAt(hour);
    runIds.set(hour, runId);
    const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
    expect(run.statusReason).toBeNull();
    expect(run.windowStart).toEqual(at(hour - 72));
    expect(run.windowEnd).toEqual(at(hour));
    expect(await states()).toEqual(exp.instances);
    expect((run.flowSummary as { unmapped: number }).unmapped).toBe(exp.unmapped);
  }, 120_000);

  it('transitions carry the reasons in expected.json, at the fake clock time', async () => {
    for (const [key, expected] of Object.entries(EXPECTED.transitions)) {
      const inst = await prisma.flowInstance.findFirstOrThrow({ where: { monitorId, flowKey: key }, include: { transitions: { orderBy: { at: 'asc' } } } });
      expect(inst.transitions.map((t) => `${t.fromStatus ?? 'First seen'} → ${t.toStatus}: ${t.reason}`), key).toEqual(expected);
    }
    const k8 = await prisma.flowInstance.findFirstOrThrow({ where: { monitorId, flowKey: 'K8' }, include: { transitions: true } });
    expect(k8.reopenedAt).toEqual(at(52));
    expect(k8.transitions.find((t) => t.toStatus === 'BROKEN')!.at).toEqual(at(52));
    // Every instance has at least one transition, and every closed instance a closing reason.
    const all = await prisma.flowInstance.findMany({ where: { monitorId }, include: { transitions: true } });
    for (const i of all) expect(i.transitions.length, i.flowKey).toBeGreaterThan(0);
  });

  it('status changes of known instances are audited (system actor), in their transaction', async () => {
    const events = await prisma.auditEvent.findMany({ where: { action: 'flowInstance.statusChanged', buId } });
    const k8 = await prisma.flowInstance.findFirstOrThrow({ where: { monitorId, flowKey: 'K8' } });
    expect(events.find((e) => e.targetId === k8.id)).toMatchObject({ actorType: 'SYSTEM', details: expect.objectContaining({ fromStatus: 'COMPLETED', toStatus: 'BROKEN', reopened: true, closed: true }) });
    expect(JSON.stringify(events.map((e) => e.details))).not.toMatch(/net_gallons|\b800\b|\b750\b/); // no data values in audit (whole numbers: run ids may contain the digits)
  });

  it('stage events, value tiers through the map transform, run stats and unmapped rows', async () => {
    const k1 = await prisma.flowInstance.findFirstOrThrow({ where: { monitorId, flowKey: 'K1' }, include: { stages: true } });
    expect(k1.stages.find((s) => s.stageId === 'order_created' && s.system === 'target')).toMatchObject({ state: 'DONE', worstValueTier: 'EXPECTED', firstAt: new Date(T0 + 10 * 60_000) });
    const k5 = await prisma.flowInstance.findFirstOrThrow({ where: { monitorId, flowKey: 'K5' }, include: { stages: true } });
    expect(k5.stages.find((s) => s.stageId === 'delivered' && s.system === 'source')).toMatchObject({ occurrences: 2, totals: { net_gallons: '1000' } });
    expect(k5.stages.find((s) => s.stageId === 'delivered' && s.system === 'target')!.problems).toEqual([
      { rule: 'Delivery count differs', tier: 'REVIEW', detail: 'Count 2 in Ascend vs 1 in Vertrax', facet: 'countDiffers', system: null },
      { rule: 'Delivered totals differ', tier: 'EXTREME', detail: 'Totals differ: net_gallons 1000 vs 600', facet: 'totalsDiffer', system: null },
    ]);
    // Orders compared keyed by flow key: K1's driver translated (Expected), K9's placeholder (Extreme).
    const orders = await prisma.checkResult.findFirstOrThrow({ where: { runId: runIds.get(12)!, checkName: 'orders' }, include: { defects: true } });
    expect(orders.defects.map((d) => [(d.key as { flow_key: string }).flow_key, d.column, d.tier, d.ruleName]).sort()).toEqual([
      ['K1', 'driver_id', 'EXPECTED', 'Driver translated'],
      ['K9', 'driver_id', 'EXTREME', 'Placeholder driver'],
    ]);
    // The key map and translation checks ran (one side), every flow check has a result.
    const names = (await prisma.checkResult.findMany({ where: { runId: runIds.get(12)! }, select: { checkName: true, status: true } })).map((c) => c.checkName).sort();
    expect(names).toEqual(['cancellations', 'completions', 'corrections', 'deliveries', 'dispatch_assignments', 'id_translation', 'order_key_map', 'orders']);
    const stat = await prisma.flowRunStat.findFirstOrThrow({ where: { runId: runIds.get(12)!, stageId: 'created_in_vertrax', system: 'target' } });
    expect(stat).toMatchObject({ done: 8, missing: 1 });
    const summary = (await prisma.run.findUniqueOrThrow({ where: { id: runIds.get(12)! } })).flowSummary as { unmappedRows: unknown[]; instances: number };
    expect(summary.unmappedRows).toEqual([{ system: 'target', stageId: 'delivered', id: 'V-ORPHAN', tier: 'REVIEW', rule: null }]);
    expect(summary.instances).toBe(9);
  });

  it('re-running at the same clock time changes nothing (FH §11)', async () => {
    const before = await states();
    const count = await prisma.flowTransition.count({ where: { instance: { monitorId } } });
    await runAt(80);
    expect(await states()).toEqual(before);
    expect(await prisma.flowTransition.count({ where: { instance: { monitorId } } })).toBe(count);
  }, 120_000);

  it('a monitor that tracks instances cannot be deleted (instances never disappear)', async () => {
    const { deleteMonitor } = await import('@/lib/repos/monitors');
    const scope = { ...(await projectScope(ws.projectId))!, monitorId, monitorName: 'Fuel orders' };
    await expect(deleteMonitor(scope as never, by())).rejects.toThrow(/tracks 17 flow instances/);
  });
});

describe('flow board and order page data (FH §7, §9)', () => {
  const q = (over: Record<string, unknown> = {}) => boardQuerySchema.parse({ view: 'all', ...over });
  const now = () => at(80);

  it('KPIs, funnel from the latest run, trend from the run summaries, work list worst first', async () => {
    const b = await getFlowBoard(ws.projectId, q(), now(), 'UTC');
    expect(b.flow).toMatchObject({ name: 'fuel_order', attributes: ['worked_in_vertrax', 'region'] });
    // At 80h everything has ended or timed out, except K12 (clean, delivery not due until 99h).
    expect(b.kpis).toMatchObject({ open: 1, healthy: 1, broken: 0, completed24h: 3, overdueTriage: 7 }); // K11, K13, K17 completed in the 80h run; all 7 triage items (K2, K3, K5, K7, K8, K9, K17) are past their one-business-day due date
    // The funnel counts the orders the latest run evaluated: at 80h (the rerun) only K12 is still open.
    const created = b.funnel!.stages.find((s) => s.stageId === 'created_in_vertrax')!;
    expect(created.source).toBeNull();
    expect(created.target).toEqual({ done: 1, pending: 0, missing: 0, waiting: 0, na: 0 });
    expect(b.funnel!.asOf).toBe(at(80).toISOString());
    const earlier = await getFlowBoard(ws.projectId, q(), at(54), 'UTC');
    expect(earlier.kpis).toMatchObject({ open: 1 }); // KPIs are the stored state, not a replay
    const dec1 = b.trend!.find((d) => d.day === '2026-12-01')!;
    expect(dec1.hasData).toBe(true);
    expect(dec1.counts.BROKEN).toBe(2); // the 12h run: K2 and K7
    expect(b.list!.total).toBe(17);
    // Closed newest first; every row carries its first problem from the stored, worst-first problems.
    const k2 = b.list!.rows.find((r) => r.flowKey === 'K2')!;
    expect(k2.firstProblem).toMatchObject({ tier: 'EXTREME' });
    const k1 = b.list!.rows.find((r) => r.flowKey === 'K1')!;
    expect(k1.firstProblem).toBeNull();
  });

  it('filters: status, tier, stage state, rule, search, attributes, dates; open view', async () => {
    const keys = async (over: Record<string, unknown>, at = now()) => (await getFlowBoard(ws.projectId, q(over), at, 'UTC')).list!.rows.map((r) => r.flowKey).sort();
    expect(await keys({ status: 'COMPLETED' })).toEqual(['K1', 'K10', 'K11', 'K13', 'K14', 'K15', 'K16', 'K17', 'K4', 'K6']);
    expect(await keys({ tier: 'EXPECTED' })).toEqual(['K1']);
    expect(await keys({ stage: 'created_in_vertrax', system: 'target', state: 'MISSING' })).toEqual(['K2']);
    expect(await keys({ rule: 'Delivered totals differ' })).toEqual(['K5', 'K8']);
    expect(await keys({ q: 'k9' })).toEqual(['K9']);
    expect(await keys({ view: 'open' })).toEqual(['K12']);
    expect(await keys({ from: '2026-12-05' })).toEqual([]);
    expect((await keys({ to: '2026-12-01' })).length).toBe(10); // K1–K9 and K14
    expect(await keys({ attrs: { worked_in_vertrax: 'true' } })).toEqual(['K15']);
    expect(await keys({ attrs: { worked_in_vertrax: 'nope' } })).toEqual([]);
  });

  it('the order page: events in flow order, due times, transitions newest first, value differences', async () => {
    const k5 = await prisma.flowInstance.findFirstOrThrow({ where: { monitorId, flowKey: 'K5' } });
    const o = await getFlowInstance(k5.id);
    expect(o.flow).toMatchObject({ name: 'fuel_order', label: 'Fuel order (fixture)', systems: { source: 'Ascend', target: 'Vertrax' } });
    expect(o.stages[0]!.stageId).toBe('order_created');
    expect(o.transitions[0]).toMatchObject({ toStatus: 'BROKEN' });
    expect(o.problems.map((p) => p.rule)).toContain('Delivered totals differ');
    const dispatched = o.stages.find((e) => e.stageId === 'dispatch_assigned' && e.system === 'target')!;
    expect(dispatched.dueAt).not.toBeNull();
    const k9 = await getFlowInstance((await prisma.flowInstance.findFirstOrThrow({ where: { monitorId, flowKey: 'K9' } })).id);
    expect(k9.differences.some((d) => d.tier === 'EXTREME' && d.stageId === 'order_created')).toBe(true);
    expect(k9.differences.every((d) => d.checkResultId)).toBe(true);
    expect(k9.differencesRun!.evaluatedAt).not.toBe(at(80).toISOString()); // K9 was last compared before it left the window
  });

  it('the project type cannot go back to migration validation while it has flows; changes are audited', async () => {
    await expect(changeProjectType(ws.projectId, 'MIGRATION_VALIDATION', by())).rejects.toThrow(/has 1 flow definition/);
    await expect(changeProjectType(ws.projectId, 'PARALLEL_ENVIRONMENT', by())).rejects.toThrow(/already has this type/);
    const other = await prisma.project.create({ data: { buId, name: `Type change ${tag}` } });
    await changeProjectType(other.id, 'PARALLEL_ENVIRONMENT', by());
    expect(await prisma.auditEvent.findFirst({ where: { action: 'projectType.changed', targetId: other.id } })).toMatchObject({ details: { from: 'MIGRATION_VALIDATION', to: 'PARALLEL_ENVIRONMENT' } });
    await prisma.project.delete({ where: { id: other.id } });
  });

  it('a flow that tracks orders or is used by a monitor cannot be deleted', async () => {
    const scope = { ...(await projectScope(ws.projectId))!, flowDefinitionId: flowId, flowName: 'fuel_order' };
    await expect(deleteFlowDefinition(scope, by())).rejects.toThrow(/Used by 1 monitor/);
  });
});

describe('a failed flow check leaves the instances as they were (D-139)', () => {
  it('a key map without its columns: run ERROR, nothing evaluated', async () => {
    const qs = await prisma.querySet.findUniqueOrThrow({ where: { id: ws.querySetId } });
    const broken = qs.sourceFile.replace('SELECT smartdrops_order_id AS flow_key,', 'SELECT smartdrops_order_id AS order_key,');
    await prisma.querySet.update({ where: { id: qs.id }, data: { sourceFile: broken } });
    await prisma.check.update({ where: { querySetId_name: { querySetId: qs.id, name: 'order_key_map' } }, data: { sourceSql: (await prisma.check.findFirstOrThrow({ where: { querySetId: qs.id, name: 'order_key_map' } })).sourceSql.replace('AS flow_key', 'AS order_key') } });
    try {
      const before = await states();
      const transitions = await prisma.flowTransition.count({ where: { instance: { monitorId } } });
      const runId = await runAt(81);
      const run = await prisma.run.findUniqueOrThrow({ where: { id: runId } });
      expect(run.status).toBe('ERROR');
      expect(run.statusReason).toMatch(/^Flow not evaluated: key map check "order_key_map" failed \(Key map check "order_key_map": no column "flow_key"/);
      expect(await states()).toEqual(before);
      expect(await prisma.flowTransition.count({ where: { instance: { monitorId } } })).toBe(transitions);
    } finally {
      await prisma.querySet.update({ where: { id: qs.id }, data: { sourceFile: qs.sourceFile } });
    }
  }, 120_000);
});

describe('triage and readiness (FH §6)', () => {
  const inst = (key: string) => prisma.flowInstance.findFirstOrThrow({ where: { monitorId, flowKey: key }, include: { triage: true } });
  async function patch(key: string, body: unknown, who = user) {
    const { PATCH } = await import('@/app/api/flow-instances/[id]/triage/route');
    const { as } = await import('./personas');
    const res = await PATCH(new Request('http://dvt.test/api', { method: 'PATCH', headers: as(who, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) }), { params: Promise.resolve({ id: (await inst(key)).id }) });
    return { status: res.status, body: await res.json() };
  }
  let reader = '';
  beforeAll(async () => {
    reader = await createUser(`Flows Reader ${tag}`);
    await prisma.buMembership.create({ data: { buId, userId: reader, role: 'READER' } });
    await prisma.projectAccess.create({ data: { projectId: ws.projectId, userId: reader } });
  });

  it('runs open triage for Broken and Diverged orders, due one business day later; healthy orders get none', async () => {
    const withTriage = (await prisma.flowInstance.findMany({ where: { monitorId, flowName: 'fuel_order', triage: { isNot: null } }, select: { flowKey: true } })).map((i) => i.flowKey).sort();
    expect(withTriage).toEqual(['K17', 'K2', 'K3', 'K5', 'K7', 'K8', 'K9']);
    expect((await inst('K2')).triage).toMatchObject({ status: 'OPEN', openedAt: at(1), dueAt: at(25) }); // Tue 01:00 → Wed 01:00
    expect((await inst('K17')).triage).toMatchObject({ status: 'OPEN', openedAt: at(52), dueAt: at(76) }); // Thu 04:00 → Fri 04:00
    const k3 = await inst('K3');
    const opened = await prisma.auditEvent.findFirst({ where: { action: 'flowInstance.statusChanged', targetId: k3.id, details: { path: ['triageOpened'], equals: true } } });
    expect(opened).not.toBeNull();
  });

  it('assign, investigate; owners must be able to work triage; Readers cannot edit; all audited', async () => {
    expect((await patch('K2', { ownerUserId: user })).status).toBe(200);
    const assigned = await prisma.auditEvent.findFirst({ where: { action: 'triage.assigned', targetId: (await inst('K2')).id } });
    expect(assigned?.details).toMatchObject({ to: user });
    const bad = await patch('K2', { ownerUserId: reader });
    expect(bad).toMatchObject({ status: 400, body: { error: { code: 'OWNER_NOT_ALLOWED' } } });
    expect((await patch('K2', { status: 'INVESTIGATING', causeCategory: 'integration', notes: 'Checking the SmartDrops feed' })).body).toMatchObject({ status: 'INVESTIGATING', causeCategory: 'integration' });
    const updated = await prisma.auditEvent.findFirst({ where: { action: 'triage.updated', targetId: (await inst('K2')).id } });
    expect(updated?.details).toMatchObject({ fromStatus: 'OPEN', toStatus: 'INVESTIGATING', cause: 'integration', notesChanged: true });
    expect(JSON.stringify(updated?.details)).not.toContain('SmartDrops feed'); // notes stay out of the audit log
    expect((await patch('K2', { status: 'FIX_IN_PROGRESS' }, reader)).status).toBe(403);
    expect((await patch('K1', { status: 'INVESTIGATING' })).body.error.code).toBe('NO_TRIAGE');
  });

  it('resolved only after a run shows the order fixed; closed items stay closed', async () => {
    expect((await patch('K3', { status: 'RESOLVED' })).body.error.code).toBe('NOT_RESOLVABLE'); // still Broken
    // K17: Broken at 52h, Healthy at 54h, Completed at 80h.
    const r = await patch('K17', { status: 'RESOLVED' });
    expect(r).toMatchObject({ status: 200, body: { status: 'RESOLVED' } });
    expect((await inst('K17')).triage).toMatchObject({ status: 'RESOLVED', resolvedByUserId: user });
    expect(await prisma.auditEvent.count({ where: { action: 'triage.resolved', targetId: (await inst('K17')).id } })).toBe(1);
    expect((await patch('K17', { status: 'OPEN' })).body.error.code).toBe('TRIAGE_CLOSED');
  });

  it('accepting is an analyst decision: problems Expected, status recomputed with a transition, value differences decided', async () => {
    expect((await patch('K5', { status: 'ACCEPTED' })).status).toBe(400); // reason required
    const r = await patch('K5', { status: 'ACCEPTED', reason: 'Split delivery posted late in Vertrax; agreed with operations' });
    expect(r).toMatchObject({ status: 200, body: { status: 'ACCEPTED', instance: { status: 'COMPLETED', tier: 'EXPECTED' } } });
    const k5 = await prisma.flowInstance.findFirstOrThrow({ where: { monitorId, flowKey: 'K5' }, include: { triage: true, transitions: { orderBy: { at: 'desc' }, take: 1 } } });
    expect(k5).toMatchObject({ status: 'COMPLETED', tier: 'EXPECTED' });
    expect(k5.transitions[0]).toMatchObject({ fromStatus: 'BROKEN', toStatus: 'COMPLETED', runId: null, reason: 'Accepted in triage: Split delivery posted late in Vertrax; agreed with operations' });
    expect(k5.triage!.acceptedProblems).toEqual(['progression:delivered:*:countDiffers:Delivery count differs', 'progression:delivered:*:totalsDiffer:Delivered totals differ'].sort().reverse());
    expect((k5.problems as { accepted?: boolean }[]).every((p) => p.accepted)).toBe(true);
    const audit = await prisma.auditEvent.findFirst({ where: { action: 'triage.accepted', targetId: k5.id } });
    expect(audit?.details).toMatchObject({ reason: 'Split delivery posted late in Vertrax; agreed with operations', instance: { fromStatus: 'BROKEN', toStatus: 'COMPLETED', problems: 2 } });

    // K9: the placeholder driver (Extreme value difference) becomes an Expected decision; the timeout stays Broken.
    const k9 = await patch('K9', { status: 'ACCEPTED', reason: 'Placeholder driver known for this test order' });
    expect(k9.body.instance).toMatchObject({ status: 'BROKEN', tier: 'EXTREME', decisions: 1 });
    const decision = await prisma.analystDecision.findFirstOrThrow({ where: { projectId: ws.projectId, checkName: 'orders', column: 'driver_id', toTier: 'EXPECTED' } });
    expect(decision.reason).toBe('Flow triage, order K9: Placeholder driver known for this test order');
    expect(await prisma.defect.findUniqueOrThrow({ where: { id: decision.defectId } })).toMatchObject({ status: 'ACCEPTED', tier: 'EXPECTED', rawTier: 'EXTREME' });
    expect(await prisma.auditEvent.count({ where: { action: 'defect.tierSet', details: { path: ['selection', 'flowTriage'], equals: (await inst('K9')).id } } })).toBe(1);
    const order = await getFlowInstance((await inst('K9')).id);
    expect(order.differences.find((d) => d.column === 'driver_id')!.tier).toBe('EXPECTED');
  });

  it('bulk: the open items a filter matches (a region), confirmed count, one audit event', async () => {
    const { POST } = await import('@/app/api/flow-instances/bulk-triage/route');
    const { as } = await import('./personas');
    const post = (body: unknown) => POST(new Request('http://dvt.test/api', { method: 'POST', headers: as(user, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) }));
    const filter = { view: 'all', attrs: { region: 'Alaska' } };
    const changed = await post({ projectId: ws.projectId, filter, set: { causeCategory: 'reference-data timing', ownerUserId: user }, expected: 3 });
    expect(changed.status).toBe(409); // K2 and K7 only
    const ok = await post({ projectId: ws.projectId, filter, set: { causeCategory: 'reference-data timing', ownerUserId: user }, expected: 2 });
    expect(await ok.json()).toEqual({ updated: 2 });
    expect((await inst('K7')).triage).toMatchObject({ ownerUserId: user, causeCategory: 'reference-data timing' });
    const ev = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'triage.updated', targetId: ws.projectId }, orderBy: { occurredAt: 'desc' } });
    expect(ev.details).toMatchObject({ bulk: true, count: 2, filter: { view: 'all', attrs: { region: 'Alaska' } } });
    const board = await getFlowBoard(ws.projectId, boardQuerySchema.parse({ view: 'all', triage: 'unassigned' }), at(80), 'UTC');
    expect(board.list!.rows.map((r) => r.flowKey).sort()).toEqual(['K3', 'K8']);
  });

  it('readiness per region from the criteria, at the engine clock; exports are audited', async () => {
    const { getReadiness, updateReadinessConfig } = await import('@/lib/repos/readiness');
    const scope = (await projectScope(ws.projectId))!;
    await expect(updateReadinessConfig(scope, 'readiness:\n  criteria: []\n', by())).rejects.toThrow(/criteria needs at least one item/);
    await updateReadinessConfig(scope, 'readiness:\n  window_days: 30\n  criteria:\n    - broken_open: 0\n    - extreme_open: 0\n    - review_overdue: 0\n    - completed_rate_pct: { gte: 98 }\n  by: [region]\n', by());
    expect(await prisma.auditEvent.count({ where: { action: 'readiness.configUpdated', targetId: ws.projectId } })).toBe(1);
    const v = await getReadiness(ws.projectId, undefined, at(80), 'UTC');
    const g = (label: string) => v.result!.groups.find((x) => x.label === label)!;
    expect(v.result!.groups.map((x) => x.label)).toEqual(['All orders', 'Alaska', 'Darwin', 'Puerto Rico', 'West Coast']);
    expect(g('Darwin')).toMatchObject({ orders: 4, pass: true }); // K10, K14, K16 completed; K17 fixed and resolved
    expect(g('Alaska').pass).toBe(false);
    expect(g('Alaska').criteria.find((c) => c.id === 'review_overdue')).toMatchObject({ value: 2, blocking: [{ flowKey: 'K2' }, { flowKey: 'K7' }] });
    expect(g('West Coast').criteria.find((c) => c.id === 'completed_rate_pct')).toMatchObject({ value: 80, pass: false, blocking: [{ flowKey: 'K8' }] }); // K4, K5 (accepted), K11, K15 of 5 ended (K8 Broken)
    expect(v.result!.pass).toBe(false);

    const { as } = await import('./personas');
    const csv = await (await import('@/app/api/projects/[id]/readiness/export.csv/route')).GET(new Request('http://dvt.test/api', { headers: as(reader) }), { params: Promise.resolve({ id: ws.projectId }) });
    expect(csv.status).toBe(200);
    const text = await csv.text();
    expect(text.split('\r\n')[0]).toBe('project,flow,generated_at,window_days,group,orders,criterion,criterion_label,value,limit,result,blocking_count,blocking_orders');
    expect(text).toContain(',Darwin,4,broken_open,Open Broken orders,0,0,pass,0,');
    const pdf = await (await import('@/app/api/projects/[id]/readiness/export.pdf/route')).GET(new Request('http://dvt.test/api', { headers: as(user) }), { params: Promise.resolve({ id: ws.projectId }) });
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    const exports = await prisma.auditEvent.findMany({ where: { action: 'readiness.exported', targetId: ws.projectId }, orderBy: { occurredAt: 'asc' } });
    expect(exports.map((e) => (e.details as { format: string }).format)).toEqual(['csv', 'pdf']);
  });

  it('a business calendar sets later due dates; a resolved item reopens when the order breaks again', async () => {
    const { updateBusinessCalendar } = await import('@/lib/repos/readiness');
    await updateBusinessCalendar((await projectScope(ws.projectId))!, { workdays: [1, 2, 3, 4, 5], holidays: ['2026-12-09'], timezone: 'UTC' }, by());
    expect(await prisma.auditEvent.count({ where: { action: 'businessCalendar.updated', targetId: ws.projectId } })).toBe(1);

    const r = parseFlow(readFixture('fixtures/flows/flow.yaml').replace('flow: fuel_order', 'flow: reopen'));
    if (!r.ok) throw new Error('flow');
    const flow = r.flow;
    const H = (h: number) => at(170 + h); // Tue 2026-12-08 02:00 + h
    const evaluate = async (h: number, keyMap: KeyMapRow[], rows: StageRow[]) => {
      const run = await prisma.run.create({ data: { projectId: ws.projectId, monitorId, trigger: 'MANUAL', status: 'RUNNING', rawStatus: 'RUNNING', startedAt: H(h), snapshot: {} } });
      const prior = await loadPriorInstances(monitorId, flow, H(h));
      await persistFlowEvaluation({ runId: run.id, projectId: ws.projectId, monitorId, buId, label: 'reopen', flow, flowVersion: 1, now: H(h), output: evaluateFlow({ flow, now: H(h), keyMap, rows, prior }), prior });
      return prisma.flowInstance.findFirstOrThrow({ where: { monitorId, flowName: 'reopen' }, include: { triage: true } });
    };
    const km = (targetId: string | null): KeyMapRow[] => [{ key: 'R1', sourceId: 'AR1', targetId, startedAt: H(0), attributes: { region: 'Darwin' } }];
    const created: StageRow[] = [
      { system: 'source', stageId: 'order_created', id: 'AR1', time: H(0) },
      { system: 'target', stageId: 'order_created', id: 'VR1', time: H(0) },
    ];
    const broken = await evaluate(1, km(null), created.slice(0, 1)); // not created in Vertrax
    expect(broken.status).toBe('BROKEN');
    expect(broken.triage).toMatchObject({ status: 'OPEN', dueAt: H(1 + 48) }); // Tue → Wed 9 Dec is a holiday → Thu
    await prisma.flowTriage.update({ where: { instanceId: broken.id }, data: { status: 'RESOLVED', resolvedAt: H(2) } });
    const healthy = await evaluate(2, km('VR1'), created);
    expect(healthy).toMatchObject({ status: 'HEALTHY', triage: { status: 'RESOLVED' } });
    const dispatched: StageRow[] = [...created, { system: 'source', stageId: 'dispatch_assigned', id: 'AR1', time: H(3) }];
    const again = await evaluate(30, km('VR1'), dispatched); // dispatch missing in Vertrax after 24h
    expect(again).toMatchObject({ status: 'BROKEN', triage: { status: 'OPEN', openedAt: H(30), resolvedAt: null } });
  });
});

describe('volume (FH §11: ~3,000 open orders)', () => {
  it('evaluates and persists 3,000 instances twice in well under 5 minutes', async () => {
    const r = parseFlow(readFixture('fixtures/flows/flow.yaml').replace('flow: fuel_order', 'flow: synthetic'));
    if (!r.ok) throw new Error('flow');
    const flow: FlowDefinition = r.flow;
    const run1 = await prisma.run.create({ data: { projectId: ws.projectId, monitorId, trigger: 'MANUAL', status: 'RUNNING', rawStatus: 'RUNNING', startedAt: at(100), snapshot: {} } });
    const run2 = await prisma.run.create({ data: { projectId: ws.projectId, monitorId, trigger: 'MANUAL', status: 'RUNNING', rawStatus: 'RUNNING', startedAt: at(101), snapshot: {} } });
    const N = 3000;
    const keyMap: KeyMapRow[] = Array.from({ length: N }, (_, i) => ({ key: `S${i}`, sourceId: `A${i}`, targetId: `V${i}`, startedAt: at(100 - (i % 70)), attributes: { worked_in_vertrax: 'false' } }));
    const rows: StageRow[] = keyMap.flatMap((k, i) => [
      { system: 'source', stageId: 'order_created', id: `A${i}`, time: k.startedAt },
      { system: 'target', stageId: 'order_created', id: `V${i}`, time: k.startedAt },
      ...(i % 3 === 0 ? [{ system: 'source' as const, stageId: 'dispatch_assigned', id: `A${i}`, time: k.startedAt }] : []),
    ]);
    const started = Date.now();
    const out1 = evaluateFlow({ flow, now: at(100), keyMap, rows });
    const s1 = await persistFlowEvaluation({ runId: run1.id, projectId: ws.projectId, monitorId, buId, label: 'volume', flow, flowVersion: 1, now: at(100), output: out1, prior: [] });
    const prior = await loadPriorInstances(monitorId, flow, at(101));
    const out2 = evaluateFlow({ flow, now: at(101), keyMap, rows, prior });
    const s2 = await persistFlowEvaluation({ runId: run2.id, projectId: ws.projectId, monitorId, buId, label: 'volume', flow, flowVersion: 1, now: at(101), output: out2, prior });
    const ms = Date.now() - started;
    expect(s1).toMatchObject({ instances: N, created: N, transitions: N });
    expect(s2.created).toBe(0);
    expect(prior).toHaveLength(N);
    expect(await prisma.flowStageEvent.count({ where: { instance: { monitorId, flowName: 'synthetic' } } })).toBe(N * flow.stages.length * 2);
    console.log(`3,000 instances: two evaluations + persistence in ${ms} ms`);
    expect(ms).toBeLessThan(5 * 60_000);
  }, 300_000);
});

describe('flow retention (FH §5)', () => {
  it('purges orders closed before DVT_FLOW_RETENTION_DAYS, keeps open ones and open triage, and records why', async () => {
    const day = 86_400_000;
    const now = new Date();
    const old = new Date(now.getTime() - 400 * day);
    const mk = (flowKey: string, data: Record<string, unknown>) =>
      prisma.flowInstance.create({ data: { projectId: ws.projectId, monitorId, flowName: 'retention', flowVersion: 1, flowKey, startedAt: old, status: 'COMPLETED', tier: 'MATCH', ...data } });
    const gone = await mk('R1', { closedAt: old, transitions: { create: { toStatus: 'COMPLETED', toTier: 'MATCH', reason: 'Completed' } } });
    const goneResolved = await mk('R2', { closedAt: old, status: 'CANCELLED', triage: { create: { status: 'RESOLVED' } } });
    const openTriage = await mk('R3', { closedAt: old, status: 'BROKEN', tier: 'EXTREME', triage: { create: { status: 'INVESTIGATING' } } });
    const stillOpen = await mk('R4', { status: 'BROKEN', tier: 'EXTREME' });
    const recent = await mk('R5', { closedAt: new Date(now.getTime() - 10 * day) });

    expect(await purgeExpiredFlowInstances(now)).toBeGreaterThanOrEqual(2);
    const left = await prisma.flowInstance.findMany({ where: { projectId: ws.projectId, flowName: 'retention' }, select: { id: true } });
    expect(left.map((r) => r.id).sort()).toEqual([openTriage.id, stillOpen.id, recent.id].sort());
    expect(await prisma.flowTransition.count({ where: { instanceId: { in: [gone.id, goneResolved.id] } } })).toBe(0);

    const ev = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'flowInstance.purged', targetId: ws.projectId }, orderBy: { occurredAt: 'desc' } });
    expect(ev.details).toMatchObject({ reason: 'flow retention', count: 2, retentionDays: 365, byStatus: { COMPLETED: 1, CANCELLED: 1 }, byFlow: { retention: 2 }, moreKeys: 0 });
    expect(((ev.details as { flowKeys: string[] }).flowKeys).sort()).toEqual(['retention:R1', 'retention:R2']);
    expect(await purgeExpiredFlowInstances(now)).toBe(0); // nothing left to purge
  });
});
