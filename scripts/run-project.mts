import 'dotenv/config';
import { prisma } from '@/lib/db';
import { createMonitorRun } from '@/lib/runs/create-monitor-run';
import { executeRun } from '@/lib/runs/execute-run';

/**
 * Runs a monitor inline (no queue) and prints the result:
 * `npm run dvt:run -- "<project name or id>" ["<monitor name>"]` (default: the project's first monitor).
 */
const [arg, monitorName] = process.argv.slice(2);
if (!arg) {
  console.error('Usage: npm run dvt:run -- "<project name or id>" ["<monitor name>"]');
  process.exit(2);
}
const project = await prisma.project.findFirst({ where: { OR: [{ id: arg }, { name: arg }] }, select: { id: true, name: true } });
if (!project) {
  console.error(`Project not found: ${arg}`);
  process.exit(2);
}
const monitor = await prisma.monitor.findFirst({
  where: { projectId: project.id, ...(monitorName ? { name: monitorName } : {}) },
  orderBy: { createdAt: 'asc' },
  select: { id: true, name: true },
});
if (!monitor) {
  console.error(monitorName ? `Monitor not found in ${project.name}: ${monitorName}` : `${project.name} has no monitors`);
  process.exit(2);
}
const created = await createMonitorRun(monitor.id, { trigger: 'MANUAL', onBusy: 'reject' });
if (created.status !== 'RUNNING') {
  console.error(`Cannot start a run: ${JSON.stringify(created)}`);
  process.exit(1);
}
await executeRun(created.runId);
const run = await prisma.run.findUniqueOrThrow({ where: { id: created.runId }, include: { results: { orderBy: { checkName: 'asc' } } } });
console.log(`${project.name} · ${monitor.name}: ${run.status}${run.statusReason ? ` (${run.statusReason})` : ''}`);
for (const r of run.results) console.log(`  ${r.status.padEnd(8)} ${r.checkName}  defects=${r.defectCount}${r.errorMessage ? `  error=${r.errorMessage}` : ''}`);
await prisma.$disconnect();
