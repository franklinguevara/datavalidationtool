import { expect, test, type Locator } from '@playwright/test';
import { actAs, call, checksFrom, PEOPLE, sql, systemAdmin, userIdByOid } from './support';

/**
 * The full journey of SPEC_MONITORS_AND_RULES §15 (E2E), on the docker-compose fixtures: create a project →
 * add connections (source, target, and for the Oracle check the loaded Postgres database and Oracle) → 2 query sets → a rule set → 3 monitors (hourly, end of day, and an Oracle load check
 * chained after end of day) → run → classify differences → accept the suggested rule → the next run uses it.
 * People-facing steps go through the UI; repetitive setup goes through the same API the UI uses.
 * Needs the Oracle fixture (`docker compose --profile oracle up -d`); skipped without it, like the
 * integration suite.
 */

const CHECK = 'order_status_distribution'; // 3 MISSING_IN_TARGET + 3 MISSING_IN_SOURCE per run
const RULES = `version: 1
name: fuel-rules
unmatched_tier: review
rules:
  - name: Schema drift
    when: { defect_types: [SCHEMA_MISMATCH] }
    tier: extreme
`;
const ORACLE_SOURCE = `-- @check: customers_in_oracle
-- @key: id
-- @trim
SELECT id, first_name, last_name, email, city, state, postal_code FROM customers;
`;
const ORACLE_TARGET = `-- @check: customers_in_oracle
SELECT id, first_name, last_name, email, city, state, postal_code FROM customers;
`;
const pg = (name: string, port: number, database: string, password: string) => ({
  name,
  connection: { label: name, engine: 'POSTGRES', connectionType: 'DIRECT', authMethod: 'PASSWORD', sslMode: 'DISABLE', queryTimeoutSec: 60, host: 'localhost', port, database, username: 'dvt_reader', password },
});

let oracleUp = false;
let bu = { id: '', slug: '' };
let owner = '';

async function pick(select: Locator, prefix: string) {
  const value = await select.locator('option').filter({ hasText: prefix }).first().getAttribute('value');
  await select.selectOption(value!);
}

type RunRow = { id: string; status: string; trigger: string; monitorName: string | null };
const runsOf = (projectId: string) =>
  sql<RunRow>(
    `SELECT r.id, r.status, r.trigger, m.name AS "monitorName" FROM "Run" r LEFT JOIN "Monitor" m ON m.id = r."monitorId"
     WHERE r."projectId" = $1 ORDER BY r."startedAt" DESC`,
    [projectId],
  );
const missingInTarget = (runId: string) =>
  sql<{ id: string; tier: string; ruleName: string | null }>(
    `SELECT d.id, d.tier, d."ruleName" FROM "Defect" d JOIN "CheckResult" c ON c.id = d."checkResultId"
     WHERE c."runId" = $1 AND c."checkName" = $2 AND d.type = 'MISSING_IN_TARGET' ORDER BY d.id`,
    [runId, CHECK],
  );

/** Waits until the monitor's newest run (optionally after `notIn`) has finished, and returns it. */
async function finished(projectId: string, monitorName: string, notIn: string[] = []): Promise<RunRow> {
  let run: RunRow | undefined;
  await expect
    .poll(
      async () => {
        run = (await runsOf(projectId)).find((r) => r.monitorName === monitorName && !notIn.includes(r.id));
        return run?.status ?? 'NONE';
      },
      { timeout: 120_000, intervals: [1000] },
    )
    .not.toMatch(/^(RUNNING|NONE)$/);
  return run!;
}

