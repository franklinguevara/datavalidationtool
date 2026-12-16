import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { parseFlow } from '@/lib/flows/parse';
import { stopBoss } from '@/lib/jobs/boss';
import { FIXTURES, readFixture, root } from './helpers';
import { as, createUser, systemAdminId } from './personas';

// The directory is not called for real here: authorization is what is under test.
vi.mock('@/lib/directory/graph', async (orig) => ({
  ...(await orig<typeof import('@/lib/directory/graph')>()),
  searchDirectory: async () => [],
}));

/**
 * P2 §4 / §10: the authorization matrix. Every exported handler of every `src/app/api/**\/route.ts`
 * must have a case here (the route list is discovered from the filesystem), and every case is called
 * as every persona, against a project in the actor's BU and against one in another BU (IDOR).
 *
 *   401 = not signed in (anonymous, disabled user)
 *   404 = outside the actor's reach (other BU, unassigned project, no membership)
 *   403 = visible but not allowed (e.g. a Report Reader trying to run a report)
 *   ok  = any status other than 401/403/404 (the handler ran past authorization)
 */

const PERSONAS = ['SYSADMIN', 'OWNER', 'ADMIN', 'MAINTAINER', 'READER_ASSIGNED', 'READER_UNASSIGNED', 'OTHER_BU', 'NO_MEMBERSHIP', 'DISABLED', 'ANON'] as const;
type Persona = (typeof PERSONAS)[number];
type Expect = 'ok' | 401 | 403 | 404;

/** Which project or BU a case targets: `A` is the personas' BU (project A1 is assigned to READER_ASSIGNED), `B` is another BU. */
type Target = 'A' | 'B';

interface Fixtures {
  bu: Record<Target, { id: string; slug: string }>;
  project: Record<Target, string>;
  check: Record<Target, string>;
  run: Record<Target, string>;
  checkResult: Record<Target, string>;
  /** A value difference on the fixture check result (MR §8 decisions). */
  defect: Record<Target, string>;
  /** A monitor in each project (MR §13). */
  monitor: Record<Target, string>;
  /** A rule set in each project (MR §4.2). */
  ruleSet: Record<Target, string>;
  /** A BU-visible saved view in each BU. */
  view: Record<Target, string>;
  /** A flow definition used by the fixture monitor, and one order it tracks (FH §9). */
  flow: Record<Target, string>;
  flowInstance: Record<Target, string>;
  users: Record<Persona, string | null>;
  /** A user who is a MAINTAINER in both BUs (target of member changes) and one with no memberships. */
  memberOf: Record<Target, string>;
  candidate: string;
  owner: Record<Target, string>;
}

type Kind =
  | 'projectRead' // project:read / report:read / report:export (Readers: assigned only)
  | 'projectWrite' // project:update / delete / report:run / connection:test (no Readers)
  | 'buCreate' // project:create in a BU (Readers see the BU: 403)
  | 'buList' // project:read at BU level (any member)
  | 'utility' // holds project:create or project:update somewhere
  | 'signedIn' // any signed-in user
  | 'buAudit' // audit:read / audit:export in a BU (BU Owner/Admin)
  | 'globalAudit' // the whole audit log (System Admin)
  | 'sysAdminBu' // bu:update / bu:delete / bu:assignOwner (System Admin; BU members see the BU: 403)
  | 'sysAdminProject' // project:move (System Admin; who sees the project: 403)
  | 'buMembers' // member:* (BU Owner/Admin)
  | 'globalSys' // user:manageGlobal, bu:create (System Admin)
  | 'breakGlass' // system:manageAdmins (break-glass System Admin only)
  | 'directory' // user:readDirectory in any BU
  | 'public';

interface Helpers {
  /** A new project in the target BU, assigned to READER_ASSIGNED like the fixture projects. */
  project: () => Promise<string>;
  /** A new MAINTAINER membership in the target BU (its ID). */
  member: () => Promise<string>;
  /** A new active user with no memberships. */
  user: () => Promise<string>;
  /** A new finished run in the target project (FAILED, one check result). */
  run: () => Promise<string>;
  /** A new run signed off by the calling persona (a System Admin for anonymous callers). */
  signedRun: () => Promise<string>;
  /** A new soft-deleted run in the target project. */
  deletedRun: () => Promise<string>;
  /** A new acceptance rule in the target project. */
  rule: () => Promise<string>;
  /** A new comment by the calling persona on the target check result. */
  comment: () => Promise<string>;
  /** A new BU-visible saved view in the target BU. */
  view: () => Promise<string>;
  /** A new monitor in the target project. */
  monitor: () => Promise<string>;
  /** A new rule set no monitor uses, in the target project. */
  ruleSet: () => Promise<string>;
  /** A new workspace connection no monitor uses, in the target project. */
  connection: () => Promise<string>;
  /** A new query set no monitor uses, in the target project. */
  querySet: () => Promise<string>;
  /** A new OPEN rule suggestion in the target project. */
  suggestion: () => Promise<string>;
  /** A new flow definition no monitor uses and no order is tracked under, in the target project. */
  flow: () => Promise<string>;
}

interface Case {
  method: string;
  route: string; // path under src/app/api, as in the filesystem
  kind: Kind;
  /** Builds the request for a target; `h` makes fresh rows for destructive calls. */
  build: (fx: Fixtures, t: Target, h: Helpers) => Promise<{ params?: Record<string, string>; url?: string; body?: unknown }>;
}

const VIEW_DEF = { projectIds: 'ALL', timeRange: { kind: 'relative', last: '30d' } };
const SOURCE_SQL = readFixture('fixtures/checks/source_checks.sql');
const unreachable = { ...FIXTURES.sourcePg, host: '127.0.0.1', port: 1, label: 'Nowhere' };

