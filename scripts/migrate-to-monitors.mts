import 'dotenv/config';
import { prisma } from '@/lib/db';
import { migrateProject, projectIdsToMigrate, type ProjectMigrationReport } from '@/lib/repos/monitor-migration';

/**
 * SPEC_MONITORS_AND_RULES §11.1: move every project onto the monitors model (Default query set,
 * Default monitor, rule set from acceptance rules / the demo rule set). Idempotent (D-115).
 *
 *   npm run dvt:migrate-monitors -- --dry-run      print the plan, write nothing
 *   npm run dvt:migrate-monitors                   apply, one transaction per project
 *   … -- --project <id>                            only that project
 */
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const only = args.includes('--project') ? args[args.indexOf('--project') + 1] : null;

const selection = (s: 'ALL' | string[]) => (s === 'ALL' ? 'all checks' : `${s.length} checks: ${s.join(', ')}`);

function print(r: ProjectMigrationReport) {
  console.log(`\n${r.ok ? '✓' : '✗'} ${r.projectName}  (${r.projectId})`);
  if (!r.ok) {
    for (const p of r.problems) console.log(`    problem: ${p}`);
    return;
  }
  for (const c of r.connectionsRenamed) console.log(`    connection ${c.id}: name ${c.from === null ? '(none)' : JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`);
  console.log(`    query set "Default": ${r.querySet.action}, version ${r.querySet.version}, ${r.querySet.checks} checks`);
  console.log(
    r.ruleSet.action === 'none'
      ? '    rule set: none (every difference Review)'
      : `    rule set "${r.ruleSet.name}": ${r.ruleSet.action}, version ${r.ruleSet.version}, ${r.ruleSet.rules} rules`,
  );
  console.log(`    monitor "Default": ${r.monitor.action}, ${selection(r.monitor.checkSelection)}, schedule ${r.monitor.schedule}, window ${r.monitor.windowMode}`);
  if (r.droppedAcceptanceRules) console.log(`    expired acceptance rules dropped: ${r.droppedAcceptanceRules}`);
  console.log(`    runs linked to the monitor: ${r.runsLinked}; run windows filled from snapshots: ${r.windowsBackfilled}`);
  console.log(`    Phase 2 acceptances recorded as decisions: ${r.acceptanceDecisions}`);
}

const projects = (await projectIdsToMigrate()).filter((p) => !only || p.id === only);
if (only && projects.length === 0) {
  console.error(`Project not found: ${only}`);
  process.exit(2);
}
console.log(`${dryRun ? 'DRY RUN — nothing is written.' : 'Migrating.'} ${projects.length} project(s).`);

let failed = 0;
for (const p of projects) {
  try {
    const r = await migrateProject(p.id, { dryRun });
    print(r);
    if (!r.ok) failed++;
  } catch (err) {
    failed++;
    console.log(`\n✗ ${p.name}  (${p.id})\n    error: ${err instanceof Error ? err.message : String(err)}`);
  }
}
console.log(`\n${projects.length - failed} of ${projects.length} project(s) ${dryRun ? 'can be migrated' : 'migrated'}${failed ? `; ${failed} need attention` : ''}.`);
await prisma.$disconnect();
process.exit(failed ? 1 : 0);
