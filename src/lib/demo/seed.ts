import 'server-only';
import { DEFAULT_BU_ID } from '@/lib/bu';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { encrypt, encryptOptional } from '@/lib/crypto';
import { prisma } from '@/lib/db';
import { pairChecks, parseChecksFile } from '@/lib/sql-parser';
import type { Prisma } from '@/generated/prisma/client';
import { parseRuleSet } from '@/lib/rules';
import { parseFlow } from '@/lib/flows/parse';

/**
 * Demo projects pointing at the docker-compose fixtures (`npm run dvt:seed-demo`).
 * Hosts are as seen from the host machine; set DVT_DEMO_NETWORK=compose when DVT itself runs
 * inside the compose network (service names and internal ports).
 */
const inCompose = () => process.env.DVT_DEMO_NETWORK === 'compose';
const fixture = (p: string) => readFileSync(path.join(process.cwd(), 'fixtures', p), 'utf8');

interface DemoConnection {
  label: string;
  engine: 'POSTGRES' | 'MYSQL' | 'MSSQL';
  host: string;
  port: number;
  database: string;
  username: string;
  password: string;
  sslMode: 'DISABLE' | 'REQUIRE';
  checksFile: string;
  ssh?: { host: string; port: number; username: string; keyFile: string };
}

const sourcePg = (): DemoConnection => ({
  label: 'Legacy Postgres (fixture)',
  engine: 'POSTGRES',
  host: inCompose() ? 'fixture-source-pg' : 'localhost',
  port: inCompose() ? 5432 : 5434,
  database: 'dvt_source',
  username: 'dvt_reader',
  password: 'src-Reader-pw-7f3a',
  sslMode: 'DISABLE',
  checksFile: 'checks/source_checks.sql',
});

export const DEMO_PROJECTS: {
  name: string;
  description: string;
  /** Answer key other than fixtures/expected.json. */
  answerKey?: 'cross-engine-customers';
  source: () => DemoConnection;
  target: () => DemoConnection;
}[] = [
  {
    name: 'Demo: Postgres → Postgres',
    description: 'Fixture source vs fixture target (PostgreSQL). Expected result: fixtures/expected.json.',
    source: sourcePg,
    target: () => ({
      label: 'New Postgres (fixture)',
      engine: 'POSTGRES',
      host: inCompose() ? 'fixture-target-pg' : 'localhost',
      port: inCompose() ? 5432 : 5435,
      database: 'dvt_target',
      username: 'dvt_reader',
      password: 'tgt-Reader-pw-91c2',
      sslMode: 'DISABLE',
      checksFile: 'checks/target_checks.sql',
    }),
  },
  {
    name: 'Demo: Postgres → MySQL',
    description: 'Cross-engine: fixture source (PostgreSQL) vs fixture target (MySQL 8).',
    source: sourcePg,
    target: () => ({
      label: 'New MySQL (fixture)',
      engine: 'MYSQL',
      host: inCompose() ? 'fixture-target-mysql' : 'localhost',
      port: inCompose() ? 3306 : 3307,
      database: 'dvt_target',
      username: 'dvt_reader',
      password: 'tgt-Mysql-pw-4b8e',
      sslMode: 'REQUIRE',
      checksFile: 'checks/target_checks.mysql.sql',
    }),
  },
  {
    name: 'Demo: Postgres via SSH → Postgres',
    description: 'Source reached through the fixture SSH bastion.',
    source: () => ({
      ...sourcePg(),
      label: 'Legacy Postgres via SSH (fixture)',
      host: 'fixture-source-pg',
      port: 5432,
      ssh: {
        host: inCompose() ? 'fixture-ssh' : 'localhost',
        port: 2222,
        username: 'dvt',
        keyFile: 'ssh/id_ed25519',
      },
    }),
    target: () => DEMO_PROJECTS[0].target(),
  },
  {
    name: 'Demo: MySQL → Postgres (test report 1650)',
    description:
      'The cross-engine test from docs/Test_reports/DVT-test-feedback_1650.md: 25 customers, 13 injected defects. Expected result: fixtures/cross-engine-customers/expected.json (run2).',
    answerKey: 'cross-engine-customers',
    source: () => ({
      label: 'Legacy MySQL (fixture)',
      engine: 'MYSQL',
      host: inCompose() ? 'fixture-target-mysql' : 'localhost',
      port: inCompose() ? 3306 : 3307,
      database: 'dvt_xe_source',
      username: 'dvt_reader',
      password: 'tgt-Mysql-pw-4b8e',
      sslMode: 'REQUIRE',
      checksFile: 'cross-engine-customers/checks/legacy_mysql_checks.sql',
    }),
    target: () => ({
      label: 'New Postgres (fixture)',
      engine: 'POSTGRES',
      host: inCompose() ? 'fixture-target-pg' : 'localhost',
      port: inCompose() ? 5432 : 5435,
      database: 'dvt_xe_defects',
      username: 'dvt_reader',
      password: 'tgt-Reader-pw-91c2',
      sslMode: 'DISABLE',
      checksFile: 'cross-engine-customers/checks/target_postgres_checks.sql',
    }),
  },
];

