import { expect } from 'vitest';
import { POST as createProjectRoute } from '@/app/api/projects/route';
import { POST as createConnectionRoute } from '@/app/api/projects/[id]/connections/route';
import { POST as createMonitorRoute } from '@/app/api/projects/[id]/monitors/route';
import { POST as createQuerySetRoute } from '@/app/api/projects/[id]/query-sets/route';
import { POST as createRuleSetRoute } from '@/app/api/projects/[id]/rule-sets/route';
import type { ConnectionConfig } from '@/lib/connectors';
import { as } from './personas';

/**
 * Builds a project the way a person does since MR5 (SPEC_MONITORS_AND_RULES §1, §12.2): create the
 * workspace, add two connections, upload a query set, optionally a rule set, then create a monitor —
 * every step through its API route, so the tests exercise the same authorization and audit paths.
 */
export interface WorkspaceSpec {
  buId: string;
  name: string;
  timezone?: string;
  description?: string | null;
  source: { connection: ConnectionConfig | Record<string, unknown>; label?: string; maxConcurrentQueries?: number };
  target: { connection: ConnectionConfig | Record<string, unknown>; label?: string; maxConcurrentQueries?: number };
  sourceFile: { fileName?: string; content: string };
  /** Omitted or null: the source file runs on both sides. */
  targetFile?: { fileName?: string; content: string } | null;
  querySetName?: string;
  /** Rule set YAML for the monitor (rule set named after the YAML's `name`, or "Rules"). */
  rulesYaml?: string;
  /** Monitor fields beyond the connections, query set and rule set; false = no monitor. */
  monitor?: Record<string, unknown> | false;
}

export interface Workspace {
  projectId: string;
  sourceConnectionId: string;
  targetConnectionId: string;
  querySetId: string;
  ruleSetId: string | null;
  monitorId: string | null;
}

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
const post = (userId: string, body: unknown) =>
  new Request('http://dvt.test/api', { method: 'POST', headers: as(userId, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) });

async function created(res: Response, what: string): Promise<{ id: string }> {
  expect(res.status, `${what}: ${await res.clone().text()}`).toBe(201);
  return res.json();
}

export async function createEmptyProject(userId: string, spec: Pick<WorkspaceSpec, 'buId' | 'name' | 'timezone' | 'description'>): Promise<string> {
  const body = { buId: spec.buId, name: spec.name, timezone: spec.timezone ?? 'UTC', ...(spec.description !== undefined ? { description: spec.description } : {}) };
  return (await created(await createProjectRoute(post(userId, body)), 'project')).id;
}

export async function addConnection(userId: string, projectId: string, name: string, connection: WorkspaceSpec['source']['connection'], maxConcurrentQueries = 3): Promise<string> {
  const body = { name, maxConcurrentQueries, connection: { label: name, ...connection } };
  return (await created(await createConnectionRoute(post(userId, body), ctx({ id: projectId })), `connection ${name}`)).id;
}

export async function addQuerySet(userId: string, projectId: string, name: string, sourceFile: WorkspaceSpec['sourceFile'], targetFile?: WorkspaceSpec['targetFile']): Promise<string> {
  const body = {
    name,
    sourceFile: { fileName: sourceFile.fileName ?? `${name}.sql`, content: sourceFile.content },
    targetFile: targetFile ? { fileName: targetFile.fileName ?? `${name}-target.sql`, content: targetFile.content } : null,
  };
  return (await created(await createQuerySetRoute(post(userId, body), ctx({ id: projectId })), `query set ${name}`)).id;
}

export async function addRuleSet(userId: string, projectId: string, yaml: string, name?: string): Promise<string> {
  const ruleSetName = name ?? /^name:\s*(.+)$/m.exec(yaml)?.[1]?.trim() ?? 'Rules';
  return (await created(await createRuleSetRoute(post(userId, { name: ruleSetName, yaml }), ctx({ id: projectId })), `rule set ${ruleSetName}`)).id;
}

export async function addMonitor(userId: string, projectId: string, body: Record<string, unknown>): Promise<string> {
  return (await created(await createMonitorRoute(post(userId, { timezone: 'UTC', ...body }), ctx({ id: projectId })), `monitor ${String(body.name)}`)).id;
}

export async function buildWorkspace(userId: string, spec: WorkspaceSpec): Promise<Workspace> {
  const projectId = await createEmptyProject(userId, spec);
  const sourceConnectionId = await addConnection(userId, projectId, spec.source.label ?? 'Source', spec.source.connection, spec.source.maxConcurrentQueries);
  const targetConnectionId = await addConnection(userId, projectId, spec.target.label ?? 'Target', spec.target.connection, spec.target.maxConcurrentQueries);
  const querySetId = await addQuerySet(userId, projectId, spec.querySetName ?? 'Default', spec.sourceFile, spec.targetFile);
  const ruleSetId = spec.rulesYaml ? await addRuleSet(userId, projectId, spec.rulesYaml) : null;
  const monitorId =
    spec.monitor === false
      ? null
      : await addMonitor(userId, projectId, {
          name: 'Default',
          sourceConnectionId,
          targetConnectionId,
          querySetId,
          ruleSetId,
          timezone: spec.timezone ?? 'UTC',
          ...spec.monitor,
        });
  return { projectId, sourceConnectionId, targetConnectionId, querySetId, ruleSetId, monitorId };
}