const CASES: Case[] = [
  { method: 'GET', route: 'health', kind: 'public', build: async () => ({}) },
  { method: 'GET', route: 'me', kind: 'signedIn', build: async (fx, t) => ({ url: `/api/me?bu=${fx.bu[t].slug}` }) },
  { method: 'GET', route: 'bus', kind: 'signedIn', build: async () => ({}) },
  { method: 'POST', route: 'sql/parse', kind: 'utility', build: async () => ({ body: { source: SOURCE_SQL, target: null } }) },
  { method: 'POST', route: 'schedule/preview', kind: 'utility', build: async () => ({ body: { schedule: { type: 'DAILY', time: '06:00' }, timezone: 'UTC' } }) },
  { method: 'GET', route: 'audit', kind: 'buAudit', build: async (fx, t) => ({ url: `/api/audit?bu=${fx.bu[t].slug}` }) },
  { method: 'GET', route: 'audit', kind: 'globalAudit', build: async () => ({ url: '/api/audit' }) },
  { method: 'GET', route: 'audit/export.csv', kind: 'buAudit', build: async (fx, t) => ({ url: `/api/audit/export.csv?bu=${fx.bu[t].slug}` }) },
  { method: 'GET', route: 'audit/export.csv', kind: 'globalAudit', build: async () => ({ url: '/api/audit/export.csv' }) },
  { method: 'POST', route: 'bus', kind: 'globalSys', build: async (fx) => ({ body: { name: `Authz new ${tag} ${randomUUID().slice(0, 6)}`, owner: { userId: fx.candidate } } }) },
  { method: 'PATCH', route: 'bus/[id]', kind: 'sysAdminBu', build: async (fx, t) => ({ params: { id: fx.bu[t].id }, body: { description: 'matrix' } }) },
  // The BUs have projects, so an allowed delete ends in 409 BU_HAS_PROJECTS (nothing is deleted).
  { method: 'DELETE', route: 'bus/[id]', kind: 'sysAdminBu', build: async (fx, t) => ({ params: { id: fx.bu[t].id } }) },
  // Transferring to the current Owner ends in 400 NO_CHANGE once authorized.
  { method: 'POST', route: 'bus/[id]/owner', kind: 'sysAdminBu', build: async (fx, t) => ({ params: { id: fx.bu[t].id }, body: { userId: fx.owner[t], previousOwner: 'ADMIN' } }) },
  { method: 'GET', route: 'bus/[id]/members', kind: 'buMembers', build: async (fx, t) => ({ params: { id: fx.bu[t].id } }) },
  { method: 'POST', route: 'bus/[id]/members', kind: 'buMembers', build: async (fx, t) => ({ params: { id: fx.bu[t].id }, body: { userId: fx.candidate, role: 'MAINTAINER' } }) },
  {
    method: 'PATCH',
    route: 'bus/[id]/members/[memberId]',
    kind: 'buMembers',
    build: async (fx, t) => {
      const m = await prisma.buMembership.findUniqueOrThrow({ where: { buId_userId: { buId: fx.bu[t].id, userId: fx.memberOf[t] } } });
      return { params: { id: fx.bu[t].id, memberId: m.id }, body: { role: 'MAINTAINER' } };
    },
  },
  { method: 'DELETE', route: 'bus/[id]/members/[memberId]', kind: 'buMembers', build: async (fx, t, h) => ({ params: { id: fx.bu[t].id, memberId: await h.member() } }) },
  { method: 'GET', route: 'directory/users', kind: 'directory', build: async () => ({ url: '/api/directory/users?q=ann' }) },
  { method: 'GET', route: 'admin/users', kind: 'globalSys', build: async () => ({}) },
  { method: 'PATCH', route: 'admin/users/[id]', kind: 'globalSys', build: async (fx) => ({ params: { id: fx.candidate }, body: { status: 'ACTIVE' } }) },
  { method: 'DELETE', route: 'admin/users/[id]', kind: 'globalSys', build: async (_fx, _t, h) => ({ params: { id: await h.user() } }) },
  { method: 'POST', route: 'admin/system-admins/transfer', kind: 'breakGlass', build: async (fx) => ({ body: { userId: fx.candidate } }) },
  // Moving to the project's own BU ends in 400 NO_CHANGE once authorized.
  { method: 'POST', route: 'projects/[id]/duplicate', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: { name: `Copy ${randomUUID()}` } }) },
  { method: 'POST', route: 'projects/[id]/move', kind: 'sysAdminProject', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: { buId: fx.bu[t].id } }) },
  { method: 'GET', route: 'projects', kind: 'buList', build: async (fx, t) => ({ url: `/api/projects?bu=${fx.bu[t].slug}` }) },
  {
    method: 'POST',
    route: 'projects',
    kind: 'buCreate',
    build: async (fx, t) => ({
      body: {
        buId: fx.bu[t].id,
        name: `authz-create-${randomUUID()}`,
        timezone: 'UTC',
      },
    }),
  },
  {
    method: 'POST',
    route: 'connections/test',
    kind: 'buCreate', // unsaved connection: connection:test checked at the target BU
    build: async (fx, t) => ({ body: { buId: fx.bu[t].id, connection: unreachable } }),
  },
  { method: 'GET', route: 'projects/[id]', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'PATCH', route: 'projects/[id]', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: {} }) },
  { method: 'DELETE', route: 'projects/[id]', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.project() } }) },
  { method: 'POST', route: 'projects/[id]/runs', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.project() } }) },
  { method: 'GET', route: 'projects/[id]/runs', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'GET', route: 'runs/[runId]', kind: 'projectRead', build: async (fx, t) => ({ params: { runId: fx.run[t] } }) },
  { method: 'GET', route: 'runs/[runId]/defects.csv', kind: 'projectRead', build: async (fx, t) => ({ params: { runId: fx.run[t] } }) },
  { method: 'GET', route: 'runs/[runId]/report.json', kind: 'projectRead', build: async (fx, t) => ({ params: { runId: fx.run[t] } }) },
  {
    method: 'GET',
    route: 'runs/[runId]/checks/[checkResultId]/defects',
    kind: 'projectRead',
    build: async (fx, t) => ({ params: { runId: fx.run[t], checkResultId: fx.checkResult[t] } }),
  },
  // P2.7: accept, rules, comments, sign-off, delete, restore
  {
    method: 'POST',
    route: 'runs/[runId]/defects/accept',
    kind: 'projectWrite',
    build: async (fx, t) => ({ params: { runId: fx.run[t] }, body: { checkResultId: fx.checkResult[t], type: 'VALUE_MISMATCH', reason: 'matrix reason text' } }),
  },
  {
    method: 'POST',
    route: 'runs/[runId]/defects/unaccept',
    kind: 'projectWrite',
    build: async (fx, t) => ({ params: { runId: fx.run[t] }, body: { checkResultId: fx.checkResult[t], type: 'VALUE_MISMATCH' } }),
  },
  { method: 'GET', route: 'projects/[id]/acceptance-rules', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  {
    method: 'POST',
    route: 'projects/[id]/acceptance-rules',
    kind: 'projectWrite',
    build: async (fx, t) => ({ params: { id: fx.project[t] }, body: { checkName: 'row_count', defectType: 'VALUE_MISMATCH', reason: 'matrix reason text' } }),
  },
  { method: 'PATCH', route: 'projects/[id]/acceptance-rules/[ruleId]', kind: 'projectWrite', build: async (fx, t, h) => ({ params: { id: fx.project[t], ruleId: await h.rule() }, body: { enabled: false } }) },
  { method: 'DELETE', route: 'projects/[id]/acceptance-rules/[ruleId]', kind: 'projectWrite', build: async (fx, t, h) => ({ params: { id: fx.project[t], ruleId: await h.rule() } }) },
  // Rules demo: the YAML is Maintainer and above (ruleSet:read) — same grants as projectWrite.
  // MR3: monitors (monitor:read like project:read; create/update/delete/run without Readers).
  { method: 'GET', route: 'projects/[id]/monitors', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'POST', route: 'projects/[id]/monitors', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: await MONITOR_BODY(fx.monitor[t]) }) },
  { method: 'GET', route: 'monitors/[id]', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.monitor[t] } }) },
  { method: 'PUT', route: 'monitors/[id]', kind: 'projectWrite', build: async (_fx, _t, h) => { const id = await h.monitor(); return { params: { id }, body: await MONITOR_BODY(id) }; } },
  { method: 'DELETE', route: 'monitors/[id]', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.monitor() } }) },
  { method: 'GET', route: 'monitors/[id]/runs', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.monitor[t] } }) },
  // An allowed Run now creates a run (no worker here) and later personas get 409: both are past authorization.
  { method: 'POST', route: 'monitors/[id]/runs', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.monitor[t] }, body: {} }) },
  { method: 'GET', route: 'monitors/[id]/next-runs', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.monitor[t] } }) },
  // MR4: rule sets (YAML: ruleSet:* = Maintainer and above, like projectWrite), re-classification, match report.
  { method: 'GET', route: 'projects/[id]/rule-sets', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'POST', route: 'projects/[id]/rule-sets', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: { name: `matrix new ${randomUUID().slice(0, 8)}`, yaml: RULES_YAML } }) },
  { method: 'GET', route: 'rule-sets/[id]', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.ruleSet[t] } }) },
  { method: 'PUT', route: 'rule-sets/[id]', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.ruleSet[t] }, body: { description: `matrix ${randomUUID()}` } }) },
  { method: 'DELETE', route: 'rule-sets/[id]', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.ruleSet() } }) },
  { method: 'GET', route: 'rule-sets/[id]/versions', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.ruleSet[t] } }) },
  { method: 'POST', route: 'rule-sets/[id]/dry-run', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.ruleSet[t] }, body: { yaml: RULES_YAML, runId: fx.run[t] } }) },
  { method: 'POST', route: 'rule-sets/validate', kind: 'utility', build: async () => ({ body: { yaml: RULES_YAML } }) },
  // FH4: project type (System Admin), flows (flow:read like monitor:read, flow:edit like ruleSet:*), board, order page.
  { method: 'PUT', route: 'projects/[id]/type', kind: 'sysAdminProject', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: { type: 'MIGRATION_VALIDATION' } }) },
  { method: 'GET', route: 'projects/[id]/flows', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  // The fixture projects are migration validation projects: an allowed create ends in 409 NOT_PARALLEL_PROJECT.
  { method: 'POST', route: 'projects/[id]/flows', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: { yaml: flowYaml(`matrix_${randomUUID().slice(0, 8)}`) } }) },
  { method: 'GET', route: 'flows/[id]', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.flow[t] } }) },
  { method: 'PUT', route: 'flows/[id]', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.flow[t] }, body: { yaml: flowYaml(`matrix_flow_${t.toLowerCase()}`), changeNote: 'matrix' } }) },
  { method: 'DELETE', route: 'flows/[id]', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.flow() } }) },
  { method: 'GET', route: 'flows/[id]/versions', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.flow[t] } }) },
  { method: 'POST', route: 'flows/validate', kind: 'utility', build: async () => ({ body: { yaml: flowYaml('matrix_validate') } }) },
  { method: 'GET', route: 'projects/[id]/flow-board', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] }, url: `/api/projects/${fx.project[t]}/flow-board?status=BROKEN&attr.region=AK` }) },
  { method: 'GET', route: 'flow-instances/[id]', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.flowInstance[t] } }) },
  // FH5: triage (triage:update like defect:setTier, no Readers), readiness (flow:read; criteria flow:edit; exports
  // readiness:export like report:export, Readers of assigned projects), business calendar (flow:read / flow:edit).
  { method: 'PATCH', route: 'flow-instances/[id]/triage', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.flowInstance[t] }, body: { notes: `matrix ${randomUUID().slice(0, 8)}` } }) },
  // An allowed bulk change ends in 409 SELECTION_CHANGED (the confirmed count does not match): past authorization.
  { method: 'POST', route: 'flow-instances/bulk-triage', kind: 'projectWrite', build: async (fx, t) => ({ body: { projectId: fx.project[t], filter: { view: 'all' }, set: { causeCategory: 'other' }, expected: 999 } }) },
  { method: 'GET', route: 'projects/[id]/readiness', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'PUT', route: 'projects/[id]/readiness', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: { yaml: null } }) },
  { method: 'GET', route: 'projects/[id]/readiness/export.csv', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'GET', route: 'projects/[id]/readiness/export.pdf', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'GET', route: 'projects/[id]/business-calendar', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'PUT', route: 'projects/[id]/business-calendar', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: { workdays: [1, 2, 3, 4, 5], holidays: [], timezone: 'UTC' } }) },
  // MR5: workspace connections (summary like project:read, no secrets; writes without Readers) and query sets (no Readers).
  { method: 'GET', route: 'projects/[id]/connections', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'POST', route: 'projects/[id]/connections', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: CONNECTION_BODY() }) },
  { method: 'GET', route: 'connections/[id]', kind: 'projectRead', build: async (_fx, _t, h) => ({ params: { id: await h.connection() } }) },
  { method: 'PUT', route: 'connections/[id]', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.connection() }, body: CONNECTION_BODY() }) },
  { method: 'DELETE', route: 'connections/[id]', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.connection() } }) },
  { method: 'GET', route: 'connections/[id]/slots', kind: 'projectRead', build: async (_fx, _t, h) => ({ params: { id: await h.connection() } }) },
  { method: 'GET', route: 'projects/[id]/query-sets', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'POST', route: 'projects/[id]/query-sets', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] }, body: QUERY_SET_BODY() }) },
  { method: 'GET', route: 'query-sets/[id]', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.querySet() } }) },
  { method: 'PUT', route: 'query-sets/[id]', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.querySet() }, body: { description: 'matrix' } }) },
  { method: 'DELETE', route: 'query-sets/[id]', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.querySet() } }) },
  { method: 'GET', route: 'query-sets/[id]/versions', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.querySet() } }) },
  // The fixture run has no monitor: an allowed call ends in 422 NO_MONITOR (past authorization).
  // MR6: analyst decisions (defect:setTier) and rule suggestions (suggestion:review) — Maintainer and above.
  { method: 'POST', route: 'runs/[runId]/decisions', kind: 'projectWrite', build: async (fx, t) => ({ params: { runId: fx.run[t] }, body: { samePatternOf: fx.defect[t], toTier: 'EXPECTED', reason: 'matrix reason text' } }) },
  { method: 'GET', route: 'projects/[id]/suggestions', kind: 'projectWrite', build: async (fx, t) => ({ params: { id: fx.project[t] } }) },
  { method: 'POST', route: 'suggestions/[id]/accept', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.suggestion() }, body: { ruleSetId: await h.ruleSet() } }) },
  { method: 'POST', route: 'suggestions/[id]/dismiss', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.suggestion() }, body: { reason: 'matrix reason text' } }) },
  { method: 'POST', route: 'suggestions/[id]/snooze', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { id: await h.suggestion() }, body: {} }) },
  { method: 'POST', route: 'runs/[runId]/reclassify', kind: 'projectWrite', build: async (fx, t) => ({ params: { runId: fx.run[t] }, body: { dryRun: true } }) },
  { method: 'GET', route: 'runs/[runId]/match-report', kind: 'projectRead', build: async (fx, t) => ({ params: { runId: fx.run[t] } }) },
  { method: 'GET', route: 'runs/[runId]/matched-keys.csv', kind: 'projectRead', build: async (fx, t) => ({ params: { runId: fx.run[t] }, url: `/api/runs/${fx.run[t]}/matched-keys.csv?check=${fx.checkResult[t]}` }) },
  { method: 'GET', route: 'check-results/[id]/comments', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.checkResult[t] } }) },
  { method: 'POST', route: 'check-results/[id]/comments', kind: 'projectRead', build: async (fx, t) => ({ params: { id: fx.checkResult[t] }, body: { body: 'matrix comment' } }) },
  { method: 'PATCH', route: 'comments/[id]', kind: 'projectRead', build: async (_fx, _t, h) => ({ params: { id: await h.comment() }, body: { body: 'edited' } }) },
  { method: 'DELETE', route: 'comments/[id]', kind: 'projectRead', build: async (_fx, _t, h) => ({ params: { id: await h.comment() } }) },
  { method: 'POST', route: 'runs/[runId]/sign-off', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { runId: await h.run() }, body: { note: 'matrix sign-off', confirmOpenDefects: true } }) },
  { method: 'DELETE', route: 'runs/[runId]/sign-off', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { runId: await h.signedRun() } }) },
  { method: 'DELETE', route: 'runs/[runId]', kind: 'projectWrite', build: async (_fx, _t, h) => ({ params: { runId: await h.run() } }) },
  { method: 'POST', route: 'runs/bulk-delete', kind: 'projectWrite', build: async (_fx, _t, h) => ({ body: { runIds: [await h.run()] } }) },
  // P2.8: saved views (view:read for every member; create/update/delete for Maintainers and above)
  { method: 'GET', route: 'bus/[id]/views', kind: 'buList', build: async (fx, t) => ({ params: { id: fx.bu[t].id } }) },
  {
    method: 'POST',
    route: 'bus/[id]/views',
    kind: 'buCreate',
    build: async (fx, t) => ({ params: { id: fx.bu[t].id }, body: { name: `matrix view ${randomUUID().slice(0, 8)}`, definition: { projectIds: 'ALL', timeRange: { kind: 'relative', last: '7d' } } } }),
  },
  { method: 'GET', route: 'views/[id]', kind: 'buList', build: async (fx, t) => ({ params: { id: fx.view[t] } }) },
  { method: 'PATCH', route: 'views/[id]', kind: 'buCreate', build: async (fx, t) => ({ params: { id: fx.view[t] }, body: { description: 'matrix' } }) },
  { method: 'DELETE', route: 'views/[id]', kind: 'buCreate', build: async (_fx, _t, h) => ({ params: { id: await h.view() } }) },
  { method: 'GET', route: 'views/[id]/data', kind: 'buList', build: async (fx, t) => ({ params: { id: fx.view[t] } }) },
  { method: 'GET', route: 'views/[id]/export.csv', kind: 'buList', build: async (fx, t) => ({ params: { id: fx.view[t] }, url: `/api/views/${fx.view[t]}/export.csv?widget=runsList` }) },
  { method: 'POST', route: 'admin/runs/[runId]/restore', kind: 'sysAdminProject', build: async (_fx, _t, h) => ({ params: { runId: await h.deletedRun() } }) },
];