/** Connection columns of a demo database (no role or queries file: connections belong to the workspace, MR §1). */
function connectionColumns(c: DemoConnection) {
  return {
    engine: c.engine,
    connectionType: c.ssh ? ('SSH_TUNNEL' as const) : ('DIRECT' as const),
    host: c.host,
    port: c.port,
    database: c.database,
    username: c.username,
    authMethod: 'PASSWORD' as const,
    passwordEnc: encrypt(c.password),
    sslMode: c.sslMode,
    sshHost: c.ssh?.host ?? null,
    sshPort: c.ssh?.port ?? null,
    sshUsername: c.ssh?.username ?? null,
    sshAuthMethod: c.ssh ? ('PRIVATE_KEY' as const) : null,
    sshPrivateKeyEnc: encryptOptional(c.ssh ? fixture(c.ssh.keyFile) : null),
  };
}

const MANUAL_MONITOR = {
  enabled: true,
  checkSelection: 'ALL',
  scheduleType: 'MANUAL',
  scheduleConfig: { type: 'MANUAL' },
  cronExpressions: [],
  windowMode: 'NONE',
} satisfies Partial<Prisma.MonitorUncheckedCreateInput>;

/**
 * Creates or refreshes the demo projects as workspaces (MR §12.2): two connections, a "Default" query
 * set from the checks files and a manual "Default" monitor. Returns the project ids by name.
 */
export async function seedDemoProjects(): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const demo of DEMO_PROJECTS) {
    const source = demo.source();
    const target = demo.target();
    const project = await prisma.project.upsert({
      where: { buId_name: { buId: DEFAULT_BU_ID, name: demo.name } },
      create: { buId: DEFAULT_BU_ID, name: demo.name, description: demo.description, timezone: 'UTC' },
      update: { description: demo.description },
    });
    const sourceConnectionId = await upsertConnection(project.id, source.label, connectionColumns(source));
    const targetConnectionId = await upsertConnection(project.id, target.label, connectionColumns(target));
    const querySetId = await upsertQuerySet(project.id, 'Default', fixture(source.checksFile), fixture(target.checksFile), {
      source: path.basename(source.checksFile),
      target: path.basename(target.checksFile),
    });
    await upsertMonitor(project.id, 'Default', { ...MANUAL_MONITOR, timezone: 'UTC', sourceConnectionId, targetConnectionId, querySetId });
    ids[demo.name] = project.id;
  }
  return ids;
}

// ── Monitors demo (MR3 checkpoint) ──────────────────────────────────────────

export const MONITORS_DEMO = 'Demo: monitors (hourly, end of day, chained Oracle)';

const ORDERS_WINDOWED = `-- Orders created in the run window (SPEC_MONITORS_AND_RULES §2.4). The fixture orders are from
-- January to March 2026: use Run now → Custom window (e.g. 2026-02-01 to 2026-03-01) to see differences.

-- @check: orders_in_window
-- @description: Orders created in the window must match
-- @key: order_id
SELECT order_id, customer_id, status, total_amount
FROM orders
WHERE created_at >= {{window_start}} AND created_at < {{window_end}};
`;

const ORDERS_WINDOWED_TARGET = `-- @check: orders_in_window
SELECT order_id, client_id AS customer_id, status, amount_total AS total_amount
FROM orders
WHERE created_at >= {{window_start}} AND created_at < {{window_end}};
`;

const ORACLE_LOAD_SOURCE = `-- @check: customers_in_oracle
-- @description: The customers loaded into Oracle match the new Postgres database. Expect one finding:
-- both databases carry the duplicate id 10 injected by test report 1650.
-- @key: id
-- @trim
SELECT id, first_name, last_name, email, city, state, postal_code FROM customers;
`;
const ORACLE_LOAD_TARGET = `-- @check: customers_in_oracle
SELECT id, first_name, last_name, email, city, state, postal_code FROM customers;
`;

