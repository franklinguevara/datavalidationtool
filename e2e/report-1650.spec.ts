import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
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
let projectId = '';
let projectUrl = '';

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
  projectId = project.id;
  projectUrl = `/bu/${bu.slug}/projects/${project.id}`;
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
  // F12: an aggregate check's one-row results say so.
  await expect(page.getByRole('row', { name: /customers_row_count/ }).getByRole('cell', { name: '1 (aggregate)' })).toHaveCount(2);
  await expect(page.getByRole('row', { name: /customers_full_compare/ }).getByText('(aggregate)')).toHaveCount(0);
  // The details panel lists the full row in query order (D-098), not jsonb's key order.
  await table.getByRole('button', { name: 'Uma, Patel, uma.patel@example.com' }).click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('term')).toHaveText(['customer_id', 'first_name', 'last_name', 'email', 'phone', 'street_address', 'city', 'state', 'postal_code', 'country']);
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.screenshot({ path: info.outputPath('report-1650.png'), fullPage: true });
});

test('the report records how each check compared, with which SQL and as which user (test report 1650: F9, F10, F11)', async ({ browser }) => {
  const page = await open(browser, report);
  const sha = (f: string) => createHash('sha256').update(checks(f).content, 'utf8').digest('hex');
  // F11: the database user, never a password.
  await expect(page.getByText('dvt_reader@localhost:3307 / dvt_xe_source')).toBeVisible();
  await expect(page.getByText('dvt_reader@localhost:5435 / dvt_xe_defects')).toBeVisible();
  // F9: which checks files ran, by fingerprint.
  await expect(page.getByText(`SHA-256 ${sha('legacy_mysql_checks.sql')}`)).toBeVisible();
  await expect(page.getByText(`SHA-256 ${sha('target_postgres_checks.sql')}`)).toBeVisible();
  // F10: descriptions in the checks table and on the check.
  await expect(page.getByRole('rowheader', { name: /customers_row_count/ })).toContainText('Legacy and new system hold the same number of customer records');
  const detail = page.locator('#check-detail');
  await expect(detail.getByText('Every customer row must match on all business columns')).toBeVisible();
  // F9: the comparison settings, then the SQL behind a disclosure.
  const settings = detail.getByRole('definition');
  await expect(settings).toHaveText(['customer_id', 'None', 'Exact', 'Off', 'Off']);
  await expect(detail.getByText('FROM clients')).toBeHidden();
  await detail.getByText('SQL and fingerprints').click();
  await expect(detail.getByText(/FROM clients/)).toBeVisible();
  await expect(detail.getByText(/FROM customers/)).toBeVisible();
  await expect(detail.getByText(/^SHA-256 [0-9a-f]{64}$/)).toHaveCount(2);
});

test('the print view reads the same way (test report 1650: F3–F6, F8)', async ({ browser }, info) => {
  const page = await open(browser, report.replace(/\?check=.*/, '?print=1'));
  await page.emulateMedia({ media: 'print' });
  const section = page.locator('section').filter({ has: page.getByRole('heading', { level: 2, name: /customers_full_compare/ }) });
  await expectReadableDefects(section.getByRole('table'));
  // F9/F10 on paper: settings with each failing check, and an appendix of every check as run.
  await expect(section.getByText('Every customer row must match on all business columns')).toBeVisible();
  const appendix = page.getByRole('region', { name: 'Appendix: checks as run' });
  await expect(appendix.getByRole('heading', { level: 3 })).toHaveText(['customers_row_count', 'customers_full_compare']);
  await expect(appendix.getByText(/FROM clients/)).toHaveCount(2);
  await expect(appendix.getByText(/^SHA-256 [0-9a-f]{64}$/)).toHaveCount(4);
  await page.screenshot({ path: info.outputPath('report-1650-print.png'), fullPage: true });
});

/** Letter and A4 widths minus the 14 mm side margins of `@page` (globals.css), in CSS px. */
const PAPER = [
  { name: 'Letter', format: 'Letter', width: Math.floor(8.5 * 96 - (2 * 14 * 96) / 25.4) },
  { name: 'A4', format: 'A4', width: Math.floor((210 - 2 * 14) * (96 / 25.4)) },
] as const;