/** Routes that do not go through src/lib/authz, with the reason (each is tested elsewhere). */
const EXEMPT: Record<string, string> = {
  'auth/[...all] GET': 'Better Auth handler: sign-in endpoints are public by design; allowlist and hooks tested in auth.test.ts',
  'auth/[...all] POST': 'Better Auth handler: sign-in endpoints are public by design; allowlist and hooks tested in auth.test.ts',
};

/** Expected outcome for a persona, by case kind and target (A = personas' BU, B = another BU). */
function expected(kind: Kind, p: Persona, t: Target): Expect {
  if (kind === 'public') return 'ok';
  if (p === 'ANON' || p === 'DISABLED') return 401;
  if (kind === 'breakGlass') return 403; // the test System Admin is the Entra one
  if (kind === 'signedIn' || p === 'SYSADMIN') return 'ok';
  if (kind === 'globalAudit' || kind === 'globalSys') return 403;
  if (kind === 'directory') return p === 'OWNER' || p === 'ADMIN' || p === 'OTHER_BU' ? 'ok' : 403;
  if (kind === 'utility') return ['OWNER', 'ADMIN', 'MAINTAINER', 'OTHER_BU'].includes(p) ? 'ok' : 403;

  const home: Target | null = p === 'OTHER_BU' ? 'B' : p === 'NO_MEMBERSHIP' ? null : 'A';
  if (home !== t) return 404;
  const writer = ['OWNER', 'ADMIN', 'MAINTAINER', 'OTHER_BU'].includes(p);
  switch (kind) {
    case 'buList':
      return 'ok';
    case 'buCreate':
      return writer ? 'ok' : 403;
    case 'sysAdminBu':
      return 403;
    case 'sysAdminProject':
      return writer || p === 'READER_ASSIGNED' ? 403 : 404;
    case 'buMembers':
      return p === 'OWNER' || p === 'ADMIN' || p === 'OTHER_BU' ? 'ok' : 403;
    case 'buAudit':
      return p === 'OWNER' || p === 'ADMIN' || p === 'OTHER_BU' ? 'ok' : 403;
    case 'projectRead':
      return writer || p === 'READER_ASSIGNED' ? 'ok' : 404;
    case 'projectWrite':
      return writer ? 'ok' : p === 'READER_ASSIGNED' ? 403 : 404;
  }
}

