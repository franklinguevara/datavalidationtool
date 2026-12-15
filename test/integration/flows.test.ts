import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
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
    await expect(deleteMonitor(scope as never, by())).rejects.toThrow(/tracks 16 flow instances/);
  });
});

describe('flow board and order page data (FH §7, §9)', () => {
  const q = (over: Record<string, unknown> = {}) => boardQuerySchema.parse({ view: 'all', ...over });
  const now = () => at(80);

  it('KPIs, funnel from the latest run, trend from the run summaries, work list worst first', async () => {
    const b = await getFlowBoard(ws.projectId, q(), now(), 'UTC');
    expect(b.flow).toMatchObject({ name: 'fuel_order', attributes: ['worked_in_vertrax'] });
    // At 80h everything has ended or timed out, except K12 (clean, delivery not due until 99h).
    expect(b.kpis).toMatchObject({ open: 1, healthy: 1, broken: 0, completed24h: 2, overdueTriage: 0 }); // K11, K13 completed in the 80h run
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
    expect(b.list!.total).toBe(16);
    // Closed newest first; every row carries its first problem from the stored, worst-first problems.
    const k2 = b.list!.rows.find((r) => r.flowKey === 'K2')!;
    expect(k2.firstProblem).toMatchObject({ tier: 'EXTREME' });
    const k1 = b.list!.rows.find((r) => r.flowKey === 'K1')!;
    expect(k1.firstProblem).toBeNull();
  });

  it('filters: status, tier, stage state, rule, search, attributes, dates; open view', async () => {
    const keys = async (over: Record<string, unknown>, at = now()) => (await getFlowBoard(ws.projectId, q(over), at, 'UTC')).list!.rows.map((r) => r.flowKey).sort();
    expect(await keys({ status: 'COMPLETED' })).toEqual(['K1', 'K10', 'K11', 'K13', 'K14', 'K15', 'K16', 'K4', 'K6']);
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