test.beforeAll(async ({ request }) => {
  const sys = await systemAdmin();
  bu = await call(request, sys, 'POST', '/api/bus', { name: `E2E Journey ${Date.now()}`, owner: { entraOid: PEOPLE.owner.oid } });
  owner = await userIdByOid(PEOPLE.owner.oid);
  // Is the Oracle fixture up? Test connection answers either way.
  const res = await request.fetch('/api/connections/test', {
    method: 'POST',
    headers: { 'x-dvt-test-user': owner },
    data: { buId: bu.id, connection: { engine: 'ORACLE', connectionType: 'DIRECT', authMethod: 'PASSWORD', sslMode: 'DISABLE', queryTimeoutSec: 30, host: 'localhost', port: 15210, database: 'FREEPDB1', username: 'dvt_reader', password: 'Reader-Ora-pw-2026', options: { schema: 'DVT_OWNER' } } },
  });
  oracleUp = res.ok() && ((await res.json()) as { ok?: boolean }).ok === true;
});

test('project → connections → 2 query sets → rule set → 3 monitors → run → classify → accept a suggestion', async ({ browser, request }, info) => {
  test.skip(!oracleUp, 'Oracle fixture not running (docker compose --profile oracle up -d)');
  test.setTimeout(420_000);
  const page = await (await actAs(browser, owner)).newPage();

  // 1. A new, empty project (UI).
  await page.goto(`/bu/${bu.slug}/projects/new`, { waitUntil: 'networkidle' });
  await page.getByRole('textbox', { name: /^Project name/ }).fill('Fuel migration');
  await page.getByRole('combobox', { name: /^Time zone/ }).fill('America/Chicago');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+\?tab=connections$/);
  const projectId = /\/projects\/([^/?]+)/.exec(page.url())![1]!;
  const base = `/bu/${bu.slug}/projects/${projectId}`;

  // 2. Connections: the source in the side sheet (UI); the target, the loaded database and Oracle through the API.
  await page.getByRole('button', { name: 'Add connection' }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: /^Name/ }).fill('Ascend');
  await sheet.getByRole('textbox', { name: /^Host/ }).fill('localhost');
  await sheet.getByRole('spinbutton', { name: /^Port/ }).or(sheet.getByRole('textbox', { name: /^Port/ })).fill('5434');
  await sheet.getByRole('textbox', { name: /^Database/ }).fill('dvt_source');
  await sheet.getByRole('textbox', { name: /^Username/ }).fill('dvt_reader');
  await sheet.getByLabel(/^Password/).fill('src-Reader-pw-7f3a');
  await sheet.getByLabel('SSL mode').selectOption('DISABLE');
  await sheet.getByRole('button', { name: 'Save connection' }).click();
  await expect(page.getByRole('cell', { name: 'PostgreSQL Ascend' })).toBeVisible();
  const conns = await call<{ connections: { id: string; name: string }[] }>(request, owner, 'GET', `/api/projects/${projectId}/connections`);
  const ascend = conns.connections.find((c) => c.name === 'Ascend')!.id;
  const vertrax = (await call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/connections`, pg('Vertrax', 5435, 'dvt_target', 'tgt-Reader-pw-91c2'))).id;
  const loaded = (await call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/connections`, pg('Loaded customers', 5435, 'dvt_xe_defects', 'tgt-Reader-pw-91c2'))).id;
  const oracle = (
    await call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/connections`, {
      name: 'Oracle DW',
      maxConcurrentQueries: 1,
      connection: { label: 'Oracle DW', engine: 'ORACLE', connectionType: 'DIRECT', authMethod: 'PASSWORD', sslMode: 'DISABLE', queryTimeoutSec: 60, host: 'localhost', port: 15210, database: 'FREEPDB1', username: 'dvt_reader', password: 'Reader-Ora-pw-2026', options: { schema: 'DVT_OWNER' } },
    })
  ).id;

  // 3. Two query sets: transactions uploaded in the UI, oracle_load through the API.
  await page.goto(`${base}?tab=query-sets`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'New query set' }).first().click();
  const qsSheet = page.getByRole('dialog');
  await qsSheet.getByRole('textbox', { name: /^Name/ }).fill('transactions');
  await qsSheet.locator('input[type=file]').setInputFiles({ name: 'source.sql', mimeType: 'text/plain', buffer: Buffer.from(checksFrom('fixtures/checks/source_checks.sql', [CHECK, 'customers_row_count'])) });
  await qsSheet.getByRole('checkbox', { name: 'Use the source file for the target too' }).click();
  await qsSheet.locator('input[type=file]').nth(1).setInputFiles({ name: 'target.sql', mimeType: 'text/plain', buffer: Buffer.from(checksFrom('fixtures/checks/target_checks.sql', [CHECK, 'customers_row_count'])) });
  await qsSheet.getByRole('button', { name: 'Create query set' }).click();
  await page.waitForURL(/\/query-sets\//);
  const transactions = /\/query-sets\/([^/?]+)/.exec(page.url())![1]!;
  const oracleLoad = (
    await call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/query-sets`, {
      name: 'oracle_load',
      sourceFile: { fileName: 'oracle_load.sql', content: ORACLE_SOURCE },
      targetFile: { fileName: 'oracle_load-target.sql', content: ORACLE_TARGET },
    })
  ).id;

  // 4. A rule set.
  const ruleSet = (await call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/rule-sets`, { name: 'fuel-rules', yaml: RULES })).id;

  // 5. Three monitors: hourly with the wizard (UI); end of day and the chained Oracle check through the API.
  await page.goto(`${base}/monitors/new`, { waitUntil: 'networkidle' });
  await page.getByRole('textbox', { name: /^Monitor name/ }).fill('Transactions (hourly)');
  await page.getByRole('button', { name: 'Continue' }).click();
  await pick(page.getByRole('combobox', { name: /^Source/ }), 'Ascend');
  await pick(page.getByRole('combobox', { name: /^Target/ }), 'Vertrax');
  await page.getByRole('button', { name: 'Continue' }).click();
  await pick(page.getByRole('combobox', { name: /^Query set/ }), 'transactions');
  await page.getByRole('button', { name: 'Continue' }).click();
  await pick(page.getByRole('combobox', { name: /^Rule set/ }), 'fuel-rules');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('Every N hours', { exact: true }).click();
  await page.getByLabel('Every', { exact: true }).selectOption('1');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Review' })).toBeVisible();
  await page.getByRole('button', { name: 'Create monitor' }).click();
  await page.waitForURL(/\/monitors\/(?!new)[^/]+$/);
  const monitor = (name: string, body: Record<string, unknown>) =>
    call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/monitors`, { name, timezone: 'America/Chicago', ...body });
  const endOfDay = (
    await monitor('Transactions (end of day)', { sourceConnectionId: ascend, targetConnectionId: vertrax, querySetId: transactions, ruleSetId: ruleSet, schedule: { type: 'DAILY', time: '23:30' } })
  ).id;
  await monitor('Oracle load check', {
    sourceConnectionId: loaded,
    targetConnectionId: oracle,
    querySetId: oracleLoad,
    upstream: [{ monitorId: endOfDay, condition: 'ON_COMPLETION' }],
    freshness: { targetSql: 'SELECT CURRENT_TIMESTAMP AS last_loaded_at FROM DUAL', retryEveryMinutes: 5, maxWaitMinutes: 30 },
  });
  const monitors = (await sql<{ name: string; scheduleType: string; cronExpressions: string[] }>(`SELECT name, "scheduleType", "cronExpressions" FROM "Monitor" WHERE "projectId" = $1 ORDER BY name`, [projectId])).map((m) => [m.name, m.scheduleType, m.cronExpressions]);
  expect(monitors).toEqual([
    ['Oracle load check', 'MANUAL', []],
    ['Transactions (end of day)', 'DAILY', ['30 23 * * *']],
    ['Transactions (hourly)', 'EVERY_N_HOURS', ['0 */1 * * *']],
  ]);

  const runEndOfDay = async (before: string[]) => {
    const started = await call<{ runId: string }>(request, owner, 'POST', `/api/monitors/${endOfDay}/runs`, {});
    const run = await finished(projectId, 'Transactions (end of day)', before);
    expect(run.id).toBe(started.runId);
    return run;
  };

  // 6. Run end of day from the board; the Oracle load check follows it (CHAINED, after its freshness check).
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.screenshot({ path: info.outputPath('journey-board.png'), fullPage: true });
  await page.getByRole('button', { name: 'Run now: Transactions (end of day)' }).click();
  await expect(page.getByText('Run started')).toBeVisible();
  const first = await finished(projectId, 'Transactions (end of day)');
  expect(first.status).toBe('NEEDS_REVIEW');
  const chained = await finished(projectId, 'Oracle load check');
  expect(chained.trigger).toBe('CHAINED');
  expect(['PASSED', 'PASSED_WITH_EXCEPTIONS', 'NEEDS_REVIEW', 'FAILED']).toContain(chained.status);

  // 7. Classify: every "missing in target" difference of the first run at once (UI, same pattern)…
  await page.goto(`${base}/runs/${first.id}`, { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: new RegExp(CHECK) }).first().click();
  await page.waitForLoadState('networkidle');
  await page.getByRole('group', { name: /type/i }).getByRole('button', { name: /Missing in target/ }).click();
  await page.getByRole('button', { name: 'Open defect details' }).first().click();
  await page.getByRole('button', { name: 'Set tier', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /Set the tier/ });
  await dialog.getByRole('radio', { name: /same pattern/ }).check();
  await dialog.getByLabel('New tier').selectOption('EXPECTED');
  await dialog.getByLabel('Reason').fill('Retired statuses were not migrated on purpose');
  await dialog.getByRole('button', { name: 'Set tier', exact: true }).click();
  await expect(page.getByText('Tier set for 3 differences')).toBeVisible();

  // …then the same decision one difference at a time in two more runs. A bulk action counts once per run,
  // so evidence is 1 + 3 + 1 = 5 decisions from 3 runs (DVT_SUGGESTION_MIN_EVIDENCE 5, _MIN_RUNS 2).
  const reason = 'Retired statuses were not migrated on purpose';
  const second = await runEndOfDay([first.id]);
  for (const d of await missingInTarget(second.id)) await call(request, owner, 'POST', `/api/runs/${second.id}/decisions`, { defectIds: [d.id], toTier: 'EXPECTED', reason });
  const third = await runEndOfDay([first.id, second.id]);
  const [one] = await missingInTarget(third.id);
  await call(request, owner, 'POST', `/api/runs/${third.id}/decisions`, { defectIds: [one!.id], toTier: 'EXPECTED', reason });

  // 8. Accept the suggested rule in the Rule suggestions tab.
  await expect
    .poll(async () => (await call<{ open: number }>(request, owner, 'GET', `/api/projects/${projectId}/suggestions`)).open, { timeout: 60_000, intervals: [1000] })
    .toBe(1);
  await page.goto(`${base}?tab=suggestions`, { waitUntil: 'networkidle' });
  const card = page.getByRole('article').filter({ hasText: CHECK });
  await expect(card.getByText(/5 decisions from 3 runs/)).toBeVisible();
  await card.getByRole('button', { name: 'Accept…' }).click();
  const accept = page.getByRole('dialog', { name: 'Accept rule suggestion' });
  await accept.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.getByText('Rule added to fuel-rules (v2)')).toBeVisible();
  await expect(accept).toBeHidden();
  await page.screenshot({ path: info.outputPath('journey-accepted.png'), fullPage: true });

  // 9. The next run of the hourly monitor (same rule set) classifies those differences as Expected by the new rule.
  const hourly = (await sql<{ id: string }>(`SELECT id FROM "Monitor" WHERE "projectId" = $1 AND name = 'Transactions (hourly)'`, [projectId]))[0]!.id;
  await call(request, owner, 'POST', `/api/monitors/${hourly}/runs`, {});
  const next = await finished(projectId, 'Transactions (hourly)');
  const defects = await missingInTarget(next.id);
  expect(defects).toHaveLength(3);
  for (const d of defects) {
    expect(d.tier).toBe('EXPECTED');
    expect(d.ruleName).toMatch(/missing in target/);
  }
});
