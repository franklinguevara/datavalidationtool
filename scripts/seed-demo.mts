import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { prisma } from '@/lib/db';
import { seedDemoProjects } from '@/lib/demo/seed';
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
console.log('\nRun one headless:  npm run dvt:run -- "Demo: Postgres → Postgres"');
await prisma.$disconnect();
