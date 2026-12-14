import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as restoreRoute } from '@/app/api/admin/runs/[runId]/restore/route';
import { GET as listCommentsRoute, POST as commentRoute } from '@/app/api/check-results/[id]/comments/route';
import { DELETE as deleteCommentRoute, PATCH as editCommentRoute } from '@/app/api/comments/[id]/route';
import { POST as createProjectRoute } from '@/app/api/projects/route';
import { GET as rulesRoute } from '@/app/api/projects/[id]/acceptance-rules/route';
import { DELETE as deleteRuleRoute, PATCH as patchRuleRoute } from '@/app/api/projects/[id]/acceptance-rules/[ruleId]/route';
import { POST as bulkDeleteRoute } from '@/app/api/runs/bulk-delete/route';
import { DELETE as deleteRunRoute, GET as getRunRoute } from '@/app/api/runs/[runId]/route';
import { POST as acceptRoute } from '@/app/api/runs/[runId]/defects/accept/route';
import { POST as unacceptRoute } from '@/app/api/runs/[runId]/defects/unaccept/route';
import { GET as csvRoute } from '@/app/api/runs/[runId]/defects.csv/route';
import { GET as jsonRoute } from '@/app/api/runs/[runId]/report.json/route';
import { DELETE as revokeRoute, POST as signOffRoute } from '@/app/api/runs/[runId]/sign-off/route';
import { prisma } from '@/lib/db';
import { stopBoss } from '@/lib/jobs/boss';
import { purgeDeletedRuns } from '@/lib/jobs/maintenance';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { createRun } from '@/lib/runs/create-run';
import { executeRun } from '@/lib/runs/execute-run';
import { FIXTURES, readFixture } from './helpers';
import { as, createUser, systemAdminId } from './personas';

/** P2.7 checkpoint: accept/un-accept, rules on new runs, comments, sign-off, delete/restore/purge, exports v2. */
const tag = randomUUID().slice(0, 8);
const SOURCE_SQL = readFixture('fixtures/checks/source_checks.sql');
const TARGET_SQL = readFixture('fixtures/checks/target_checks.sql');

