import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { actAs, call, checksFrom, createProject, PEOPLE, systemAdmin, userIdByOid } from './support';

/**
 * MR5 walkthrough (SPEC_MONITORS_AND_RULES §12): the project workspace tabs, a connection added in the
 * side sheet, a query set uploaded and versioned, a rule set edited in the YAML editor and tested against a
 * run, a monitor created with the wizard and run from the board, and the run's Match report. Each page is
 * checked with axe (no serious or critical WCAG 2.2 AA issues). Screenshots go to the test output folder.
 */

let bu = { id: '', slug: '' };
let owner = '';
let reader = '';
let projectId = '';
let base = '';

/** Selects the option whose text starts with `prefix` (wizard options carry engine/version suffixes). */
async function pick(select: Locator, prefix: string) {
  const value = await select.locator('option').filter({ hasText: prefix }).first().getAttribute('value');
  await select.selectOption(value!);
}

async function axe(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const bad = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${label} [${v.impact}] ${v.id}: ${v.help} — ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  expect(bad, bad.join('\n')).toEqual([]);
}

test.beforeAll(async ({ request }) => {
  const sys = await systemAdmin();
  bu = await call(request, sys, 'POST', '/api/bus', { name: `E2E Workspace ${Date.now()}`, owner: { entraOid: PEOPLE.owner.oid } });
  owner = await userIdByOid(PEOPLE.owner.oid);
  projectId = await createProject(request, owner, bu.id, 'Workspace walkthrough');
  await call(request, owner, 'POST', `/api/bus/${bu.id}/members`, { entraOid: PEOPLE.reader.oid, role: 'READER', projectIds: [projectId] });
  reader = await userIdByOid(PEOPLE.reader.oid);
  base = `/bu/${bu.slug}/projects/${projectId}`;
});

