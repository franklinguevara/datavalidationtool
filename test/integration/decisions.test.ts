import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GET as suggestionsRoute } from '@/app/api/projects/[id]/suggestions/route';
import { POST as decisionsRoute } from '@/app/api/runs/[runId]/decisions/route';
import { POST as unacceptRoute } from '@/app/api/runs/[runId]/defects/unaccept/route';
import { POST as reclassifyRoute } from '@/app/api/runs/[runId]/reclassify/route';
import { POST as acceptSuggestionRoute } from '@/app/api/suggestions/[id]/accept/route';
import { POST as dismissRoute } from '@/app/api/suggestions/[id]/dismiss/route';
import { POST as snoozeRoute } from '@/app/api/suggestions/[id]/snooze/route';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { refreshSuggestions } from '@/lib/repos/suggestions';
import { parseRuleSet } from '@/lib/rules/parse';
import { createMonitorRun } from '@/lib/runs/create-monitor-run';
import { executeRun } from '@/lib/runs/execute-run';
import { FIXTURES, readFixture } from './helpers';
import { as, createUser } from './personas';
import { buildWorkspace, type Workspace } from './workspace-builder';

/**
 * MR6 checkpoint (BUILD_PLAN_MONITORS_AND_RULES): analyst decisions (SPEC_MONITORS_AND_RULES §8) → 5 decisions
 * over 2 runs → a rule suggestion (§9.3) → accept (§9.4) → the next run classifies those differences as Expected.
 */
const tag = randomUUID().slice(0, 8);
const SOURCE_SQL = readFixture('fixtures/checks/source_checks.sql');
const TARGET_SQL = readFixture('fixtures/checks/target_checks.sql');
const RULES_YAML = `version: 1
name: decisions-${tag}
# Schema drift is never acceptable.
rules:
  - name: Schema drift
    when: { defect_types: [SCHEMA_MISMATCH] }
    tier: extreme
`;
const CHECK = 'order_status_distribution'; // 3 MISSING_IN_TARGET + 3 MISSING_IN_SOURCE per run (keyless)