/**
 * The example rule set (examples/transaction-rules.yaml) as the project's `transaction-rules` rule set,
 * created once: a rule set edited in the UI is never overwritten by a re-seed. Returns its id.
 */
export async function ensureExampleRuleSet(projectId: string): Promise<string> {
  const existing = await prisma.ruleSet.findUnique({ where: { projectId_name: { projectId, name: 'transaction-rules' } }, select: { id: true } });
  if (existing) return existing.id;
  const rulesYaml = readFileSync(path.join(process.cwd(), 'examples', 'transaction-rules.yaml'), 'utf8');
  const parsedRules = parseRuleSet(rulesYaml);
  if (!parsedRules.ok) throw new Error(`examples/transaction-rules.yaml is invalid: ${JSON.stringify(parsedRules.errors)}`);
  const created = await prisma.ruleSet.create({
    data: {
      projectId, name: 'transaction-rules', description: parsedRules.ruleSet.description ?? null, yaml: rulesYaml, parsed: parsedRules.ruleSet as unknown as Prisma.InputJsonValue,
      versions: { create: { version: 1, yaml: rulesYaml, changeNote: 'Demo seed', authorUserId: null } },
    },
    select: { id: true },
  });
  return created.id;
}

/** Monitors are upserted by (project, name). */
async function upsertMonitor(projectId: string, name: string, data: Omit<Prisma.MonitorUncheckedCreateInput, 'projectId' | 'name'>): Promise<string> {
  const row = await prisma.monitor.upsert({
    where: { projectId_name: { projectId, name } },
    create: { projectId, name, ...data },
    update: data,
    select: { id: true },
  });
  return row.id;
}

async function upsertQuerySet(projectId: string, name: string, sourceFile: string, targetFile: string | null, fileNames?: { source: string; target: string }): Promise<string> {
  const pair = pairChecks(parseChecksFile(sourceFile), targetFile ? parseChecksFile(targetFile) : null);
  if (pair.errors.length) throw new Error(`Demo query set ${name} does not pair: ${JSON.stringify(pair.errors)}`);
  const files = { sourceFileName: fileNames?.source ?? `${name}.sql`, sourceFile, targetFileName: targetFile ? (fileNames?.target ?? `${name}-target.sql`) : null, targetFile };
  const qs = await prisma.querySet.upsert({ where: { projectId_name: { projectId, name } }, create: { projectId, name, ...files }, update: files, select: { id: true } });
  await prisma.$transaction([
    prisma.check.deleteMany({ where: { querySetId: qs.id } }),
    prisma.check.createMany({
      data: pair.checks.map((c) => ({
        projectId,
        querySetId: qs.id,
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
        sourceWindowTz: c.sourceWindowTz,
        targetWindowTz: c.targetWindowTz,
        sortOrder: c.sortOrder,
      })),
    }),
  ]);
  return qs.id;
}

async function upsertConnection(projectId: string, name: string, data: Omit<Prisma.ConnectionUncheckedCreateInput, 'projectId' | 'name' | 'label'>): Promise<string> {
  const row = await prisma.connection.upsert({
    where: { projectId_name: { projectId, name } },
    create: { projectId, name, label: name, ...data },
    update: data,
    select: { id: true },
  });
  return row.id;
}

/**
 * The MR3 demo: one project (workspace) with four connections, three query sets and three monitors —
 * hourly with a previous-interval window, end of day, and an Oracle load check chained after the hourly one
 * with a freshness check. Re-running refreshes it. Needs the Oracle fixture for the chained monitor.
 */
