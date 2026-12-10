import 'server-only';
import { DEFAULT_BU_ID } from '@/lib/bu';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { encrypt, encryptOptional } from '@/lib/crypto';
import { prisma } from '@/lib/db';
import { pairChecks, parseChecksFile } from '@/lib/sql-parser';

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

function connectionData(c: DemoConnection, role: 'SOURCE' | 'TARGET') {
  return {
    role,
    label: c.label,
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
    sqlFileName: path.basename(c.checksFile),
    sqlFileContent: fixture(c.checksFile),
    sqlUploadedAt: new Date(),
  };
}

/** Creates or refreshes the demo projects. Returns their ids by name. */
export async function seedDemoProjects(): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const demo of DEMO_PROJECTS) {
    const source = demo.source();
    const target = demo.target();
    const pair = pairChecks(
      parseChecksFile(fixture(source.checksFile)),
      parseChecksFile(fixture(target.checksFile)),
    );
    if (pair.errors.length) throw new Error(`Demo checks do not pair: ${JSON.stringify(pair.errors)}`);

    const project = await prisma.project.upsert({
      where: { buId_name: { buId: DEFAULT_BU_ID, name: demo.name } },
      create: {
        buId: DEFAULT_BU_ID,
        name: demo.name,
        description: demo.description,
        scheduleType: 'MANUAL',
        cronExpressions: [],
        timezone: 'UTC',
      },
      update: { description: demo.description },
    });
    for (const [role, c] of [
      ['SOURCE', source],
      ['TARGET', target],
    ] as const) {
      const data = connectionData(c, role);
      await prisma.connection.upsert({
        where: { projectId_role: { projectId: project.id, role } },
        create: { ...data, projectId: project.id },
        update: data,
      });
    }
    await prisma.$transaction([
      prisma.check.deleteMany({ where: { projectId: project.id } }),
      prisma.check.createMany({
        data: pair.checks.map((c) => ({
          projectId: project.id,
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
          sortOrder: c.sortOrder,
        })),
      }),
    ]);
    ids[demo.name] = project.id;
  }
  return ids;
}