let buId = '';
let maintainer = '';
let reader = '';
let ws: Workspace;
const runs: string[] = [];

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const call = (userId: string, body?: unknown) =>
  new Request('http://dvt.test/api', { method: body === undefined ? 'GET' : 'POST', headers: as(userId, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });

async function freshRun(): Promise<string> {
  const created = await createMonitorRun(ws.monitorId!, { trigger: 'MANUAL', onBusy: 'reject' });
  if (created.status !== 'RUNNING') throw new Error(`run not started: ${created.status}`);
  await executeRun(created.runId);
  runs.push(created.runId);
  return created.runId;
}

const defectsOf = (runId: string, type: string, check = CHECK) =>
  prisma.defect.findMany({ where: { type, checkResult: { runId, checkName: check } }, orderBy: { id: 'asc' } });

async function decide(runId: string, body: Record<string, unknown>, userId = maintainer) {
  return decisionsRoute(call(userId, { reason: 'Status not migrated on purpose', toTier: 'EXPECTED', ...body }), ctx({ runId }));
}

async function suggestions() {
  const res = await suggestionsRoute(call(maintainer), ctx({ id: ws.projectId }));
  expect(res.status).toBe(200);
  return res.json();
}

beforeAll(async () => {
  buId = (await prisma.businessUnit.create({ data: { name: `Decisions ${tag}`, slug: `decisions-${tag}` } })).id;
  maintainer = await createUser(`Decisions Maintainer ${tag}`);
  reader = await createUser(`Decisions Reader ${tag}`);
  await prisma.buMembership.createMany({
    data: [
      { buId, userId: maintainer, role: 'MAINTAINER' },
      { buId, userId: reader, role: 'READER' },
    ],
  });
  ws = await buildWorkspace(maintainer, {
    buId,
    name: `decisions-${tag}`,
    source: { connection: FIXTURES.sourcePg, label: 'Src' },
    target: { connection: FIXTURES.targetPg, label: 'Tgt' },
    sourceFile: { fileName: 'source.sql', content: SOURCE_SQL },
    targetFile: { fileName: 'target.sql', content: TARGET_SQL },
    rulesYaml: RULES_YAML,
  });
  await prisma.projectAccess.create({ data: { projectId: ws.projectId, userId: reader } });
  await freshRun();
  await freshRun();
}, 180_000);

afterAll(async () => {
  await prisma.project.deleteMany({ where: { buId } });
  await syncProjectSchedules(ws?.projectId ?? '').catch(() => undefined);
  await prisma.auditEvent.deleteMany({ where: { buId } });
  await prisma.businessUnit.deleteMany({ where: { id: buId } });
  await prisma.user.deleteMany({ where: { id: { in: [maintainer, reader] } } });
  await stopBoss();
  await prisma.$disconnect();
});

describe('analyst decisions (§8)', () => {
  it('Review differences carry their patterns from the run (§7.2)', async () => {
    const [d] = await defectsOf(runs[0]!, 'MISSING_IN_TARGET');
    expect(d).toMatchObject({ tier: 'REVIEW', rawTier: null, patterns: ['struct:MISSING_IN_TARGET'] });
  });

  it('sets the tier of one difference: tier, raw tier, acceptance, decision record, statuses and audit', async () => {
    const [d] = await defectsOf(runs[0]!, 'MISSING_IN_TARGET');
    const before = await prisma.checkResult.findFirstOrThrow({ where: { runId: runs[0], checkName: CHECK } });
    const res = await decide(runs[0]!, { defectIds: [d!.id] });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ changed: 1, unchanged: 0, from: { REVIEW: 1 }, bulkGroupId: null });

    const after = await prisma.defect.findUniqueOrThrow({ where: { id: d!.id } });
    expect(after).toMatchObject({ tier: 'EXPECTED', rawTier: 'REVIEW', status: 'ACCEPTED', acceptedById: maintainer, acceptanceReason: 'Status not migrated on purpose' });
    const decision = await prisma.analystDecision.findFirstOrThrow({ where: { defectId: d!.id } });
    expect(decision).toMatchObject({
      projectId: ws.projectId,
      monitorId: ws.monitorId,
      runId: runs[0],
      checkName: CHECK,
      defectType: 'MISSING_IN_TARGET',
      fromTier: 'REVIEW',
      toTier: 'EXPECTED',
      patterns: ['struct:MISSING_IN_TARGET'],
      authorUserId: maintainer,
      bulkGroupId: null,
    });
    const cr = await prisma.checkResult.findUniqueOrThrow({ where: { id: before.id } });
    const counts = cr.tierCounts as { expected: number; review: number; raw: { review: number } };
    expect(counts.expected).toBe((before.tierCounts as { expected: number }).expected + 1);
    expect(counts.review).toBe((before.tierCounts as { review: number }).review - 1);
    expect(counts.raw).toEqual((before.tierCounts as { raw: unknown }).raw); // raw counts never move
    expect(cr.rawStatus).toBe(before.rawStatus);
    const event = await prisma.auditEvent.findFirstOrThrow({ where: { buId, action: 'defect.tierSet' }, orderBy: { occurredAt: 'desc' } });
    expect(event).toMatchObject({ actorUserId: maintainer, targetId: runs[0] });
    expect(event.details).toMatchObject({ toTier: 'EXPECTED', changed: 1, reason: 'Status not migrated on purpose' });
  });

  it('refuses Report Readers (403), short reasons and Match (400), and differences of another run (404)', async () => {
    const [d] = await defectsOf(runs[0]!, 'MISSING_IN_SOURCE');
    expect((await decide(runs[0]!, { defectIds: [d!.id] }, reader)).status).toBe(403);
    expect((await decide(runs[0]!, { defectIds: [d!.id], reason: 'too short' })).status).toBe(400);
    expect((await decide(runs[0]!, { defectIds: [d!.id], toTier: 'MATCH' })).status).toBe(400);
    expect((await decide(runs[1]!, { defectIds: [d!.id] })).status).toBe(404);
    expect((await decide(runs[1]!, { samePatternOf: d!.id })).status).toBe(404);
  });

  it('"same pattern" decides every difference of the check and column with that pattern, as one bulk group', async () => {
    const [first] = await defectsOf(runs[0]!, 'MISSING_IN_TARGET');
    const res = await decide(runs[0]!, { samePatternOf: first!.id });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ changed: 2, unchanged: 1 });
    expect(body.bulkGroupId).toEqual(expect.any(String));
    const all = await defectsOf(runs[0]!, 'MISSING_IN_TARGET');
    expect(all.every((d) => d.tier === 'EXPECTED')).toBe(true);
    // MISSING_IN_SOURCE has another pattern: untouched.
    expect((await defectsOf(runs[0]!, 'MISSING_IN_SOURCE')).every((d) => d.tier === 'REVIEW')).toBe(true);
  });

  it('one run is not enough for a suggestion (A4)', async () => {
    expect(await refreshSuggestions(ws.projectId)).toEqual({ open: 0, conflicts: 0 });
  });
});

