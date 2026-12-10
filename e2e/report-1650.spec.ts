import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { actAs, call, PEOPLE, runAndWait, sql, systemAdmin, userIdByOid } from './support';

/**
 * The run report for the cross-engine test in docs/Test_reports/DVT-test-feedback_1650.md:
 * MySQL `clients` → PostgreSQL `customers` with 13 injected defects (fixtures/cross-engine-customers).
 * Checks how the defects read (F3 NULL vs absent, F4 whitespace and Difference, F5 labels, F6 row preview,
 * F8 key column) on screen and in the print view.
 */
const conn = (engine: 'MYSQL' | 'POSTGRES', label: string, port: number, database: string, password: string, sslMode: string) => ({
  label,
  engine,
  connectionType: 'DIRECT',
  authMethod: 'PASSWORD',
  sslMode,
  queryTimeoutSec: 60,
  host: 'localhost',
  port,
  database,
  username: 'dvt_reader',
  password,
});
const checks = (f: string) => ({ fileName: f, content: readFileSync(`fixtures/cross-engine-customers/checks/${f}`, 'utf8') });

let report = '';
let owner = '';

test.beforeAll(async ({ request }) => {
  const sys = await systemAdmin();
  const bu = await call<{ id: string; slug: string }>(request, sys, 'POST', '/api/bus', { name: `Report 1650 ${Date.now()}`, owner: { entraOid: PEOPLE.owner.oid } });
  owner = await userIdByOid(PEOPLE.owner.oid);
  const project = await call<{ id: string }>(request, owner, 'POST', '/api/projects', {
    buId: bu.id,
    name: 'clients-test',
    timezone: 'UTC',
    schedule: { type: 'MANUAL' },
    source: { connection: conn('MYSQL', 'Legacy Mysql', 3307, 'dvt_xe_source', 'tgt-Mysql-pw-4b8e', 'REQUIRE'), sqlFile: checks('legacy_mysql_checks.sql') },
    target: { connection: conn('POSTGRES', 'target postgresql', 5435, 'dvt_xe_defects', 'tgt-Reader-pw-91c2', 'DISABLE'), sqlFile: checks('target_postgres_checks.sql') },
  });
  const run = await runAndWait(request, owner, project.id);
  expect(run.status).toBe('FAILED');
  const [full] = await sql<{ id: string }>(`SELECT id FROM "CheckResult" WHERE "runId" = $1 AND "checkName" = 'customers_full_compare'`, [run.id]);
  report = `/bu/${bu.slug}/projects/${project.id}/runs/${run.id}?check=${full.id}`;
});

async function open(browser: import('@playwright/test').Browser, url: string): Promise<Page> {
  const page = await (await actAs(browser, owner)).newPage();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(url, { waitUntil: 'networkidle' });
  return page;
}

/** F3/F4/F8 on one defect table: 13 rows, the report's acceptance criteria. */
async function expectReadableDefects(table: import('@playwright/test').Locator) {
  await expect(table.getByRole('columnheader', { name: 'Key (customer_id)' })).toBeVisible();
  const row = (key: string, column?: string) =>
    table.getByRole('row').filter({ has: table.page().getByRole('cell', { name: key, exact: true }) }).filter(column ? { hasText: column } : {});
  // F3: the NULL badge only for the real NULL (id 22 / postal_code); absent sides say "(no row)".
  await expect(table.getByText('NULL', { exact: true })).toHaveCount(1);
  await expect(row('22', 'postal_code').getByText('NULL', { exact: true })).toBeVisible();
  await expect(table.getByText('(no row)', { exact: true })).toHaveCount(4);
  // The duplicate key shows its rows per side.
  await expect(row('10').getByText('1 row', { exact: true })).toBeVisible();
  await expect(row('10').getByText('2 rows', { exact: true })).toBeVisible();
  // F6: missing and extra rows preview their first non-key columns, in query order.
  await expect(row('21').getByText('Uma, Patel, uma.patel@example.com')).toBeVisible();
  await expect(row('26').getByText('Yuki, Tanaka, yuki.tanaka@example.com')).toBeVisible();
  // F5
  await expect(row('26').getByText('Extra in target')).toBeVisible();
  await expect(table.getByText('Missing in source')).toHaveCount(0);
  // F4: the trailing space is drawn, and text mismatches are classified.
  await expect(row('12', 'city').getByText('(space)')).toHaveCount(1);
  await expect(row('12', 'city').getByText('Whitespace only')).toBeVisible();
  await expect(row('20', 'email').getByText('Case only')).toBeVisible();
  await expect(row('16', 'last_name').getByText('Accents only')).toBeVisible();
  await expect(row('22', 'postal_code').getByText('NULL vs value')).toBeVisible();
  await expect(row('5', 'phone').getByText('Different')).toBeVisible();
}

test('the run report reads the defects unambiguously (test report 1650: F3–F6, F8)', async ({ browser }, info) => {
  const page = await open(browser, report);
  const table = page.getByRole('table', { name: 'Defects found by customers_full_compare' });
  await expect(table).toBeVisible();
  await expectReadableDefects(table);
  await expect(page.getByRole('button', { name: /Extra in target/ })).toBeVisible();
  // The details panel lists the full row in query order (D-098), not jsonb's key order.
  await table.getByRole('button', { name: 'Uma, Patel, uma.patel@example.com' }).click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('term')).toHaveText(['customer_id', 'first_name', 'last_name', 'email', 'phone', 'street_address', 'city', 'state', 'postal_code', 'country']);
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.screenshot({ path: info.outputPath('report-1650.png'), fullPage: true });
});

test('the print view reads the same way (test report 1650: F3–F6, F8)', async ({ browser }, info) => {
  const page = await open(browser, report.replace(/\?check=.*/, '?print=1'));
  await page.emulateMedia({ media: 'print' });
  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: /customers_full_compare/ }) });
  await expectReadableDefects(section.getByRole('table'));
  await page.screenshot({ path: info.outputPath('report-1650-print.png'), fullPage: true });
});
