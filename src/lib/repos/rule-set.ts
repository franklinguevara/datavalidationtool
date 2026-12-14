import 'server-only';
import { prisma } from '@/lib/db';
import { ServiceError } from '@/lib/projects/errors';
import { parseRuleSet, type RuleIssue } from '@/lib/rules';
import { audit, type AuditCtx } from './audit';
import type { ProjectScope } from './scope';

/**
 * The project's rule set (rules demo: one YAML per project on `Project`, SPEC_MONITORS_AND_RULES §4.2
 * without versions). The YAML is Maintainer and above (`ruleSet:read`); audit details never carry it.
 */

export interface RuleSetDto {
  yaml: string | null;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
}

const actorId = (by: AuditCtx) => ('label' in by.actor ? (by.actor.userId ?? null) : (by.actor.user?.id ?? null));

export async function getRuleSet(projectId: string): Promise<RuleSetDto> {
  const p = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { ruleSetYaml: true, ruleSetUpdatedAt: true, ruleSetUpdatedById: true },
  });
  const user = p.ruleSetUpdatedById
    ? await prisma.user.findUnique({ where: { id: p.ruleSetUpdatedById }, select: { id: true, name: true } })
    : null;
  return {
    yaml: p.ruleSetYaml,
    updatedAt: p.ruleSetUpdatedAt?.toISOString() ?? null,
    updatedBy: p.ruleSetUpdatedById ? (user ?? { id: p.ruleSetUpdatedById, name: 'Deleted user' }) : null,
  };
}

/**
 * Saves (or, for empty text, removes) the rule set. Invalid YAML → 422 VALIDATION with the parser's
 * errors and warnings; nothing is stored. Audited in the same transaction.
 */
export async function saveRuleSet(scope: ProjectScope, yaml: string, by: AuditCtx): Promise<RuleSetDto & { warnings: RuleIssue[] }> {
  const remove = yaml.trim() === '';
  let warnings: RuleIssue[] = [];
  let details: { name: string | null; rules: number; lines: number } = { name: null, rules: 0, lines: 0 };
  if (!remove) {
    const parsed = parseRuleSet(yaml);
    if (!parsed.ok) {
      throw new ServiceError(422, 'VALIDATION', `The rule set has ${parsed.errors.length} error${parsed.errors.length === 1 ? '' : 's'}`, {
        errors: parsed.errors,
        warnings: parsed.warnings,
      });
    }
    warnings = parsed.warnings;
    details = { name: parsed.ruleSet.name, rules: parsed.ruleSet.rules.length, lines: yaml.split(/\r?\n/).length };
  }
  const userId = actorId(by);
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const before = await tx.project.findUniqueOrThrow({ where: { id: scope.projectId }, select: { ruleSetYaml: true } });
    await tx.project.update({
      where: { id: scope.projectId },
      data: { ruleSetYaml: remove ? null : yaml, ruleSetUpdatedAt: now, ruleSetUpdatedById: userId },
    });
    await audit(tx, {
      ...by,
      action: remove ? 'ruleSet.deleted' : 'ruleSet.updated',
      buId: scope.buId,
      target: { type: 'project', id: scope.projectId, label: scope.projectName },
      details: remove ? { hadRuleSet: before.ruleSetYaml !== null } : { ruleSetName: details.name, rules: details.rules, lines: details.lines, warnings: warnings.length },
    });
  });
  return { ...(await getRuleSet(scope.projectId)), warnings };
}