export async function seedMonitorsDemo(): Promise<string> {
  const project = await prisma.project.upsert({
    where: { buId_name: { buId: DEFAULT_BU_ID, name: MONITORS_DEMO } },
    create: { buId: DEFAULT_BU_ID, name: MONITORS_DEMO, description: 'A workspace with three monitors (SPEC_MONITORS_AND_RULES §1): hourly windowed, end of day, and a chained Oracle load check with a freshness check.', timezone: 'America/Chicago' },
    update: {},
    select: { id: true },
  });
  const projectId = project.id;
  const src = sourcePg();
  const tgt = DEMO_PROJECTS[0]!.target();
  const source = await upsertConnection(projectId, src.label, connectionColumns(src));
  const target = await upsertConnection(projectId, tgt.label, connectionColumns(tgt));
  const xe = await upsertConnection(projectId, 'New Postgres, test report 1650 (fixture)', {
    engine: 'POSTGRES', connectionType: 'DIRECT', authMethod: 'PASSWORD', sslMode: 'DISABLE',
    host: inCompose() ? 'fixture-target-pg' : 'localhost', port: inCompose() ? 5432 : 5435, database: 'dvt_xe_defects', username: 'dvt_reader', passwordEnc: encrypt('tgt-Reader-pw-91c2'),
  });
  const oracle = await upsertConnection(projectId, 'Oracle data warehouse (fixture)', {
    engine: 'ORACLE', connectionType: 'DIRECT', authMethod: 'PASSWORD', sslMode: 'DISABLE',
    host: inCompose() ? 'fixture-oracle' : 'localhost', port: inCompose() ? 1521 : 15210, database: 'FREEPDB1', username: 'dvt_reader', passwordEnc: encrypt('Reader-Ora-pw-2026'), options: { schema: 'DVT_OWNER' },
  });

  const transactions = await upsertQuerySet(projectId, 'Default', fixture(src.checksFile), fixture(tgt.checksFile));
  const windowed = await upsertQuerySet(projectId, 'orders_windowed', ORDERS_WINDOWED, ORDERS_WINDOWED_TARGET);
  const oracleLoad = await upsertQuerySet(projectId, 'oracle_load', ORACLE_LOAD_SOURCE, ORACLE_LOAD_TARGET);

  // The example rule set for the end-of-day monitor, kept if already there.
  const ruleSet = { id: await ensureExampleRuleSet(projectId) };

  const base = { enabled: true, timezone: 'America/Chicago', checkSelection: 'ALL' } as const;
  const hourly = await upsertMonitor(projectId, 'Orders (hourly)', {
    ...base, description: 'Every hour, the orders created in the hour that just ended.', sourceConnectionId: source, targetConnectionId: target, querySetId: windowed,
    scheduleType: 'EVERY_N_HOURS', scheduleConfig: { type: 'EVERY_N_HOURS', everyHours: 1, minute: 0 }, cronExpressions: ['0 */1 * * *'],
    windowMode: 'PREVIOUS_INTERVAL', windowConfig: { lagMinutes: 0 },
  });
  await upsertMonitor(projectId, 'End of day', {
    ...base, description: 'Every table, every day at 23:30 Chicago time.', sourceConnectionId: source, targetConnectionId: target, querySetId: transactions,
    scheduleType: 'DAILY', scheduleConfig: { type: 'DAILY', time: '23:30' }, cronExpressions: ['30 23 * * *'], windowMode: 'NONE', ruleSetId: ruleSet.id,
  });
  const oracleMonitor = await upsertMonitor(projectId, 'Oracle load check', {
    ...base, description: 'After each hourly run: once Oracle has the data, its customers must match the new Postgres database.', sourceConnectionId: xe, targetConnectionId: oracle, querySetId: oracleLoad,
    scheduleType: 'MANUAL', scheduleConfig: { type: 'MANUAL' }, cronExpressions: [], windowMode: 'NONE',
    freshnessConfig: { targetSql: 'SELECT CURRENT_TIMESTAMP AS last_loaded_at FROM DUAL', retryEveryMinutes: 5, maxWaitMinutes: 30 },
  });
  await prisma.$transaction([
    prisma.monitorLink.deleteMany({ where: { downstreamId: oracleMonitor } }),
    prisma.monitorLink.create({ data: { upstreamId: hourly, downstreamId: oracleMonitor, condition: 'ON_COMPLETION' } }),
  ]);
  return projectId;
}

export const FLOW_DEMO = 'Demo: parallel environment (fuel orders, synthetic)';
export const FLOW_DEMO_T0 = Date.UTC(2026, 11, 1, 0, 0);
/** The fake-clock hours of fixtures/flows/expected.json. */
export const FLOW_DEMO_HOURS = [1, 12, 26, 52, 54, 80] as const;

/**
 * The flow health demo (SPEC_FLOW_HEALTH §12): a parallel environment project on the synthetic Ascend-,
 * Vertrax- and SmartDrops-like fixture schemas (fixtures/flows, not the real systems), with the three
 * connections, the flow query set, the rule set, the `fuel_order` flow and a manual flow monitor. Re-running
 * refreshes it. Returns the project and monitor IDs; `replayFlowDemo` (scripts) runs the fake-clock hours.
 */