test('a new project asks for its type, name, description and time zone, then lands on its empty workspace', async ({ browser }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(`/bu/${bu.slug}/projects/new`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByText('Enter a project name.')).toBeVisible();
  await axe(page, 'new project form');
  await page.getByRole('textbox', { name: /^Project name/ }).fill('Fleet maintenance');
  await page.getByRole('textbox', { name: /^Description/ }).fill('Fleet systems move to the new warehouse');
  await page.getByRole('combobox', { name: /^Time zone/ }).fill('America/Chicago');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+\?tab=connections$/);
  await expect(page.getByRole('heading', { name: 'Fleet maintenance' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add connection' }).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('workspace-new-project.png'), fullPage: true });
  await axe(page, 'empty workspace');
  await page.goto(`/bu/${bu.slug}/projects`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('row', { name: /Fleet maintenance/ })).toContainText('No monitors yet');
});

test('the workspace opens on the monitors board, with every tab for an Owner', async ({ browser }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(base, { waitUntil: 'networkidle' });
  for (const tab of ['Monitors', 'Connections', 'Query sets', 'Rule sets', 'Rule suggestions', 'Runs', 'Settings']) {
    await expect(page.getByRole('tab', { name: new RegExp(`^${tab}`) })).toBeVisible();
  }
  await expect(page.getByRole('link', { name: 'New monitor' }).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('workspace-monitors.png'), fullPage: true });
  await axe(page, 'monitors tab');
});

test('a connection is added in the side sheet and shows its live slots', async ({ browser }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(`${base}?tab=connections`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Add connection' }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: /^Name/ }).fill('Target copy');
  await sheet.getByLabel('Queries at once').selectOption('2');
  await sheet.getByRole('textbox', { name: /^Host/ }).fill('localhost');
  await sheet.getByRole('spinbutton', { name: /^Port/ }).or(sheet.getByRole('textbox', { name: /^Port/ })).fill('5435');
  await sheet.getByRole('textbox', { name: /^Database/ }).fill('dvt_target');
  await sheet.getByRole('textbox', { name: /^Username/ }).fill('dvt_reader');
  await sheet.getByLabel(/^Password/).fill('tgt-Reader-pw-91c2');
  await sheet.getByLabel('SSL mode').selectOption('DISABLE');
  await sheet.getByRole('button', { name: 'Test connection' }).click();
  await expect(sheet.getByText(/^Connected/).first()).toBeVisible({ timeout: 30_000 });
  await axe(page, 'connection sheet');
  await sheet.getByRole('button', { name: 'Save connection' }).click();
  await expect(page.getByRole('cell', { name: 'PostgreSQL Target copy' })).toBeVisible();
  await expect(page.getByText('0 of 2 in use')).toBeVisible();
  await page.screenshot({ path: info.outputPath('workspace-connections.png'), fullPage: true });
  await axe(page, 'connections tab');
});

test('a query set is uploaded, replaced as version 2 and compared with version 1', async ({ browser }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(`${base}?tab=query-sets`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'New query set' }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: /^Name/ }).fill('Customers only');
  await sheet.locator('input[type=file]').setInputFiles({ name: 'customers.sql', mimeType: 'text/plain', buffer: Buffer.from(checksFrom('fixtures/checks/source_checks.sql', ['customers_row_count'])) });
  await sheet.getByRole('checkbox', { name: 'Use the source file for the target too' }).click();
  await sheet.locator('input[type=file]').nth(1).setInputFiles({ name: 'customers-target.sql', mimeType: 'text/plain', buffer: Buffer.from(checksFrom('fixtures/checks/target_checks.sql', ['customers_row_count'])) });
  await sheet.getByRole('button', { name: 'Create query set' }).click();
  await page.waitForURL(/\/query-sets\//);
  await expect(page.getByRole('heading', { level: 1, name: 'Customers only' })).toBeVisible();
  await expect(page.getByText('customers_row_count').first()).toBeVisible();
  await axe(page, 'query set page');

  await page.locator('input[type=file]').first().setInputFiles({ name: 'customers-v2.sql', mimeType: 'text/plain', buffer: Buffer.from(checksFrom('fixtures/checks/source_checks.sql', ['customers_row_count', 'revenue_total'])) });
  await page.locator('input[type=file]').nth(1).setInputFiles({ name: 'customers-target-v2.sql', mimeType: 'text/plain', buffer: Buffer.from(checksFrom('fixtures/checks/target_checks.sql', ['customers_row_count', 'revenue_total'])) });
  await page.getByRole('button', { name: 'Save as new version' }).click();
  await expect(page.getByText('Saved as version 2')).toBeVisible();
  await page.getByRole('button', { name: 'Compare with current' }).click();
  await expect(page.getByText(/^Source · v1/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('query-set.png'), fullPage: true });
  await axe(page, 'query set diff');
});

test('a rule set is edited with live validation, saved as a new version and tested against a run', async ({ browser, request }, info) => {
  const yaml = readFileSync('examples/transaction-rules.yaml', 'utf8');
  const created = await call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/rule-sets`, { name: 'Transactions', yaml });
  // A finished run to test against: run the project's Default monitor.
  const started = await call<{ runId: string }>(request, owner, 'POST', `/api/projects/${projectId}/runs`);
  await expect.poll(async () => (await call<{ status: string }>(request, owner, 'GET', `/api/runs/${started.runId}`)).status, { timeout: 90_000 }).not.toBe('RUNNING');

  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(`${base}/rule-sets/${created.id}`, { waitUntil: 'networkidle' });
  const editor = page.getByRole('textbox', { name: 'Rule set YAML' });
  await expect(editor).toBeVisible();
  await expect(page.getByText('No problems found')).toBeVisible();
  // Break it: an unknown tier is reported inline as you type.
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\n  - name: Broken\n    when: {}\n    tier: maybe\n');
  await expect(page.getByText(/problem/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save new version' })).toBeDisabled();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByText('No problems found')).toBeVisible();
  await axe(page, 'rule set editor');

  await page.getByRole('button', { name: 'Test' , exact: true }).click();
  await expect(page.getByText(/would change tier/)).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath('rule-set.png'), fullPage: true });
  await axe(page, 'rule set dry run');
});

test('a monitor is created with the wizard, runs from the board and its report has a Match report', async ({ browser }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(`${base}/monitors/new`, { waitUntil: 'networkidle' });
  await page.getByRole('textbox', { name: /^Monitor name/ }).fill('Customers check');
  await axe(page, 'wizard step 1');
  await page.getByRole('button', { name: 'Continue' }).click();
  await pick(page.getByRole('combobox', { name: /^Source/ }), 'Source (');
  await pick(page.getByRole('combobox', { name: /^Target/ }), 'Target copy');
  await axe(page, 'wizard step 2');
  await page.getByRole('button', { name: 'Continue' }).click();
  await pick(page.getByRole('combobox', { name: /^Query set/ }), 'Customers only');
  await page.getByRole('button', { name: 'Continue' }).click();
  await pick(page.getByRole('combobox', { name: /^Rule set/ }), 'Transactions');
  await page.getByRole('button', { name: 'Continue' }).click();
  await axe(page, 'wizard step 5');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Review' })).toBeVisible();
  await axe(page, 'wizard review');
  await page.getByRole('button', { name: 'Create monitor' }).click();
  await page.waitForURL(/\/monitors\/(?!new)[^/]+$/);
  await expect(page.getByRole('heading', { level: 1, name: /Customers check/ })).toBeVisible();
  await axe(page, 'monitor page');

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Run now: Customers check' }).click();
  await expect(page.getByText('Run started')).toBeVisible();
  // The board's run went to the worker: wait for it, then open its report and the Match report view.
  let runId = '';
  await expect
    .poll(async () => {
      const r = await page.evaluate(async (id) => (await (await fetch(`/api/projects/${id}/runs`)).json()) as { runs: { id: string; status: string; monitorName?: string }[] }, projectId);
      const latest = r.runs[0];
      runId = latest?.id ?? '';
      return latest?.status ?? 'NONE';
    }, { timeout: 90_000, intervals: [1000] })
    .not.toMatch(/^(RUNNING|NONE)$/);
  await page.goto(`${base}/runs/${runId}`, { waitUntil: 'networkidle' });
  await expect(page.getByText('Customers check').first()).toBeVisible();
  await axe(page, 'run report');
  await page.getByRole('link', { name: 'Match report' }).click();
  await expect(page.getByRole('heading', { name: 'Match report' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('match-report.png'), fullPage: true });
  await axe(page, 'match report');
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.screenshot({ path: info.outputPath('board-after-run.png'), fullPage: true });
});

test('a Report Reader sees the board, connection summaries and runs, but no query sets or rule sets', async ({ browser }, info) => {
  const page = await (await actAs(browser, reader)).newPage();
  await page.goto(base, { waitUntil: 'networkidle' });
  await expect(page.getByRole('tab', { name: /^Monitors/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^Connections/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^Query sets/ })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /^Rule sets/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'New monitor' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'More actions' })).toHaveCount(0); // no Duplicate or Delete
  await page.goto(`${base}?tab=connections`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('button', { name: 'Add connection' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('reader-workspace.png'), fullPage: true });
  await axe(page, 'reader workspace');
});

test('a project is duplicated from its menu: the copy opens with the same connections (D-143)', async ({ browser }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Duplicate project' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: 'Name of the copy' })).toHaveValue('Copy of Workspace walkthrough');
  await axe(page, 'duplicate dialog');
  await dialog.getByRole('button', { name: 'Duplicate project' }).click();
  await expect(page.getByRole('heading', { name: 'Copy of Workspace walkthrough' })).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(projectId));
  await page.goto(`${page.url().split('?')[0]}?tab=connections`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('cell', { name: 'PostgreSQL Target copy' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('workspace-duplicate.png'), fullPage: true });
  await axe(page, 'duplicated workspace');
});
