/**
 * Audit action names added by monitors & rules (SPEC_MONITORS_AND_RULES §0.3). Each is written in the
 * same transaction as its change (P2 §6). Details never contain secrets, SQL or rule YAML: only names,
 * versions, counts and change notes. Pure module.
 */
export const MONITOR_AUDIT_ACTIONS = [
  'connection.created',
  'connection.updated',
  'connection.deleted',
  'querySet.created',
  'querySet.updated', // details: version
  'querySet.deleted',
  'ruleSet.created',
  'ruleSet.updated', // details: version, change note (the demo already writes ruleSet.updated/deleted, D-106)
  'ruleSet.deleted',
  'ruleSet.dryRun',
  'monitor.created',
  'monitor.updated',
  'monitor.deleted',
  'monitor.enabled',
  'monitor.disabled',
  'monitor.runStarted', // manual or chained; scheduled runs use actor `system`
  'run.notReady',
  'run.reclassified',
  'defect.tierSet', // single and bulk
  'suggestion.accepted',
  'suggestion.dismissed',
  'suggestion.snoozed',
  'project.migratedToMonitors', // scripts/migrate-to-monitors.ts, actor `system`, one per project
] as const;

export type MonitorAuditAction = (typeof MONITOR_AUDIT_ACTIONS)[number];
