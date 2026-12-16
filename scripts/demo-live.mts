import 'dotenv/config';
import { prisma } from '@/lib/db';
import { DEFAULT_BU_ID } from '@/lib/bu';
import { FLOW_DEMO, FLOW_DEMO_T0 } from '@/lib/demo/seed';
import { LIVE_SCENARIOS, liveOrderRows, planLiveOrders, SCENARIO_LABELS, type LiveScenario } from '@/lib/demo/live-orders';
import { stopBoss } from '@/lib/jobs/boss';
import { createMonitorRun } from '@/lib/runs/create-monitor-run';
import { executeRun } from '@/lib/runs/execute-run';
import { insert, resetLiveOrders, withClients } from './demo-live-fixtures.mjs';

/**
 * Live flow health demo: new orders arrive while you present (fixtures/flows/README.md, "Live demo").
 * Each tick moves the demo clock forward, adds new synthetic orders to the fixture databases (fixture admin
 * user, `L…` keys only) and runs the flow monitor at the new time, so the flow board shows them on refresh.
 * Earlier live orders move on by themselves: their later stages were written with later times.
 *
 *   npm run dvt:demo-live                       one tick: +2 h, 4 new orders (3 clean, 1 with a problem)
 *   npm run dvt:demo-live -- --orders 6 --problems 2 --hours 1
 *   npm run dvt:demo-live -- --scenario totalsDiffer --orders 1
 *   npm run dvt:demo-live -- --every 60         a tick every 60 s until Ctrl+C
 *   npm run dvt:demo-live -- --no-run           add orders only; run it yourself (Run now → custom window)
 *   npm run dvt:demo-live -- --reset            remove every live order from the fixtures
 *
 * Writes ONLY to the local synthetic fixture containers, never to DVT's validated databases; DVT itself still
 * reads them with the read-only `dvt_reader`. After a demo, `--reset` (or `dvt:seed-flow-demo -- --fresh`, which
 * also resets) puts the fixtures back for the tests.
 */

const H = 3_600_000;

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
function num(name: string, dflt: number): number {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = Number(args[i + 1]);
  if (!Number.isFinite(v) || v < 0) throw new Error(`--${name} needs a number`);
  return v;
}
function scenarioArg(): LiveScenario | undefined {
  const i = args.indexOf('--scenario');
  if (i < 0) return undefined;
  const s = args[i + 1] as LiveScenario;
  if (!LIVE_SCENARIOS.includes(s)) throw new Error(`--scenario must be one of: ${LIVE_SCENARIOS.join(', ')}`);
  return s;
}

const fakeHour = (d: Date) => Math.round(((d.getTime() - FLOW_DEMO_T0) / H) * 100) / 100;

async function demoMonitor() {
  const project = await prisma.project.findUnique({ where: { buId_name: { buId: DEFAULT_BU_ID, name: FLOW_DEMO } }, select: { id: true } });
  if (!project) throw new Error(`"${FLOW_DEMO}" not found: run npm run dvt:seed-flow-demo first`);
  const monitor = await prisma.monitor.findFirstOrThrow({ where: { projectId: project.id, flowDefinitionId: { not: null } }, select: { id: true } });
  return { projectId: project.id, monitorId: monitor.id };
}

async function tick(tickNo: number) {
  const { monitorId } = await demoMonitor();
  const last = await prisma.run.findFirst({ where: { monitorId, windowEnd: { not: null } }, orderBy: { windowEnd: 'desc' }, select: { windowEnd: true } });
  if (!last?.windowEnd) throw new Error('The demo monitor has no runs yet: run npm run dvt:seed-flow-demo first');
  const from = last.windowEnd;
  const to = new Date(from.getTime() + num('hours', 2) * H);
  const count = Math.floor(num('orders', 4));
  const only = scenarioArg();

  const orders = await withClients(async (source, target) => {
    const max = (await source.query("SELECT max(substring(smartdrops_order_id from 2)::int) AS m FROM flow_smartdrops.orders WHERE smartdrops_order_id ~ '^L[0-9]+$'")).rows[0].m as number | null;
    const firstNumber = (max ?? 1000) + 1;
    const planned = planLiveOrders({ firstNumber, count, problems: Math.floor(num('problems', 1)), problemOffset: Math.round((from.getTime() - FLOW_DEMO_T0) / (to.getTime() - from.getTime())), from, to, only });
    const rows = liveOrderRows(planned);
    await source.query('BEGIN');
    for (const t of rows.source) await insert(source, t.table, t.rows);
    await source.query('COMMIT');
    await target.query('BEGIN');
    for (const t of rows.target) await insert(target, t.table, t.rows);
    await target.query('COMMIT');
    return planned;
  });

  console.log(`\nTick ${tickNo}: demo clock ${fakeHour(from)} h → ${fakeHour(to)} h (${to.toISOString()})`);
  for (const o of orders) console.log(`  + ${o.key.padEnd(6)} ${o.region.padEnd(12)} created ${fakeHour(o.createdAt)} h  ${SCENARIO_LABELS[o.scenario]}`);

  if (flag('no-run')) {
    console.log(`  Not run (--no-run). In DVT: Run now → custom window ending ${to.toISOString()}`);
    return;
  }
  const created = await createMonitorRun(monitorId, { trigger: 'MANUAL', onBusy: 'reject', at: to });
  if (created.status !== 'RUNNING') throw new Error(`The monitor did not start (${JSON.stringify(created)}): is a run already going?`);
  await executeRun(created.runId);
  const run = await prisma.run.findUniqueOrThrow({ where: { id: created.runId }, select: { status: true } });
  const byStatus = await prisma.flowInstance.groupBy({ by: ['status'], where: { monitorId }, _count: { _all: true } });
  const open = await prisma.flowInstance.count({ where: { monitorId, closedAt: null } });
  console.log(`  run ${run.status === "FAILED" ? "found problems" : run.status.toLowerCase()}; orders: ${byStatus.map((g) => `${g.status} ${g._count._all}`).join(', ')} (${open} open) — refresh the flow board`);
}

try {
  if (flag('reset')) {
    const n = await resetLiveOrders();
    console.log(`✓ removed ${n} live order${n === 1 ? '' : 's'} from the fixture databases`);
    if (n) console.log('  The demo project still lists them: npm run dvt:seed-flow-demo -- --fresh rebuilds it at 54 h.');
  } else if (flag('every')) {
    const seconds = Math.max(num('every', 60), 10);
    let stop = false;
    process.on('SIGINT', () => {
      stop = true;
      console.log('\nStopping after this tick…');
    });
    for (let i = 1; !stop; i++) {
      await tick(i);
      for (let s = 0; s < seconds && !stop; s++) await new Promise((r) => setTimeout(r, 1000));
    }
  } else {
    await tick(1);
  }
} catch (e) {
  console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  await stopBoss();
  await prisma.$disconnect();
}
