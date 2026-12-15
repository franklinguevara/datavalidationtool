import 'server-only';
import type { WizardConnection, WizardQuerySet, WizardRuleSet } from '@/components/monitors/MonitorWizard';
import { connectionTarget } from '@/lib/format';
import { listConnections, listQuerySets, listRuleSets, monitorPeers } from '@/lib/repos/monitors';
import { listFlowDefinitions, projectType } from '@/lib/repos/flows';

/** What the monitor wizard picks from (MR §12.3): the project's connections (no secrets), query sets, rule sets and other monitors. */
export async function wizardData(projectId: string, monitorId: string | null) {
  const [conns, qsets, rsets, peers, flows, project] = await Promise.all([
    listConnections(projectId),
    listQuerySets(projectId),
    listRuleSets(projectId),
    monitorPeers(projectId, monitorId),
    listFlowDefinitions(projectId),
    projectType(projectId),
  ]);
  const connections: WizardConnection[] = conns.map((c) => ({ id: c.id, name: c.name ?? c.label, engine: c.engine, where: connectionTarget(c) }));
  const querySets: WizardQuerySet[] = qsets.map((q) => ({ id: q.id, name: q.name, version: q.version, checks: q.checks }));
  const ruleSets: WizardRuleSet[] = rsets.map((r) => ({ id: r.id, name: r.name, version: r.version }));
  return { connections, querySets, ruleSets, peers, projectType: project, flows };
}
