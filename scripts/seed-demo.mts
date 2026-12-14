import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { prisma } from '@/lib/db';
import { MONITORS_DEMO, seedDemoProjects, seedMonitorsDemo } from '@/lib/demo/seed';
import { stopBoss } from '@/lib/jobs/boss';
import { syncProjectSchedules } from '@/lib/jobs/schedules';
import { parseRuleSet } from '@/lib/rules';

// Rules demo: give each demo project the example rule set (examples/transaction-rules.yaml) unless it
// already has one, so a rule set edited in the UI is never overwritten by a re-seed.
const rulesYaml = readFileSync('examples/transaction-rules.yaml', 'utf8');
const parsed = parseRuleSet(rulesYaml);
if (!parsed.ok) throw new Error(`examples/transaction-rules.yaml is invalid: ${JSON.stringify(parsed.errors)}`);

const ids = await seedDemoProjects();
for (const [name, id] of Object.entries(ids)) {
  const { count } = await prisma.project.updateMany({
    where: { id, ruleSetYaml: null },
    data: { ruleSetYaml: rulesYaml, ruleSetUpdatedAt: new Date() },
  });
  console.log(`✓ ${name}  (${id})${count ? '  + rule set "transaction-rules"' : ''}`);
}
const monitorsDemo = await seedMonitorsDemo();
console.log(`✓ ${MONITORS_DEMO}  (${monitorsDemo})  3 monitors`);

// Each project moves onto monitors (D-119) and its monitors' schedules are written, so a running server
// picks them up without a restart.
for (const id of [...Object.values(ids), monitorsDemo]) await syncProjectSchedules(id);
console.log('✓ schedules synced');

console.log('\nRun one headless:  npm run dvt:run -- "Demo: Postgres → Postgres"');
await stopBoss();
await prisma.$disconnect();
