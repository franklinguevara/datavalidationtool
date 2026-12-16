import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as duplicateRoute } from '@/app/api/projects/[id]/duplicate/route';
import { prisma } from '@/lib/db';
import { parseFlow } from '@/lib/flows/parse';
import { stopBoss } from '@/lib/jobs/boss';
import { FIXTURES, readFixture } from './helpers';
import { as, createUser } from './personas';
import { addMonitor, buildWorkspace, type Workspace } from './workspace-builder';

/** BUILD_PLAN Phase 7 "Duplicate project action" (D-143). */
const tag = randomUUID().slice(0, 8);
let buId = '';
let analyst = '';
let reader = '';
let ws: Workspace;
let downstreamId = '';
const copies: string[] = [];

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (userId: string, body: unknown) =>
  new Request('http://dvt.test/api', { method: 'POST', headers: as(userId, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) });

beforeAll(async () => {
  buId = (await prisma.businessUnit.create({ data: { name: `Duplicate ${tag}`, slug: `duplicate-${tag}` } })).id;
  analyst = await createUser(`Dup Analyst ${tag}`);
  reader = await createUser(`Dup Reader ${tag}`);
  await prisma.buMembership.create({ data: { buId, userId: analyst, role: 'MAINTAINER' } });
  await prisma.buMembership.create({ data: { buId, userId: reader, role: 'READER' } });
  ws = await buildWorkspace(analyst, {
    buId,
    name: `original-${tag}`,
    timezone: 'Australia/Darwin',
    description: 'The original',
    source: { connection: { ...FIXTURES.sourcePg, password: FIXTURES.sourcePg.password }, label: 'Source' },
    target: { connection: { ...FIXTURES.targetPg, password: FIXTURES.targetPg.password }, label: 'Target' },
    sourceFile: { fileName: 'source.sql', content: readFixture('fixtures/checks/source_checks.sql') },
    targetFile: { fileName: 'target.sql', content: readFixture('fixtures/checks/target_checks.sql') },
    rulesYaml: readFixture('fixtures/flows/rules.yaml'),
    monitor: { enabled: true, schedule: { type: 'DAILY', time: '06:00' } },
  });
  downstreamId = await addMonitor(analyst, ws.projectId, {
    name: 'Downstream',
    sourceConnectionId: ws.sourceConnectionId,
    targetConnectionId: ws.targetConnectionId,
    querySetId: ws.querySetId,
    upstream: [{ monitorId: ws.monitorId, condition: 'ON_COMPLETION' }],
  });
  // Flow parts are written directly: the flow API is covered elsewhere and needs a parallel environment project.
  const r = parseFlow(readFixture('fixtures/flows/flow.yaml'));
  if (!r.ok) throw new Error('flow fixture');
  await prisma.project.update({ where: { id: ws.projectId }, data: { type: 'PARALLEL_ENVIRONMENT', triageDelayed: true, readinessYaml: 'window_days: 30\n' } });
  const flow = await prisma.flowDefinition.create({ data: { projectId: ws.projectId, name: r.flow.flow, yaml: readFixture('fixtures/flows/flow.yaml'), parsed: JSON.parse(JSON.stringify(r.flow)), version: 3 } });
  await prisma.monitor.update({ where: { id: downstreamId }, data: { flowDefinitionId: flow.id, bridgeConnectionId: ws.targetConnectionId } });
  await prisma.businessCalendar.create({ data: { projectId: ws.projectId, holidays: ['2026-12-25'], workdays: [1, 2, 3, 4, 5], timezone: 'Australia/Darwin' } });
  await prisma.connection.update({ where: { id: ws.sourceConnectionId }, data: { lastTestedAt: new Date(), lastTestOk: true, lastTestMessage: 'ok' } });
  await prisma.run.create({ data: { projectId: ws.projectId, monitorId: ws.monitorId, trigger: 'MANUAL', status: 'PASSED', rawStatus: 'PASSED', snapshot: {} } });
  await prisma.projectAccess.create({ data: { projectId: ws.projectId, userId: reader } });
}, 60_000);

afterAll(async () => {
  const ids = [...copies, ws.projectId];
  await prisma.run.deleteMany({ where: { projectId: { in: ids } } });
  await prisma.monitor.deleteMany({ where: { projectId: { in: ids } } });
  await prisma.project.deleteMany({ where: { id: { in: ids } } });
  await prisma.auditEvent.deleteMany({ where: { buId } });
  await prisma.businessUnit.deleteMany({ where: { id: buId } });
  await stopBoss();
});