let buId = '';
let otherBuId = '';
let owner = '';
let maintainer = '';
let reader = '';
let sysadmin = '';
let projectId = '';
let runId = '';

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const call = (userId: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') =>
  new Request('http://dvt.test/api', { method, headers: as(userId, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });

async function freshRun(): Promise<string> {
  const created = await createRun(projectId, 'MANUAL', 'reject');
  if (created.status !== 'RUNNING') throw new Error(`run not started: ${created.status}`);
  await executeRun(created.runId);
  return created.runId;
}
const results = (id: string) => prisma.checkResult.findMany({ where: { runId: id }, include: { defects: { select: { type: true } } } });
const runRow = (id: string) => prisma.run.findUniqueOrThrow({ where: { id } });

beforeAll(async () => {
  const bu = await prisma.businessUnit.create({ data: { name: `Reports ${tag}`, slug: `reports-${tag}` } });
  buId = bu.id;
  otherBuId = (await prisma.businessUnit.create({ data: { name: `Reports other ${tag}`, slug: `reports-o-${tag}` } })).id;
  owner = await createUser(`Reports Owner ${tag}`);
  maintainer = await createUser(`Reports Maintainer ${tag}`);
  reader = await createUser(`Reports Reader ${tag}`);
  sysadmin = await systemAdminId();
  await prisma.buMembership.createMany({
    data: [
      { buId, userId: owner, role: 'OWNER' },
      { buId, userId: maintainer, role: 'MAINTAINER' },
      { buId, userId: reader, role: 'READER' },
    ],
  });
  const res = await createProjectRoute(
    call(maintainer, {
      buId,
      name: `reports-${tag}`,
      timezone: 'UTC',
      schedule: { type: 'MANUAL' },
      source: { connection: { ...FIXTURES.sourcePg, label: 'Src' }, sqlFile: { fileName: 'source.sql', content: SOURCE_SQL } },
      target: { connection: { ...FIXTURES.targetPg, label: 'Tgt' }, sqlFile: { fileName: 'target.sql', content: TARGET_SQL } },
    }),
  );
  expect(res.status, await res.clone().text()).toBe(201);
  projectId = (await res.json()).id;
  await prisma.projectAccess.create({ data: { projectId, userId: reader } });
  runId = await freshRun();
}, 120_000);

afterAll(async () => {
  await prisma.project.deleteMany({ where: { buId: { in: [buId, otherBuId] } } });
  await syncProjectSchedules(projectId).catch(() => undefined);
  await prisma.auditEvent.deleteMany({ where: { buId: { in: [buId, otherBuId] } } });
  await prisma.businessUnit.deleteMany({ where: { id: { in: [buId, otherBuId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [owner, maintainer, reader] } } });
  await stopBoss();
  await prisma.$disconnect();
});

describe('defect acceptance (P2 §5.2)', () => {
  it('accepting every defect of a check makes it EXPECTED; the run still needs review while others are open (D-122)', async () => {
    const cr = (await results(runId)).find((r) => r.checkName === 'customer_contacts')!;
    const res = await acceptRoute(call(maintainer, { checkResultId: cr.id, type: 'SCHEMA_MISMATCH', reason: 'Contact columns renamed on purpose' }), ctx({ runId }));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ accepted: 2, rules: 0 });
    const after = await prisma.checkResult.findUniqueOrThrow({ where: { id: cr.id } });
    expect(after).toMatchObject({ status: 'EXPECTED', rawStatus: 'REVIEW', defectsAccepted: 2, tierCounts: { expected: 2, review: 0, extreme: 0, raw: { expected: 0, review: 2, extreme: 0 } } });
    expect(await runRow(runId)).toMatchObject({ status: 'NEEDS_REVIEW', rawStatus: 'NEEDS_REVIEW' });
    const events = await prisma.auditEvent.findMany({ where: { action: 'defect.accepted', targetId: runId } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorUserId: maintainer, buId });
  });

  it('rejects a short reason, defects of another run (404) and Readers (403)', async () => {
    const cr = (await results(runId)).find((r) => r.checkName === 'revenue_total')!;
    expect((await acceptRoute(call(maintainer, { checkResultId: cr.id, type: 'VALUE_MISMATCH', reason: 'short' }), ctx({ runId }))).status).toBe(400);
    const other = await freshRun();
    const foreign = await prisma.defect.findFirstOrThrow({ where: { checkResult: { runId: other } } });
    expect((await acceptRoute(call(maintainer, { defectIds: [foreign.id], reason: 'not in this run at all' }), ctx({ runId }))).status).toBe(404);
    expect((await prisma.defect.findUniqueOrThrow({ where: { id: foreign.id } })).status).toBe('OPEN');
    expect((await acceptRoute(call(reader, { checkResultId: cr.id, type: 'VALUE_MISMATCH', reason: 'readers cannot accept' }), ctx({ runId }))).status).toBe(403);
    await prisma.run.update({ where: { id: other }, data: { deletedAt: new Date() } });
  });

  it('un-accept reopens defects and restores the REVIEW status', async () => {
    const cr = (await results(runId)).find((r) => r.checkName === 'customer_contacts')!;
    const res = await unacceptRoute(call(maintainer, { checkResultId: cr.id, type: 'SCHEMA_MISMATCH' }), ctx({ runId }));
    expect(await res.json()).toEqual({ reopened: 2 });
    expect(await prisma.checkResult.findUniqueOrThrow({ where: { id: cr.id } })).toMatchObject({ status: 'REVIEW', defectsAccepted: 0 });
    expect(await prisma.auditEvent.count({ where: { action: 'defect.unaccepted', targetId: runId } })).toBe(1);
  });

  it('accepting everything gives PASSED_WITH_EXCEPTIONS, and rules carry it to the next run', async () => {
    for (const cr of await results(runId)) {
      for (const type of new Set(cr.defects.map((d) => d.type))) {
        const res = await acceptRoute(call(owner, { checkResultId: cr.id, type, reason: 'Known migration difference', createRule: true }), ctx({ runId }));
        expect(res.status, await res.clone().text()).toBe(200);
      }
    }
    expect(await runRow(runId)).toMatchObject({ status: 'PASSED_WITH_EXCEPTIONS', rawStatus: 'NEEDS_REVIEW' });
    const report = await (await getRunRoute(call(reader), ctx({ runId }))).json();
    expect(report).toMatchObject({ status: 'PASSED_WITH_EXCEPTIONS', rawStatus: 'NEEDS_REVIEW' });

    const rules = (await (await rulesRoute(call(reader), ctx({ id: projectId }))).json()).rules as { id: string }[];
    expect(rules.length).toBeGreaterThanOrEqual(7);
    expect(await prisma.auditEvent.count({ where: { action: 'acceptanceRule.created', buId } })).toBe(rules.length);

    const next = await freshRun();
    expect(await runRow(next)).toMatchObject({ status: 'PASSED_WITH_EXCEPTIONS', rawStatus: 'NEEDS_REVIEW' });
    const d = await prisma.defect.findFirstOrThrow({ where: { checkResult: { runId: next } } });
    expect(d.status).toBe('ACCEPTED');
    expect(d.acceptedByRuleId).not.toBeNull();

    // Disabling one rule: the next run has open defects again.
    const ruleId = d.acceptedByRuleId!;
    expect((await patchRuleRoute(call(maintainer, { enabled: false }, 'PATCH'), ctx({ id: projectId, ruleId }))).status).toBe(200);
    const third = await freshRun();
    expect((await runRow(third)).status).toBe('NEEDS_REVIEW');
    expect((await deleteRuleRoute(call(maintainer, undefined, 'DELETE'), ctx({ id: projectId, ruleId }))).status).toBe(204);
    // Defects the rule already accepted stay accepted.
    expect((await prisma.defect.findUniqueOrThrow({ where: { id: d.id } })).status).toBe('ACCEPTED');
    expect(await prisma.auditEvent.count({ where: { targetId: ruleId, action: { in: ['acceptanceRule.updated', 'acceptanceRule.deleted'] } } })).toBe(2);
    // A rule of another project is 404 through this project.
    expect((await patchRuleRoute(call(maintainer, { enabled: false }, 'PATCH'), ctx({ id: projectId, ruleId: randomUUID() }))).status).toBe(404);
  }, 120_000);

  it('exports v2 carry defect status and acceptance', async () => {
    const csv = await (await csvRoute(call(reader), ctx({ runId }))).text();
    expect(csv.split('\r\n')[0]).toBe('check_name,type,key,column,source_value,target_value,count,row,status,accepted_by,accepted_at,acceptance_reason,source_side,target_side,difference,tier,rule');
    expect(csv).toContain(',ACCEPTED,');
    expect(csv).toContain('Known migration difference');
    const json = await (await jsonRoute(call(reader), ctx({ runId }))).text();
    expect(json).toContain('"dvt-run-report/v2"');
    expect(json).toContain('"status":"ACCEPTED"');
    // Test report 1650, F3/F4: what an empty side means, and the Difference text.
    expect(csv).toMatch(/^[^\r\n]*,MISSING_IN_TARGET,[^\r\n]*,row,noRow,,(EXPECTED|REVIEW|EXTREME)?,[^,\r\n]*$/m);
    expect(csv).toMatch(/^[^\r\n]*,DUPLICATE_KEY,[^\r\n]*,count,count,,(EXPECTED|REVIEW|EXTREME)?,[^,\r\n]*$/m);
    const defects = (JSON.parse(json) as { checks: { defects: Record<string, unknown>[] }[] }).checks.flatMap((c) => c.defects);
    expect(defects.find((d) => d.type === 'MISSING_IN_SOURCE')).toMatchObject({ sourceSide: 'noRow', targetSide: 'row', difference: null });
    expect(defects.find((d) => d.type === 'VALUE_MISMATCH')).toMatchObject({ sourceSide: 'value', targetSide: 'value', difference: expect.any(String) });
  });
});

describe('comments (P2 §5.2)', () => {
  let crId = '';
  let commentId = '';
  it('assigned Readers can comment; text is kept as plain text', async () => {
    crId = (await results(runId))[0].id;
    const defect = await prisma.defect.findFirstOrThrow({ where: { checkResultId: crId } });
    const res = await commentRoute(call(reader, { body: '<b>looks</b> fine', defectId: defect.id }), ctx({ id: crId }));
    expect(res.status, await res.clone().text()).toBe(201);
    commentId = (await res.json()).id;
    const list = (await (await listCommentsRoute(call(reader), ctx({ id: crId }))).json()).comments;
    expect(list[0]).toMatchObject({ body: '<b>looks</b> fine', defectId: defect.id, canEdit: true });
    expect(await prisma.auditEvent.count({ where: { action: 'defect.commented', actorUserId: reader } })).toBe(1);
  });

  it('rejects a defect of another check and over-long comments', async () => {
    const other = (await results(runId))[1];
    const d = await prisma.defect.findFirstOrThrow({ where: { checkResultId: other.id } });
    expect((await commentRoute(call(reader, { body: 'x', defectId: d.id }), ctx({ id: crId }))).status).toBe(404);
    expect((await commentRoute(call(reader, { body: 'x'.repeat(4001) }), ctx({ id: crId }))).status).toBe(400);
  });

  it('only the author edits or deletes, within 15 minutes', async () => {
    expect((await editCommentRoute(call(owner, { body: 'hijack' }, 'PATCH'), ctx({ id: commentId }))).status).toBe(403);
    expect((await editCommentRoute(call(reader, { body: 'looks fine now' }, 'PATCH'), ctx({ id: commentId }))).status).toBe(200);
    await prisma.defectComment.update({ where: { id: commentId }, data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    expect((await editCommentRoute(call(reader, { body: 'too late' }, 'PATCH'), ctx({ id: commentId }))).status).toBe(409);
    expect((await deleteCommentRoute(call(reader, undefined, 'DELETE'), ctx({ id: commentId }))).status).toBe(409);
    const c2 = (await (await commentRoute(call(reader, { body: 'to delete' }), ctx({ id: crId }))).json()).id;
    expect((await deleteCommentRoute(call(reader, undefined, 'DELETE'), ctx({ id: c2 }))).status).toBe(204);
    const list = (await (await listCommentsRoute(call(owner), ctx({ id: crId }))).json()).comments as { id: string; body: string | null; deleted: boolean }[];
    expect(list.find((c) => c.id === c2)).toMatchObject({ body: null, deleted: true });
    expect(await prisma.auditEvent.count({ where: { targetId: { in: [commentId, c2] }, action: { in: ['defect.commentEdited', 'defect.commentDeleted'] } } })).toBe(2);
  });
});

describe('sign-off (P2 §5.2)', () => {
  it('a run with open differences needs confirmation; one active sign-off; revoke by signer or BU Owner/Admin', async () => {
    const failed = await prisma.run.findFirstOrThrow({ where: { projectId, status: 'NEEDS_REVIEW', deletedAt: null } });
    expect((await signOffRoute(call(maintainer, { note: 'ok to go', confirmOpenDefects: false }), ctx({ runId: failed.id }))).status).toBe(400);
    expect((await signOffRoute(call(reader, { note: 'ok to go', confirmOpenDefects: true }), ctx({ runId: failed.id }))).status).toBe(403);
    expect((await signOffRoute(call(maintainer, { note: 'ok to go', confirmOpenDefects: true }), ctx({ runId: failed.id }))).status).toBe(201);
    expect((await signOffRoute(call(owner, { note: 'again', confirmOpenDefects: true }), ctx({ runId: failed.id }))).status).toBe(409);
    const report = await (await getRunRoute(call(reader), ctx({ runId: failed.id }))).json();
    expect(report.signOff).toMatchObject({ signedById: maintainer, note: 'ok to go' });

    // Another Maintainer is not the signer and cannot manage the BU.
    const m2 = await createUser(`Reports Maintainer2 ${tag}`);
    await prisma.buMembership.create({ data: { buId, userId: m2, role: 'MAINTAINER' } });
    expect((await revokeRoute(call(m2, undefined, 'DELETE'), ctx({ runId: failed.id }))).status).toBe(403);
    expect((await revokeRoute(call(owner, undefined, 'DELETE'), ctx({ runId: failed.id }))).status).toBe(204);
    expect((await revokeRoute(call(owner, undefined, 'DELETE'), ctx({ runId: failed.id }))).status).toBe(404);
    // Re-signing after a revoke reuses the row.
    expect((await signOffRoute(call(maintainer, { note: 'second look', confirmOpenDefects: true }), ctx({ runId: failed.id }))).status).toBe(201);
    expect(await prisma.runSignOff.count({ where: { runId: failed.id } })).toBe(1);
    expect(await prisma.auditEvent.count({ where: { targetId: failed.id, action: { in: ['run.signedOff', 'run.signOffRevoked'] } } })).toBe(3);
    await prisma.user.delete({ where: { id: m2 } });
  });
});

describe('delete, restore and purge (P2 §5.3)', () => {
  it('soft delete hides the run; a RUNNING run cannot be deleted', async () => {
    const id = await freshRun();
    expect((await deleteRunRoute(call(reader, undefined, 'DELETE'), ctx({ runId: id }))).status).toBe(403);
    expect((await deleteRunRoute(call(maintainer, undefined, 'DELETE'), ctx({ runId: id }))).status).toBe(204);
    expect((await getRunRoute(call(owner), ctx({ runId: id }))).status).toBe(404);
    expect(await runRow(id)).toMatchObject({ deletedByUserId: maintainer });

    const running = await prisma.run.create({ data: { projectId, trigger: 'MANUAL', status: 'RUNNING', rawStatus: 'RUNNING', snapshot: {}, startedAt: new Date() } });
    expect((await deleteRunRoute(call(maintainer, undefined, 'DELETE'), ctx({ runId: running.id }))).status).toBe(409);
    await prisma.run.delete({ where: { id: running.id } });

    // Restore: System Admin only; then visible again.
    expect((await restoreRoute(call(owner, {}), ctx({ runId: id }))).status).toBe(403);
    expect((await restoreRoute(call(sysadmin, {}), ctx({ runId: id }))).status).toBe(200);
    expect((await getRunRoute(call(owner), ctx({ runId: id }))).status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { targetId: id, action: { in: ['report.deleted', 'report.restored'] } } })).toBe(2);
  }, 60_000);

  it('bulk delete is all or nothing across BUs', async () => {
    const mine = await freshRun();
    const foreignProject = await prisma.project.create({ data: { buId: otherBuId, name: `foreign-${tag}` } });
    const foreign = await prisma.run.create({ data: { projectId: foreignProject.id, trigger: 'MANUAL', status: 'FAILED', rawStatus: 'FAILED', snapshot: {}, startedAt: new Date(), finishedAt: new Date() } });
    expect((await bulkDeleteRoute(call(maintainer, { runIds: [mine, foreign.id] }))).status).toBe(404);
    expect((await runRow(mine)).deletedAt).toBeNull();
    const res = await bulkDeleteRoute(call(maintainer, { runIds: [mine] }));
    expect(await res.json()).toEqual({ deleted: 1 });
  }, 60_000);

  it('past retention: restore refused, the daily purge removes it with one report.purged per BU', async () => {
    const id = await freshRun();
    await prisma.run.update({ where: { id }, data: { deletedAt: new Date(Date.now() - 400 * 86_400_000) } });
    expect((await restoreRoute(call(sysadmin, {}), ctx({ runId: id }))).status).toBe(409);
    expect(await purgeDeletedRuns()).toBeGreaterThanOrEqual(1);
    expect(await prisma.run.findUnique({ where: { id } })).toBeNull();
    expect(await prisma.auditEvent.count({ where: { buId, action: 'report.purged' } })).toBe(1);
  }, 60_000);
});