describe('suggestion → accept → next run (§9.3–9.4)', () => {
  let suggestionId = '';

  it('3 single decisions in a second run make 5 pieces of evidence over 2 runs → one suggestion', async () => {
    for (const d of await defectsOf(runs[1]!, 'MISSING_IN_TARGET')) expect((await decide(runs[1]!, { defectIds: [d.id] })).status).toBe(200);
    await freshRun(); // run 3: its 3 differences are still Review → the impact preview counts them
    expect(await refreshSuggestions(ws.projectId)).toEqual({ open: 1, conflicts: 0 });
    const body = await suggestions();
    expect(body.open).toBe(1);
    const s = body.suggestions[0];
    suggestionId = s.id;
    expect(s).toMatchObject({
      status: 'OPEN',
      checkName: CHECK,
      column: null,
      pattern: 'struct:MISSING_IN_TARGET',
      proposedTier: 'EXPECTED',
      evidenceCount: 5, // run 1: one single + one bulk (counts once); run 2: three singles
      runCount: 2,
      impactPreview: { differences: 3, runs: 1, days: 30, truncated: false },
    });
    expect(s.examples).toHaveLength(6);
    expect(s.examples[0]).toMatchObject({ reason: 'Status not migrated on purpose', author: `Decisions Maintainer ${tag}`, toTier: 'EXPECTED' });
    expect(s.proposedYaml).toContain(`when: { checks: ["${CHECK}"], defect_types: [MISSING_IN_TARGET] }`);
    expect(s.proposedYaml).toContain('tier: expected');
    expect(s.ruleSets).toEqual([expect.objectContaining({ ruleSetId: ws.ruleSetId, target: true, position: 1, before: null, rules: ['Schema drift'] })]);
    expect(JSON.stringify(body)).not.toContain('Schema drift is never acceptable'); // no rule set YAML
  });

  it('Report Readers cannot see or review suggestions', async () => {
    expect((await suggestionsRoute(call(reader), ctx({ id: ws.projectId }))).status).toBe(403);
    expect((await dismissRoute(call(reader, { reason: 'Not something we want' }), ctx({ id: suggestionId }))).status).toBe(403);
  });

  it('decisions that disagree block a group and are listed', async () => {
    const [a] = await defectsOf(runs[0]!, 'MISSING_IN_SOURCE');
    const [b] = await defectsOf(runs[1]!, 'MISSING_IN_SOURCE');
    expect((await decide(runs[0]!, { defectIds: [a!.id] })).status).toBe(200);
    expect((await decide(runs[1]!, { defectIds: [b!.id], toTier: 'EXTREME', reason: 'Lost statuses block cutover' })).status).toBe(200);
    const body = await suggestions();
    expect(body.conflicts).toEqual([
      expect.objectContaining({
        checkName: CHECK,
        pattern: 'struct:MISSING_IN_SOURCE',
        tiers: expect.arrayContaining([expect.objectContaining({ tier: 'EXPECTED', decisions: 1 }), expect.objectContaining({ tier: 'EXTREME', decisions: 1 })]),
      }),
    ]);
  });

  it('accept writes the rule into the rule set as a new version, audited; a second accept is refused', async () => {
    const res = await acceptSuggestionRoute(call(maintainer, { ruleSetId: ws.ruleSetId }), ctx({ id: suggestionId }));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ ruleSetId: ws.ruleSetId, version: 2, position: 1 });
    const rs = await prisma.ruleSet.findUniqueOrThrow({ where: { id: ws.ruleSetId! } });
    expect(rs.version).toBe(2);
    expect(rs.yaml).toContain('# Schema drift is never acceptable.');
    const parsed = parseRuleSet(rs.yaml);
    expect(parsed.ok && parsed.ruleSet.rules.map((r) => r.tier)).toEqual(['EXTREME', 'EXPECTED']);
    const version = await prisma.ruleSetVersion.findFirstOrThrow({ where: { ruleSetId: ws.ruleSetId!, version: 2 } });
    expect(version).toMatchObject({ authorUserId: maintainer });
    expect(version.changeNote).toMatch(/^Accepted rule suggestion: /);
    expect(await prisma.ruleSuggestion.findUniqueOrThrow({ where: { id: suggestionId } })).toMatchObject({
      status: 'ACCEPTED',
      resolvedById: maintainer,
      acceptedRuleSetId: ws.ruleSetId,
      acceptedVersion: 2,
    });
    const events = await prisma.auditEvent.findMany({ where: { buId, action: { in: ['suggestion.accepted', 'ruleSet.updated'] } } });
    expect(events.map((e) => e.action).sort()).toEqual(['ruleSet.updated', 'suggestion.accepted']);
    expect(JSON.stringify(events.map((e) => e.details))).not.toContain('defect_types'); // never the YAML

    expect((await acceptSuggestionRoute(call(maintainer, { ruleSetId: ws.ruleSetId }), ctx({ id: suggestionId }))).status).toBe(409);
    // Accepted suggestions stay accepted after a refresh.
    await refreshSuggestions(ws.projectId);
    expect((await suggestions()).accepted).toEqual([expect.objectContaining({ id: suggestionId, ruleSet: `decisions-${tag}`, version: 2 })]);
  });

  it('the next run classifies those differences as Expected by the new rule', async () => {
    const runId = await freshRun();
    const defects = await defectsOf(runId, 'MISSING_IN_TARGET');
    expect(defects).toHaveLength(3);
    for (const d of defects) {
      expect(d.tier).toBe('EXPECTED');
      expect(d.ruleName).toBe('order_status_distribution · missing in target → expected');
      expect(d.ruleSetVersion).toBe(2);
    }
  });

  it('re-classifying a past run keeps the analysts’ tiers and moves only the rules’ tier underneath', async () => {
    const res = await reclassifyRoute(call(maintainer, { dryRun: false }), ctx({ runId: runs[1]! }));
    expect(res.status, await res.clone().text()).toBe(200);
    const target = await defectsOf(runs[1]!, 'MISSING_IN_TARGET');
    expect(target.every((d) => d.tier === 'EXPECTED' && d.rawTier === 'EXPECTED' && d.ruleName !== null)).toBe(true);
    const [extreme] = (await defectsOf(runs[1]!, 'MISSING_IN_SOURCE')).filter((d) => d.rawTier !== null);
    expect(extreme).toMatchObject({ tier: 'EXTREME', rawTier: 'REVIEW' });
  });
});