function discoverRoutes(): string[] {
  const apiDir = path.join(root, 'src/app/api');
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name === 'route.ts') {
        const rel = path.relative(apiDir, dir).split(path.sep).join('/');
        for (const m of readFileSync(full, 'utf8').matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) out.push(`${rel} ${m[1]}`);
      }
    }
  };
  walk(apiDir);
  return out.sort();
}

const tag = randomUUID().slice(0, 8);
const fx = {} as Fixtures;
const createdProjects: string[] = [];

/** Two connections, a query set and a monitor in the project (no secrets: never run for real here). */
async function makeMonitor(projectId: string): Promise<string> {
  const suffix = randomUUID().slice(0, 6);
  const conn = (n: string) => prisma.connection.create({ data: { projectId, name: `${n} ${suffix}`, label: n, engine: 'POSTGRES', host: '127.0.0.1', port: 1, database: 'none', username: 'none' } });
  const [src, tgt] = await Promise.all([conn('Matrix source'), conn('Matrix target')]);
  const file = '-- @check: matrix_ping\nSELECT 1 AS n;\n';
  const qs = await prisma.querySet.create({ data: { projectId, name: `matrix ${suffix}`, sourceFileName: 'm.sql', sourceFile: file } });
  const m = await prisma.monitor.create({
    data: { projectId, name: `Matrix monitor ${suffix}`, sourceConnectionId: src.id, targetConnectionId: tgt.id, querySetId: qs.id, checkSelection: 'ALL', cronExpressions: [] },
  });
  return m.id;
}