describe('duplicate project', () => {
  it('copies settings, connections, query sets, rule sets, flows, calendar and monitors (disabled), not history', async () => {
    const res = await duplicateRoute(post(analyst, { name: `copy-${tag}` }), ctx(ws.projectId));
    expect(res.status, await res.clone().text()).toBe(201);
    const { id } = await res.json();
    copies.push(id);

    const copy = await prisma.project.findUniqueOrThrow({
      where: { id },
      include: {
        connections: { orderBy: { name: 'asc' } },
        querySets: { include: { checks: true, versions: true } },
        ruleSets: { include: { versions: true } },
        flowDefinitions: { include: { versions: true } },
        businessCalendar: true,
        monitors: { include: { upstream: true }, orderBy: { name: 'asc' } },
        runs: true,
        readers: true,
      },
    });
    expect(copy).toMatchObject({ buId, name: `copy-${tag}`, description: 'The original', timezone: 'Australia/Darwin', type: 'PARALLEL_ENVIRONMENT', triageDelayed: true, readinessYaml: 'window_days: 30\n' });
    expect(copy.businessCalendar).toMatchObject({ holidays: ['2026-12-25'], workdays: [1, 2, 3, 4, 5], timezone: 'Australia/Darwin' });
    expect(copy.runs).toHaveLength(0);
    expect(copy.readers).toHaveLength(0);

    // Connections: same settings and the same encrypted secret; no test result carried over.
    const src = await prisma.connection.findUniqueOrThrow({ where: { id: ws.sourceConnectionId } });
    expect(copy.connections.map((c) => c.name)).toEqual(['Source', 'Target']);
    const s = copy.connections[0];
    expect(s.id).not.toBe(src.id);
    expect(s).toMatchObject({ host: src.host, port: src.port, database: src.database, username: src.username, passwordEnc: src.passwordEnc, maxConcurrentQueries: src.maxConcurrentQueries });
    expect(s.lastTestedAt).toBeNull();
    expect(s.lastTestOk).toBeNull();

    const srcChecks = await prisma.check.count({ where: { querySetId: ws.querySetId } });
    expect(copy.querySets).toHaveLength(1);
    expect(copy.querySets[0].checks).toHaveLength(srcChecks);
    expect(copy.querySets[0].versions.map((v) => v.version)).toEqual([1]);
    expect(copy.ruleSets[0].versions[0].changeNote).toBe(`Copied from original-${tag} v1`);
    expect(copy.flowDefinitions[0]).toMatchObject({ name: 'fuel_order', version: 1 });
    expect(copy.flowDefinitions[0].versions[0].changeNote).toBe(`Copied from original-${tag} v3`);

    // Monitors: disabled, schedule kept, every reference points inside the copy, link remapped.
    const [def, down] = copy.monitors;
    expect(copy.monitors.map((m) => [m.name, m.enabled])).toEqual([['Default', false], ['Downstream', false]]);
    expect(def.scheduleType).toBe('DAILY');
    expect(def.cronExpressions.length).toBeGreaterThan(0);
    const connIds = new Set(copy.connections.map((c) => c.id));
    for (const m of copy.monitors) {
      expect(connIds.has(m.sourceConnectionId) && connIds.has(m.targetConnectionId)).toBe(true);
      expect(m.querySetId).toBe(copy.querySets[0].id);
    }
    expect(def.ruleSetId).toBe(copy.ruleSets[0].id);
    expect(down.flowDefinitionId).toBe(copy.flowDefinitions[0].id);
    expect(connIds.has(down.bridgeConnectionId!)).toBe(true);
    expect(down.upstream).toEqual([expect.objectContaining({ upstreamId: def.id, condition: 'ON_COMPLETION' })]);

    const ev = await prisma.auditEvent.findFirstOrThrow({ where: { action: 'project.duplicated', targetId: id } });
    expect(ev.details).toMatchObject({ from: { projectId: ws.projectId, name: `original-${tag}` }, connections: 2, querySets: 1, ruleSets: 1, flowDefinitions: 1, monitors: 2, monitorsDisabled: true });
    expect(JSON.stringify(ev.details)).not.toContain(FIXTURES.sourcePg.password);
  });

  it('refuses a taken name (409) and a Reader (403); the original is untouched', async () => {
    const taken = await duplicateRoute(post(analyst, { name: `original-${tag}` }), ctx(ws.projectId));
    expect(taken.status).toBe(409);
    expect((await taken.json()).error.code).toBe('NAME_TAKEN');
    expect((await duplicateRoute(post(reader, { name: `reader-${tag}` }), ctx(ws.projectId))).status).toBe(403);
    expect(await prisma.monitor.count({ where: { projectId: ws.projectId, enabled: true } })).toBe(2);
  });
});