describe('dismiss, snooze and withdrawn decisions (§9.4)', () => {
  const CHECK2 = 'customers_full_compare'; // 2 MISSING_IN_TARGET per run
  let id = '';

  it('dismissed suggestions stay muted until the evidence doubles; an expired snooze reopens', async () => {
    for (const runId of runs.slice(0, 3)) {
      for (const d of await defectsOf(runId, 'MISSING_IN_TARGET', CHECK2)) expect((await decide(runId, { defectIds: [d.id] })).status).toBe(200);
    }
    await refreshSuggestions(ws.projectId);
    const s = (await suggestions()).suggestions.find((x: { checkName: string }) => x.checkName === CHECK2);
    expect(s).toMatchObject({ status: 'OPEN', evidenceCount: 6, runCount: 3 });
    id = s.id;

    const res = await dismissRoute(call(maintainer, { reason: 'Handled by the cutover checklist' }), ctx({ id }));
    expect(res.status).toBe(200);
    expect(await prisma.ruleSuggestion.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'DISMISSED', dismissedEvidence: 6, resolvedReason: 'Handled by the cutover checklist' });
    await refreshSuggestions(ws.projectId);
    expect((await prisma.ruleSuggestion.findUniqueOrThrow({ where: { id } })).status).toBe('DISMISSED');

    const snoozed = await snoozeRoute(call(maintainer, { days: 7 }), ctx({ id }));
    expect(snoozed.status).toBe(200);
    expect((await prisma.ruleSuggestion.findUniqueOrThrow({ where: { id } })).status).toBe('SNOOZED');
    await prisma.ruleSuggestion.update({ where: { id }, data: { snoozedUntil: new Date(Date.now() - 1000) } });
    await refreshSuggestions(ws.projectId);
    expect((await prisma.ruleSuggestion.findUniqueOrThrow({ where: { id } })).status).toBe('OPEN');

    const actions = await prisma.auditEvent.findMany({ where: { buId, action: { in: ['suggestion.dismissed', 'suggestion.snoozed'] } } });
    expect(actions.map((e) => e.action).sort()).toEqual(['suggestion.dismissed', 'suggestion.snoozed']);
  });

  it('reopening a difference withdraws its decision: it no longer counts as evidence', async () => {
    const [d] = await defectsOf(runs[2]!, 'MISSING_IN_TARGET', CHECK2);
    const res = await unacceptRoute(call(maintainer, { defectIds: [d!.id] }), ctx({ runId: runs[2]! }));
    expect(res.status).toBe(200);
    expect(await prisma.defect.findUniqueOrThrow({ where: { id: d!.id } })).toMatchObject({ tier: 'REVIEW', rawTier: null, status: 'OPEN' });
    await refreshSuggestions(ws.projectId);
    expect(await prisma.ruleSuggestion.findUniqueOrThrow({ where: { id } })).toMatchObject({ evidenceCount: 5, runCount: 3 });
  });
});