const RULES_YAML = 'version: 1\nname: matrix\nrules:\n  - name: Everything\n    when: {}\n    tier: review\n';
async function makeRuleSet(projectId: string): Promise<string> {
  const name = `matrix ${randomUUID().slice(0, 8)}`;
  const rs = await prisma.ruleSet.create({
    data: { projectId, name, yaml: RULES_YAML, parsed: {}, versions: { create: { version: 1, yaml: RULES_YAML } } },
  });
  return rs.id;
}

const FLOW_YAML = readFixture('fixtures/flows/flow.yaml');
const flowYaml = (name: string) => FLOW_YAML.replace(/^flow: fuel_order$/m, `flow: ${name}`);
async function makeFlow(projectId: string, name = `matrix_${randomUUID().slice(0, 8).replace(/-/g, '')}`): Promise<string> {
  const r = parseFlow(flowYaml(name));
  if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
  const yaml = flowYaml(name);
  return (await prisma.flowDefinition.create({ data: { projectId, name, yaml, parsed: r.flow as object, versions: { create: { version: 1, yaml } } } })).id;
}

const CONNECTION_BODY = () => ({
  name: `Matrix conn ${randomUUID().slice(0, 8)}`,
  maxConcurrentQueries: 1,
  connection: { label: 'Matrix', engine: 'POSTGRES', host: '127.0.0.1', port: 1, database: 'none', username: 'none', password: 'matrix-secret' },
});
const QUERY_SET_BODY = () => ({ name: `matrix qs ${randomUUID().slice(0, 8)}`, sourceFile: { fileName: 'm.sql', content: '-- @check: matrix_ping\nSELECT 1 AS n;\n' } });
const makeConnection = async (projectId: string) =>
  (await prisma.connection.create({ data: { projectId, name: `matrix c ${randomUUID().slice(0, 8)}`, label: 'Matrix', engine: 'POSTGRES', host: '127.0.0.1', port: 1, database: 'none', username: 'none' } })).id;
