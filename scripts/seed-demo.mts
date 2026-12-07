import 'dotenv/config';
import { prisma } from '@/lib/db';
import { seedDemoProjects } from '@/lib/demo/seed';

const ids = await seedDemoProjects();
for (const [name, id] of Object.entries(ids)) console.log(`✓ ${name}  (${id})`);
console.log('\nRun one headless:  npm run dvt:run -- "Demo: Postgres → Postgres"');
await prisma.$disconnect();