export const FLOW_DEMO_READINESS = `readiness:
  window_days: 30
  criteria:
    - broken_open: 0
    - extreme_open: 0
    - review_overdue: 0
    - completed_rate_pct: { gte: 98 }
  by: [region]
`;

export async function seedFlowDemo(): Promise<{ projectId: string; monitorId: string }> {
  const project = await prisma.project.upsert({
    where: { buId_name: { buId: DEFAULT_BU_ID, name: FLOW_DEMO } },
    create: {
      buId: DEFAULT_BU_ID,
      name: FLOW_DEMO,
      type: 'PARALLEL_ENVIRONMENT',
      description: 'Synthetic fixtures shaped like Ascend, the Vertrax parallel tenant and SmartDrops (fixtures/flows/README.md). Not real column names.',
      timezone: 'UTC',
      // FH5: readiness per synthetic region; a 30-day window so the test-clock orders (1–4 Dec 2026) still count.
      readinessYaml: FLOW_DEMO_READINESS,
    },
    update: { type: 'PARALLEL_ENVIRONMENT' },
    select: { id: true },
  });
  const projectId = project.id;
  const pg = (label: string, host: string, port: number, database: string, password: string) =>
    upsertConnection(projectId, label, { engine: 'POSTGRES', connectionType: 'DIRECT', authMethod: 'PASSWORD', sslMode: 'DISABLE', host, port, database, username: 'dvt_reader', passwordEnc: encrypt(password) });
  const src = inCompose() ? { host: 'fixture-source-pg', port: 5432 } : { host: 'localhost', port: 5434 };
  const tgt = inCompose() ? { host: 'fixture-target-pg', port: 5432 } : { host: 'localhost', port: 5435 };
  const ascend = await pg('Ascend-like (fixture)', src.host, src.port, 'dvt_source', 'src-Reader-pw-7f3a');
  const vertrax = await pg('Vertrax-like (fixture)', tgt.host, tgt.port, 'dvt_target', 'tgt-Reader-pw-91c2');
  const smartdrops = await pg('SmartDrops-like (fixture)', src.host, src.port, 'dvt_source', 'src-Reader-pw-7f3a');

  const querySetId = await upsertQuerySet(projectId, 'Fuel order flow', fixture('flows/ascend_checks.sql'), fixture('flows/vertrax_checks.sql'), { source: 'ascend_checks.sql', target: 'vertrax_checks.sql' });

  const rulesYaml = fixture('flows/rules.yaml');
  const rules = parseRuleSet(rulesYaml);
  if (!rules.ok) throw new Error(`fixtures/flows/rules.yaml is invalid: ${JSON.stringify(rules.errors)}`);
  const ruleSet = await prisma.ruleSet.upsert({
    where: { projectId_name: { projectId, name: 'fuel-order-rules' } },
    create: { projectId, name: 'fuel-order-rules', yaml: rulesYaml, parsed: rules.ruleSet as unknown as Prisma.InputJsonValue, versions: { create: { version: 1, yaml: rulesYaml, changeNote: 'Demo seed' } } },
    update: {},
    select: { id: true },
  });

  const flowYaml = fixture('flows/flow.yaml');
  const flow = parseFlow(flowYaml);
  if (!flow.ok) throw new Error(`fixtures/flows/flow.yaml is invalid: ${JSON.stringify(flow.errors)}`);
  const def = await prisma.flowDefinition.upsert({
    where: { projectId_name: { projectId, name: flow.flow.flow } },
    create: { projectId, name: flow.flow.flow, yaml: flowYaml, parsed: flow.flow as unknown as Prisma.InputJsonValue, versions: { create: { version: 1, yaml: flowYaml, changeNote: 'Demo seed' } } },
    update: {},
    select: { id: true },
  });

  const monitorId = await upsertMonitor(projectId, 'Fuel orders (flow)', {
    enabled: true,
    timezone: 'UTC',
    checkSelection: 'ALL',
    description: 'Follows each fixture order through Ascend and Vertrax via the SmartDrops key map. Manual: the fixture data sit on a fake clock (1–4 Dec 2026).',
    sourceConnectionId: ascend,
    targetConnectionId: vertrax,
    bridgeConnectionId: smartdrops,
    querySetId,
    ruleSetId: ruleSet.id,
    flowDefinitionId: def.id,
    scheduleType: 'MANUAL',
    scheduleConfig: { type: 'MANUAL' },
    cronExpressions: [],
    windowMode: 'NONE',
  });
  return { projectId, monitorId };
}