const makeQuerySet = async (projectId: string) =>
  (await prisma.querySet.create({ data: { projectId, name: `matrix q ${randomUUID().slice(0, 8)}`, sourceFileName: 'm.sql', sourceFile: '-- @check: matrix_ping\nSELECT 1 AS n;\n' } })).id;

const MONITOR_BODY = (fxMonitor: string) =>
  prisma.monitor.findUniqueOrThrow({ where: { id: fxMonitor } }).then((m) => ({
    name: `Matrix copy ${randomUUID().slice(0, 6)}`,
    sourceConnectionId: m.sourceConnectionId,
    targetConnectionId: m.targetConnectionId,
    querySetId: m.querySetId,
    timezone: 'UTC',
  }));

const makeSuggestion = async (projectId: string) => {
  const name = `matrix suggestion ${randomUUID().slice(0, 8)}`;
  const s = await prisma.ruleSuggestion.create({
    data: {
      projectId,
      checkName: 'row_count',
      column: name,
      pattern: 'eq:trim',
      proposedTier: 'EXPECTED',
      proposedYaml: `- name: "${name}"\n  when: { checks: [row_count] }\n  equal_after: [trim]\n  tier: expected\n`,
      evidenceCount: 5,
      runCount: 2,
      exampleDecisionIds: [],
      impactPreview: {},
      targetRuleSetIds: [],
    },
  });
  return s.id;
};

async function makeProject(buId: string, name: string): Promise<{ projectId: string; checkId: string; runId: string; checkResultId: string; defectId: string }> {
  const project = await prisma.project.create({ data: { buId, name: `${name}-${tag}-${randomUUID().slice(0, 6)}` } });
  createdProjects.push(project.id);
  const qs = await prisma.querySet.create({ data: { projectId: project.id, name: 'Default', sourceFileName: 'm.sql', sourceFile: '-- @check: row_count\nSELECT 1 AS n;\n' } });
  const check = await prisma.check.create({ data: { projectId: project.id, querySetId: qs.id, name: 'row_count', sourceSql: 'SELECT 1 AS n', targetSql: 'SELECT 1 AS n', sortOrder: 0 } });
  const run = await prisma.run.create({
    data: { projectId: project.id, trigger: 'MANUAL', status: 'NEEDS_REVIEW', rawStatus: 'NEEDS_REVIEW', snapshot: {}, startedAt: new Date(), finishedAt: new Date() },
  });
  const cr = await prisma.checkResult.create({ data: { runId: run.id, checkName: 'row_count', status: 'REVIEW', rawStatus: 'REVIEW' } });
  await prisma.checkMatchedKeys.create({ data: { checkResultId: cr.id, keyColumns: ['id'], keys: [['1'], ['2']] } });
  const defect = await prisma.defect.create({ data: { checkResultId: cr.id, type: 'VALUE_MISMATCH', column: 'n', sourceValue: 'a ', targetValue: 'a', tier: 'REVIEW' } });
  return { projectId: project.id, checkId: check.id, runId: run.id, checkResultId: cr.id, defectId: defect.id };
}

