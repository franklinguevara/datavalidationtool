import 'dotenv/config';
import { prisma } from '@/lib/db';
import { createRun } from '@/lib/runs/create-run';
import { executeRun } from '@/lib/runs/execute-run';

/** Runs a project inline (no queue) and prints the result: `npm run dvt:run -- "<project name or id>"`. */
const arg = process.argv[2];
if (!arg) {
  console.error('Usage: npm run dvt:run -- "<project name or id>"');
  process.exit(2);
}
const project = await prisma.project.findFirst({
  where: { OR: [{ id: arg }, { name: arg }] },
  select: { id: true, name: true },
});
if (!project) {
  console.error(`Project not found: ${arg}`);
  process.exit(2);
}
const created = await createRun(project.id, 'MANUAL', 'reject');
if (created.status !== 'RUNNING') {
  console.error(`Cannot start a run: ${JSON.stringify(created)}`);
  process.exit(1);
}
await executeRun(created.runId);
const run = await prisma.run.findUniqueOrThrow({
  where: { id: created.runId },
  include: { results: { orderBy: { checkName: 'asc' } } },
});
console.log(
  `\n${project.name} — run ${run.id}: ${run.status}${run.statusReason ? ` (${run.statusReason})` : ''} in ${run.durationMs} ms`,
);
console.log(
  `checks ${run.checksTotal}: ${run.checksPassed} passed, ${run.checksFailed} failed, ${run.checksErrored} errored; ${run.defectsTotal} defects\n`,
);
console.table(
  run.results.map((r) => ({
    check: r.checkName,
    status: r.status,
    source: r.sourceRowCount,
    target: r.targetRowCount,
    defects: r.defectCount,
    byType: JSON.stringify(r.defectSummary ?? {}),
    error: r.errorMessage ?? '',
  })),
);
await prisma.$disconnect();
