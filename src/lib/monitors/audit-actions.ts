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
] as const;

export type MonitorAuditAction = (typeof MONITOR_AUDIT_ACTIONS)[number];

/** Audit action names added by flow health (SPEC_FLOW_HEALTH §8). Same rules: same transaction, no secrets or SQL. */
export const FLOW_AUDIT_ACTIONS = [
  'flowDefinition.created',
  'flowDefinition.updated', // details: version, change note
  'flowDefinition.deleted',
  'flowInstance.statusChanged', // actor `system`
  'triage.assigned',
  'triage.updated',
  'triage.resolved',
  'triage.accepted',
  'readiness.exported',
  'readiness.configUpdated', // D-141: criteria YAML changed (flow:edit)
  'businessCalendar.updated', // D-141: workdays, holidays, zone, Delayed triage switch
  'projectType.changed',
  'flowInstance.purged', // actor `system`: flow retention (DVT_FLOW_RETENTION_DAYS), one per project with count and keys
] as const;

export type FlowAuditAction = (typeof FLOW_AUDIT_ACTIONS)[number];
