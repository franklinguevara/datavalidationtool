import 'server-only';
import type { WizardConnection, WizardQuerySet, WizardRuleSet } from '@/components/monitors/MonitorWizard';
import { connectionTarget } from '@/lib/format';
import { listConnections, listQuerySets, listRuleSets, monitorPeers } from '@/lib/repos/monitors';

/** What the monitor wizard picks from (MR §12.3): the project's connections (no secrets), query sets, rule sets and other monitors. */
export async function wizardData(projectId: string, monitorId: string | null) {
  const [conns, qsets, rsets, peers] = await Promise.all([listConnections(projectId), listQuerySets(projectId), listRuleSets(projectId), monitorPeers(projectId, monitorId)]);
  const connections: WizardConnection[] = conns.map((c) => ({ id: c.id, name: c.name ?? c.label, engine: c.engine, where: connectionTarget(c) }));
  const querySets: WizardQuerySet[] = qsets.map((q) => ({ id: q.id, name: q.name, version: q.version, checks: q.checks }));
  const ruleSets: WizardRuleSet[] = rsets.map((r) => ({ id: r.id, name: r.name, version: r.version }));
  return { connections, querySets, ruleSets, peers };
}
