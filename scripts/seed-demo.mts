import 'dotenv/config';
import { prisma } from '@/lib/db';
import { ensureExampleRuleSet, MONITORS_DEMO, seedDemoProjects, seedMonitorsDemo } from '@/lib/demo/seed';
import { stopBoss } from '@/lib/jobs/boss';
import { syncProjectSchedules } from '@/lib/jobs/schedules';

// Rules demo: each demo project gets the example rule set (examples/transaction-rules.yaml), used by its
// Default monitor unless that monitor already has a rule set, so choices made in the UI survive a re-seed.
const ids = await seedDemoProjects();
for (const [name, id] of Object.entries(ids)) {
  const ruleSetId = await ensureExampleRuleSet(id);
  const { count } = await prisma.monitor.updateMany({ where: { projectId: id, name: 'Default', ruleSetId: null }, data: { ruleSetId } });
  console.log(`✓ ${name}  (${id})${count ? '  + rule set "transaction-rules"' : ''}`);
}
const monitorsDemo = await seedMonitorsDemo();
console.log(`✓ ${MONITORS_DEMO}  (${monitorsDemo})  3 monitors`);

// Monitor schedules are written, so a running server picks them up without a restart.
for (const id of [...Object.values(ids), monitorsDemo]) await syncProjectSchedules(id);
console.log('✓ schedules synced');

console.log('\nRun one headless:  npm run dvt:run -- "Demo: Postgres → Postgres"');
await stopBoss();
await prisma.$disconnect();
