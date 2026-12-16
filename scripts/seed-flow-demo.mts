import 'dotenv/config';
import { prisma } from '@/lib/db';
import { DEFAULT_BU_ID } from '@/lib/bu';
import { FLOW_DEMO, FLOW_DEMO_HOURS, FLOW_DEMO_T0, seedFlowDemo } from '@/lib/demo/seed';
import { SYSTEM_AUDIT } from '@/lib/repos/audit';
import { deleteProject } from '@/lib/repos/projects';
import { stopBoss } from '@/lib/jobs/boss';
import { createMonitorRun } from '@/lib/runs/create-monitor-run';
import { executeRun } from '@/lib/runs/execute-run';
import { resetLiveOrders } from './demo-live-fixtures.mjs';

/**
 * Flow health demo (SPEC_FLOW_HEALTH §12): seeds the parallel environment project on the synthetic fixtures,
 * then, the first time, runs the flow monitor at the fake-clock hours of fixtures/flows/expected.json
 * (hours after 1 Dec 2026 00:00 UTC) up to 54 h, when four orders are still open, so the flow board, order
 * pages and history have data. Needs the fixture databases (docker compose up -d).
 *
 *   npm run dvt:seed-flow-demo                  seed; replay to 54 h only if no order is tracked yet
 *   npm run dvt:seed-flow-demo -- --all         replay every hour, to 80 h (every order ends or times out)
 *   npm run dvt:seed-flow-demo -- --fresh       delete the demo project first (audited), remove live demo orders
 *                                               (npm run dvt:demo-live) from the fixtures, then seed and replay
 */
if (process.argv.includes('--fresh')) {
  const old = await prisma.project.findUnique({ where: { buId_name: { buId: DEFAULT_BU_ID, name: FLOW_DEMO } }, select: { id: true } });
  if (old) {
    await deleteProject(old.id, { ...SYSTEM_AUDIT, actor: { label: 'dvt:seed-flow-demo --fresh', userId: null } });
    console.log(`✓ deleted the old ${FLOW_DEMO}`);
  }
  try {
    const n = await resetLiveOrders();
    if (n) console.log(`✓ removed ${n} live demo order${n === 1 ? '' : 's'} from the fixtures`);
  } catch (e) {
    console.warn(`! could not remove live demo orders (${e instanceof Error ? e.message : String(e)}): npm run dvt:demo-live -- --reset`);
  }
}
const hours = process.argv.includes('--all') ? FLOW_DEMO_HOURS : FLOW_DEMO_HOURS.filter((h) => h <= 54);
const { projectId, monitorId } = await seedFlowDemo();
console.log(`✓ ${FLOW_DEMO}  (${projectId})`);
const tracked = await prisma.flowInstance.count({ where: { monitorId } });
if (tracked === 0) {
  for (const hour of hours) {
    const at = new Date(FLOW_DEMO_T0 + hour * 3_600_000);
    const created = await createMonitorRun(monitorId, { trigger: 'MANUAL', onBusy: 'reject', at });
    if (created.status !== 'RUNNING') throw new Error(`Run at ${hour}h not started: ${JSON.stringify(created)}`);
    await executeRun(created.runId);
    const run = await prisma.run.findUniqueOrThrow({ where: { id: created.runId }, select: { status: true, statusReason: true } });
    console.log(`  run at +${String(hour).padStart(2)}h (${at.toISOString()}): ${run.status}${run.statusReason ? ` — ${run.statusReason}` : ''}`);
  }
} else {
  console.log(`  ${tracked} orders already tracked; pass --fresh to start over`);
}
const byStatus = await prisma.flowInstance.groupBy({ by: ['status'], where: { monitorId }, _count: { _all: true } });
console.log(`  orders: ${byStatus.map((g) => `${g.status} ${g._count._all}`).join(', ')}`);
await stopBoss();
await prisma.$disconnect();