beforeAll(async () => {
  for (const t of ['A', 'B'] as const) {
    const bu = await prisma.businessUnit.create({ data: { name: `Authz ${t} ${tag}`, slug: `authz-${t.toLowerCase()}-${tag}` } });
    fx.bu = { ...fx.bu, [t]: { id: bu.id, slug: bu.slug } } as Fixtures['bu'];
    const p = await makeProject(bu.id, `authz-${t}`);
    fx.project = { ...fx.project, [t]: p.projectId } as Fixtures['project'];
    fx.check = { ...fx.check, [t]: p.checkId } as Fixtures['check'];
    fx.run = { ...fx.run, [t]: p.runId } as Fixtures['run'];
    fx.checkResult = { ...fx.checkResult, [t]: p.checkResultId } as Fixtures['checkResult'];
    fx.defect = { ...fx.defect, [t]: p.defectId } as Fixtures['defect'];
    fx.monitor = { ...fx.monitor, [t]: await makeMonitor(p.projectId) } as Fixtures['monitor'];
    fx.ruleSet = { ...fx.ruleSet, [t]: await makeRuleSet(p.projectId) } as Fixtures['ruleSet'];
    const flowId = await makeFlow(p.projectId, `matrix_flow_${t.toLowerCase()}`);
    await prisma.monitor.update({ where: { id: fx.monitor[t] }, data: { flowDefinitionId: flowId } });
    fx.flow = { ...fx.flow, [t]: flowId } as Fixtures['flow'];
    const instance = await prisma.flowInstance.create({
      data: { projectId: p.projectId, monitorId: fx.monitor[t], flowName: `matrix_flow_${t.toLowerCase()}`, flowVersion: 1, flowKey: `K-${t}`, startedAt: new Date(), status: 'BROKEN', tier: 'EXTREME', triage: { create: { status: 'OPEN' } } },
    });
    fx.flowInstance = { ...fx.flowInstance, [t]: instance.id } as Fixtures['flowInstance'];
  }
  const users: Partial<Record<Persona, string | null>> = { SYSADMIN: await systemAdminId(), ANON: null };
  const member = async (p: Persona, buId: string, role: 'OWNER' | 'ADMIN' | 'MAINTAINER' | 'READER', status: 'ACTIVE' | 'DISABLED' = 'ACTIVE') => {
    users[p] = await createUser(`authz ${p} ${tag}`, status);
    await prisma.buMembership.create({ data: { buId, userId: users[p]!, role } });
  };
  await member('OWNER', fx.bu.A.id, 'OWNER');
  await member('ADMIN', fx.bu.A.id, 'ADMIN');
  await member('MAINTAINER', fx.bu.A.id, 'MAINTAINER');
  await member('READER_ASSIGNED', fx.bu.A.id, 'READER');
  await prisma.projectAccess.create({ data: { projectId: fx.project.A, userId: users.READER_ASSIGNED! } });
  await member('READER_UNASSIGNED', fx.bu.A.id, 'READER');
  await member('OTHER_BU', fx.bu.B.id, 'OWNER');
  await member('DISABLED', fx.bu.A.id, 'MAINTAINER', 'DISABLED');
  users.NO_MEMBERSHIP = await createUser(`authz NO_MEMBERSHIP ${tag}`);
  fx.users = users as Fixtures['users'];
  for (const t of ['A', 'B'] as const) {
    const v = await prisma.savedView.create({ data: { buId: fx.bu[t].id, name: `matrix view ${t}`, definition: VIEW_DEF, createdById: users.SYSADMIN! } });
    fx.view = { ...fx.view, [t]: v.id } as Fixtures['view'];
  }
  fx.owner = { A: users.OWNER!, B: users.OTHER_BU! };
  fx.candidate = await createUser(`authz candidate ${tag}`);
  const both = await createUser(`authz member-of-both ${tag}`);
  await prisma.buMembership.createMany({ data: [fx.bu.A.id, fx.bu.B.id].map((buId) => ({ buId, userId: both, role: 'MAINTAINER' as const })) });
  fx.memberOf = { A: both, B: both };
}, 60_000);

afterAll(async () => {
  const created = await prisma.businessUnit.findMany({ where: { name: { startsWith: `Authz new ${tag}` } }, select: { id: true } });
  const ids = [...Object.values(fx.bu ?? {}).map((b) => b.id), ...created.map((b) => b.id)];
  await prisma.project.deleteMany({ where: { buId: { in: ids } } });
  await prisma.businessUnit.deleteMany({ where: { id: { in: ids } } });
  const userIds = Object.entries(fx.users ?? {})
    .filter(([p, id]) => id && p !== 'SYSADMIN')
    .map(([, id]) => id!);
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.user.deleteMany({ where: { name: { contains: tag } } });
  await stopBoss();
  await prisma.$disconnect();
});

