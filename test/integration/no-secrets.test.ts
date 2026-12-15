import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_BU_ID } from '@/lib/bu';
import { as, systemAdminId } from './personas';
import { GET as listProjectsRoute } from '@/app/api/projects/route';
import { GET as getProjectRoute } from '@/app/api/projects/[id]/route';
import { PUT as putConnectionRoute } from '@/app/api/connections/[id]/route';
import { GET as listRunsRoute } from '@/app/api/projects/[id]/runs/route';
import { POST as testConnectionRoute } from '@/app/api/connections/test/route';
import { GET as getRunRoute } from '@/app/api/runs/[runId]/route';
import { GET as defectsRoute } from '@/app/api/runs/[runId]/checks/[checkResultId]/defects/route';
import { GET as csvRoute } from '@/app/api/runs/[runId]/defects.csv/route';
import { GET as jsonRoute } from '@/app/api/runs/[runId]/report.json/route';
import { prisma } from '@/lib/db';
import { seedDemoProjects } from '@/lib/demo/seed';
import { stopBoss } from '@/lib/jobs/boss';
import { onLogLine } from '@/lib/logger';
import { createMonitorRun } from '@/lib/runs/create-monitor-run';
import { executeRun } from '@/lib/runs/execute-run';
import { FIXTURES, readFixture } from './helpers';

/**
 * Phase 5 / SPEC §9: no secret may appear in any API response, export, run snapshot or log line.
 * Scans everything for the seeded fixture passwords, the SSH private key, the encryption key and stored ciphertexts.
 */
const LEAK_PW = 'Leak-Canary-pw-5e1d';
const sshKeyLines = readFixture('fixtures/ssh/id_ed25519')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l.length > 20 && !l.startsWith('-----'));

let secrets: string[] = [];
let stopLogCapture = () => {};
const logLines: string[] = [];
const bodies: { where: string; text: string }[] = [];

const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });
let adminId = '';
const get = (url = 'http://dvt.test/api') => new Request(url, { headers: as(adminId) });

async function capture(where: string, res: Response): Promise<Response> {
  bodies.push({ where, text: await res.clone().text() });
  return res;
}

beforeAll(async () => {
  stopLogCapture = onLogLine((line) => logLines.push(line));
  adminId = await systemAdminId();

  const ids = await seedDemoProjects();
  const conns = await prisma.connection.findMany({ where: { projectId: { in: Object.values(ids) } } });
  const ciphertexts = conns.flatMap((c) =>
    [c.passwordEnc, c.privateKeyEnc, c.privateKeyPassphraseEnc, c.tokenEnc, c.caCertEnc, c.sshPasswordEnc, c.sshPrivateKeyEnc, c.sshPassphraseEnc].filter(
      (v): v is string => Boolean(v),
    ),
  );
  secrets = [
    ...Object.values(FIXTURES).map((f) => f.password),
    ...sshKeyLines,
    ...ciphertexts,
    process.env.DVT_ENCRYPTION_KEY!,
    LEAK_PW,
  ];

  for (const [name, id] of Object.entries(ids)) {
    const monitor = await prisma.monitor.findUniqueOrThrow({ where: { projectId_name: { projectId: id, name: 'Default' } }, select: { id: true } });
    const created = await createMonitorRun(monitor.id, { trigger: 'MANUAL', onBusy: 'reject' });
    if (created.status === 'RUNNING') await executeRun(created.runId);

    await capture(`GET /api/projects/${name}`, await getProjectRoute(get(), ctx({ id })));
    const runs = await (await capture(`GET runs ${name}`, await listRunsRoute(get(), ctx({ id })))).json();
    for (const r of runs.runs.slice(0, 2)) {
      const run = await (await capture(`GET /api/runs ${name}`, await getRunRoute(get(), ctx({ runId: r.id })))).json();
      for (const cr of run.results ?? []) {
        await capture(`defects ${name}/${cr.checkName}`, await defectsRoute(get(), ctx({ runId: r.id, checkResultId: cr.id })));
      }
      await capture(`csv ${name}`, await csvRoute(get(), ctx({ runId: r.id })));
      await capture(`json ${name}`, await jsonRoute(get(), ctx({ runId: r.id })));
    }
  }
  await capture('GET /api/projects', await listProjectsRoute(get('http://dvt.test/api/projects?bu=default')));

  // Failing connection tests and saves: the typed password must not come back or be logged.
  const wrongPw = { ...FIXTURES.targetPg, password: LEAK_PW };
  await capture('test wrong password', await testConnectionRoute(jsonReq({ buId: DEFAULT_BU_ID, connection: wrongPw })));
  await capture('test unreachable', await testConnectionRoute(jsonReq({ buId: DEFAULT_BU_ID, connection: { ...wrongPw, host: 'no-such-host.invalid.' } })));
  const first = conns.find((c) => c.projectId === Object.values(ids)[0] && c.engine === 'POSTGRES')!;
  await capture('test saved', await testConnectionRoute(jsonReq({ connectionId: first.id, connection: { ...FIXTURES.sourcePg, password: null } })));
  await capture(
    'PUT invalid connection',
    await putConnectionRoute(jsonReq({ name: 'x', connection: { ...wrongPw, port: 'not-a-port' } }, 'PUT'), ctx({ id: first.id })),
  );
}, 120_000);

function jsonReq(body: unknown, method = 'POST') {
  return new Request('http://dvt.test/api', { method, headers: as(adminId, { 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
}

afterAll(async () => {
  stopLogCapture();
  await stopBoss();
  await prisma.$disconnect();
});

describe('no secret leaves the server (SPEC §9)', () => {
  it('scanned a meaningful amount of output', () => {
    expect(secrets.length).toBeGreaterThan(8);
    expect(bodies.length).toBeGreaterThan(20);
    expect(bodies.some((b) => b.where.startsWith('csv') && b.text.includes('check_name'))).toBe(true);
    expect(logLines.length).toBeGreaterThan(5);
  });

  it('API responses and exports contain no secret', () => {
    for (const { where, text } of bodies) {
      for (const s of secrets) expect(text.includes(s), `${where} leaks a secret`).toBe(false);
      expect(text, where).not.toMatch(/"(password|privateKey|token|passphrase|caCert)"\s*:\s*"/i);
    }
  });

  it('run snapshots and stored error messages contain no secret', async () => {
    const runs = await prisma.run.findMany({ select: { snapshot: true, statusReason: true, results: { select: { errorMessage: true } } } });
    const text = JSON.stringify(runs);
    for (const s of secrets) expect(text.includes(s)).toBe(false);
  });

  it('log output contains no secret', () => {
    const text = logLines.join('');
    for (const s of secrets) expect(text.includes(s), 'a log line leaks a secret').toBe(false);
  });
});