/** Under print media: no scrollable box, no clipped text, nothing wider than the paper. */
async function printProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const label = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${[...el.classList].slice(0, 4).join('.')} “${(el.textContent ?? '').trim().slice(0, 40)}”`;
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || el.closest('.sr-only') || el.clientWidth <= 1) continue;
      const scrollX = /auto|scroll/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
      const scrollY = /auto|scroll/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1;
      if (scrollX || scrollY) out.push(`scrolls: ${label(el)}`);
      else if (/hidden|clip/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1) out.push(`clipped: ${label(el)}`);
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 1) {
      out.push(`page ${document.documentElement.scrollWidth}px wider than ${window.innerWidth}px`);
      // Name the outermost elements that stick out past the paper edge.
      const over = (el: Element) => el.getBoundingClientRect().right > window.innerWidth + 1;
      for (const el of document.querySelectorAll('body *')) {
        if (over(el) && el.parentElement && !over(el.parentElement) && !el.closest('.sr-only')) out.push(`too wide (${Math.round(el.getBoundingClientRect().width)}px): ${label(el)}`);
      }
    }
    return out;
  });
}

for (const paper of PAPER) {
  test(`printing fits ${paper.name} paper: no scrollbars, no clipped rows (test report 1650: F7)`, async ({ browser }, info) => {
    for (const [name, url] of [
      ['print view', report.replace(/\?check=.*/, '?print=1')],
      ['report page (Ctrl+P)', report],
    ] as const) {
      const page = await open(browser, url);
      await page.setViewportSize({ width: paper.width, height: 1000 });
      await page.emulateMedia({ media: 'print' });
      await expect.soft(await printProblems(page), `${name} on ${paper.name}`).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${name.split(' ')[0]}-${paper.name}.png`), fullPage: true });
      if (name === 'print view') {
        // Every key is printed whole.
        for (const key of ['3', '5', '10', '26']) await expect(page.getByRole('cell', { name: key, exact: true }).first()).toBeVisible();
        await page.pdf({ path: info.outputPath(`report-1650-${paper.name}.pdf`), format: paper.format, printBackground: true });
      } else {
        await page.pdf({ path: info.outputPath(`report-1650-page-${paper.name}.pdf`), format: paper.format, printBackground: true });
      }
      await page.close();
    }
  });
}

test('a run recorded before the evidence trail and column order still opens (D-098, D-100)', async ({ browser, request }) => {
  const run = await runAndWait(request, owner, projectId);
  // What a run stored before those changes: no column order, no user, no file or SQL fingerprints.
  await sql(`UPDATE "CheckResult" SET "sourceColumns" = '{}', "targetColumns" = '{}' WHERE "runId" = $1`, [run.id]);
  await sql(
    `UPDATE "Run" SET snapshot = jsonb_set(
       snapshot #- '{source,username}' #- '{source,checksFile}' #- '{target,username}' #- '{target,checksFile}',
       '{checks}',
       (SELECT jsonb_agg(c - 'sourceSqlSha256' - 'targetSqlSha256') FROM jsonb_array_elements(snapshot->'checks') c))
     WHERE id = $1`,
    [run.id],
  );
  const [full] = await sql<{ id: string }>(`SELECT id FROM "CheckResult" WHERE "runId" = $1 AND "checkName" = 'customers_full_compare'`, [run.id]);
  const errors: string[] = [];
  const page = await open(browser, `${projectUrl}/runs/${run.id}?check=${full.id}`);
  page.on('pageerror', (e) => errors.push(e.message));
  // Classified (no rule set): all 14 differences are Review.
  await expect(page.getByRole('heading', { level: 1, name: '14 differences need review' })).toBeVisible();
  await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
  // Old runs: SQL fingerprints computed from the stored SQL; no user or checks file to show.
  await expect(page.getByText('dvt_reader@')).toHaveCount(0);
  const detail = page.locator('#check-detail');
  await detail.getByText('SQL and fingerprints').click();
  await expect(detail.getByText(/^SHA-256 [0-9a-f]{64}$/)).toHaveCount(2);
  // Rows still preview (in stored row order) and open.
  const table = detail.getByRole('table');
  await expect(table.getByRole('row')).toHaveCount(14);
  await page.goto(`${projectUrl}/runs/${run.id}?print=1`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('region', { name: 'Appendix: checks as run' })).toBeVisible();
  await expect(page.getByText(/something went wrong/i)).toHaveCount(0);

  // A run recorded before deviation rules (no tier status) keeps the Phase 1 verdict and counts.
  await sql(`UPDATE "Run" SET "tierStatus" = NULL WHERE id = $1`, [run.id]);
  await page.goto(`${projectUrl}/runs/${run.id}?check=${full.id}`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { level: 1, name: '2 of 2 checks found differences' })).toBeVisible();
  await expect(page.getByText('14 defects, 0 accepted')).toBeVisible();
  await expect(page.getByText('Not classified').first()).toBeVisible();
  await expect(page.getByRole('group', { name: 'Tier' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

// Last: it renames the target connection the earlier tests read.
test('a connection is renamed without re-entering its password (test report 1650: F12)', async ({ browser, request }) => {
  const page = await open(browser, projectUrl);
  await page.getByRole('button', { name: 'Edit target database target postgresql' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: /^Label/ }).fill('Target PostgreSQL');
  await sheet.getByRole('button', { name: 'Save changes' }).click();
  await expect(sheet).toBeHidden();
  // The saved password was kept: the next run connects and finds the same differences.
  const run = await runAndWait(request, owner, projectId);
  expect(run.status).toBe('FAILED');
  await page.goto(`${projectUrl}/runs/${run.id}`, { waitUntil: 'networkidle' });
  await expect(page.getByText('Target PostgreSQL', { exact: true })).toBeVisible();
  await expect(page.getByText('14 to review across 2 checks.')).toBeVisible();
});