describe('authorization matrix (P2 §4, §10)', () => {
  it('covers every API route handler discovered on disk', () => {
    const covered = new Set([...CASES.map((c) => `${c.route} ${c.method}`), ...Object.keys(EXEMPT)]);
    const missing = discoverRoutes().filter((r) => !covered.has(r));
    expect(missing, 'add these handlers to CASES in authz-matrix.test.ts').toEqual([]);
    const stale = [...covered].filter((r) => !discoverRoutes().includes(r));
    expect(stale, 'these cases name handlers that no longer exist').toEqual([]);
  });

  for (const c of CASES) {
    const targets: Target[] = ['public', 'signedIn', 'utility', 'globalAudit', 'globalSys', 'breakGlass', 'directory'].includes(c.kind) ? ['A'] : ['A', 'B'];
    for (const t of targets) {
      it(`${c.method} /api/${c.route} [${c.kind}]${targets.length > 1 ? ` (project/BU ${t})` : ''}`, async () => {
        const mod = (await import(path.join(root, 'src/app/api', c.route, 'route.ts'))) as Record<string, (req: Request, ctx: unknown) => Promise<Response>>;
        const handler = mod[c.method];
        const got: Record<string, Expect | number> = {};
        const want: Record<string, Expect> = {};
        const newRun = async () => {
          const run = await prisma.run.create({
            data: { projectId: fx.project[t], trigger: 'MANUAL', status: 'NEEDS_REVIEW', rawStatus: 'NEEDS_REVIEW', snapshot: {}, startedAt: new Date(), finishedAt: new Date() },
          });
          await prisma.checkResult.create({ data: { runId: run.id, checkName: 'row_count', status: 'REVIEW', rawStatus: 'REVIEW' } });
          return run.id;
        };
        for (const p of PERSONAS) {
          const h: Helpers = {
            project: async () => {
              const { projectId } = await makeProject(fx.bu[t].id, `authz-fresh-${p}`);
              await prisma.projectAccess.create({ data: { projectId, userId: fx.users.READER_ASSIGNED! } });
              return projectId;
            },
            member: async () => (await prisma.buMembership.create({ data: { buId: fx.bu[t].id, userId: await createUser(`authz member ${tag}`), role: 'MAINTAINER' } })).id,
            user: () => createUser(`authz deletable ${tag}`),
            run: newRun,
            signedRun: async () => {
              const runId = await newRun();
              await prisma.runSignOff.create({ data: { runId, signedById: fx.users[p] ?? fx.users.SYSADMIN!, note: 'matrix' } });
              return runId;
            },
            deletedRun: async () => {
              const runId = await newRun();
              await prisma.run.update({ where: { id: runId }, data: { deletedAt: new Date() } });
              return runId;
            },
            rule: async () =>
              (await prisma.acceptanceRule.create({ data: { projectId: fx.project[t], checkName: 'row_count', defectType: 'VALUE_MISMATCH', reason: 'matrix', createdById: fx.users.SYSADMIN! } })).id,
            view: async () =>
              (await prisma.savedView.create({ data: { buId: fx.bu[t].id, name: `matrix fresh ${randomUUID()}`, definition: VIEW_DEF, createdById: fx.users.SYSADMIN! } })).id,
            comment: async () =>
              (await prisma.defectComment.create({ data: { checkResultId: fx.checkResult[t], authorId: fx.users[p] ?? fx.users.SYSADMIN!, body: 'mine' } })).id,
            monitor: () => makeMonitor(fx.project[t]),
            ruleSet: () => makeRuleSet(fx.project[t]),
            connection: () => makeConnection(fx.project[t]),
            querySet: () => makeQuerySet(fx.project[t]),
            suggestion: () => makeSuggestion(fx.project[t]),
            flow: () => makeFlow(fx.project[t]),
          };
          const r = await c.build(fx, t, h);
          const url = `http://dvt.test${r.url ?? `/api/${c.route}`}`;
          const headers = as(fx.users[p], r.body !== undefined ? { 'Content-Type': 'application/json' } : {});
          const req = new Request(url, { method: c.method, headers, body: r.body !== undefined ? JSON.stringify(r.body) : undefined });
          const res = await handler(req, { params: Promise.resolve(r.params ?? {}) });
          const s = res.status;
          got[p] = s === 401 || s === 403 || s === 404 ? s : 'ok';
          want[p] = expected(c.kind, p, t);
          if (got[p] === 'ok' && s >= 500) got[p] = s; // a crash is never a pass
        }
        expect(got).toEqual(want);
      }, 60_000);
    }
  }

  it('never lets a body buId or a client-supplied project override the stored scope (IDOR)', async () => {
    // A BU-A Owner names their own BU in the body but a BU-B project in the path: the path's project wins → 404.
    const owner = fx.users.OWNER;
    const { PATCH } = await import('@/app/api/projects/[id]/route');
    const res = await PATCH(
      new Request('http://dvt.test/api', { method: 'PATCH', headers: as(owner, { 'Content-Type': 'application/json' }), body: JSON.stringify({ buId: fx.bu.A.id, description: 'hijacked' }) }),
      { params: Promise.resolve({ id: fx.project.B }) },
    );
    expect(res.status).toBe(404);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: fx.project.B } })).description).not.toBe('hijacked');
    // A monitor in project A that names project B's connections and query set: rejected, nothing created.
    const foreign = await prisma.monitor.findUniqueOrThrow({ where: { id: fx.monitor.B } });
    const { POST: createMonitor } = await import('@/app/api/projects/[id]/monitors/route');
    const r2 = await createMonitor(
      new Request('http://dvt.test/api', {
        method: 'POST',
        headers: as(owner, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ name: `IDOR ${tag}`, sourceConnectionId: foreign.sourceConnectionId, targetConnectionId: foreign.targetConnectionId, querySetId: foreign.querySetId, timezone: 'UTC' }),
      }),
      { params: Promise.resolve({ id: fx.project.A }) },
    );
    expect(r2.status).toBe(400);
    expect(await prisma.monitor.count({ where: { name: `IDOR ${tag}` } })).toBe(0);
    // A check result of run B addressed through run A.
    const { GET: defects } = await import('@/app/api/runs/[runId]/checks/[checkResultId]/defects/route');
    const r3 = await defects(new Request('http://dvt.test/api', { headers: as(owner) }), { params: Promise.resolve({ runId: fx.run.A, checkResultId: fx.checkResult.B }) });
    expect(r3.status).toBe(404);
    // Testing a saved connection of project B.
    const { POST: test } = await import('@/app/api/connections/test/route');
    const r4 = await test(
      new Request('http://dvt.test/api', { method: 'POST', headers: as(owner, { 'Content-Type': 'application/json' }), body: JSON.stringify({ connectionId: foreign.sourceConnectionId, buId: fx.bu.A.id, connection: unreachable }) }),
    );
    expect(r4.status).toBe(404);
  });

  it('hides deleted runs from everyone except restore (404)', async () => {
    await prisma.run.update({ where: { id: fx.run.A }, data: { deletedAt: new Date() } });
    try {
      const { GET } = await import('@/app/api/runs/[runId]/route');
      const res = await GET(new Request('http://dvt.test/api', { headers: as(fx.users.SYSADMIN) }), { params: Promise.resolve({ runId: fx.run.A }) });
      expect(res.status).toBe(404);
    } finally {
      await prisma.run.update({ where: { id: fx.run.A }, data: { deletedAt: null } });
    }
  });
});
