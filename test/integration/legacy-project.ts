import { prisma } from '@/lib/db';
import { pairStoredFiles } from '@/lib/projects/pairing';
import { connectionData } from '@/lib/repos/projects';
import { connectionInputSchema } from '@/lib/validation/connection';
import { toCronExpressions, type ScheduleConfig } from '@/lib/schedule';

/**
 * A project as Phase 2 stored it (before monitors, D-130): source/target connections carrying their
 * queries files, project-level checks, schedule and rule set YAML. Since MR5 nothing in the app writes
 * this shape; it exists only in databases that have not run migrate-to-monitors yet, which is what
 * the migration tests need to start from.
 */
export async function seedLegacyProject(spec: {
  buId: string;
  name: string;
  timezone?: string;
  schedule?: ScheduleConfig;
  source: { connection: Record<string, unknown>; fileName?: string; content: string };
  target: { connection: Record<string, unknown>; fileName?: string; content: string | null };
  ruleSetYaml?: string | null;
}): Promise<string> {
  const schedule = spec.schedule ?? { type: 'MANUAL' };
  const pairing = pairStoredFiles(spec.source.content, spec.target.content).pairing;
  if (pairing.errors.length) throw new Error(JSON.stringify(pairing.errors));
  const p = await prisma.project.create({
    data: {
      buId: spec.buId,
      name: spec.name,
      timezone: spec.timezone ?? 'UTC',
      scheduleType: schedule.type,
      scheduleConfig: schedule as object,
      cronExpressions: toCronExpressions(schedule),
      ruleSetYaml: spec.ruleSetYaml ?? null,
      ruleSetUpdatedAt: spec.ruleSetYaml ? new Date() : null,
    },
  });
  for (const [role, side] of [['SOURCE', spec.source], ['TARGET', spec.target]] as const) {
    const input = connectionInputSchema.parse(side.connection);
    await prisma.connection.create({
      data: {
        ...connectionData(input, role, null),
        projectId: p.id,
        role,
        sqlFileName: side.content === null ? null : (side.fileName ?? `${role.toLowerCase()}.sql`),
        sqlFileContent: side.content,
        sqlUploadedAt: side.content === null ? null : new Date(),
      },
    });
  }
  await prisma.check.createMany({
    data: pairing.checks.map((c) => ({
      projectId: p.id,
      name: c.name,
      description: c.description,
      sourceSql: c.sourceSql,
      targetSql: c.targetSql,
      keyColumns: c.keyColumns,
      ignoreColumns: c.ignoreColumns,
      tolerance: c.tolerance,
      caseInsensitive: c.caseInsensitive,
      trim: c.trim,
      disabled: c.disabled,
      sortOrder: c.sortOrder,
    })),
  });
  return p.id;
}
