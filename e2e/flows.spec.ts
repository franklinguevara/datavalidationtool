import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { actAs, call, PEOPLE, systemAdmin, userIdByOid, waitForRun } from './support';

/**
 * Flow health UI (SPEC_FLOW_HEALTH §7, §12 E2E; BUILD_PLAN FH4 checkpoint): a parallel environment project is
 * created in the UI, its three connections, query set and rule set through the API, a flow in the UI, then a
 * flow monitor replays the synthetic fixtures (fixtures/flows) at fake-clock hours via Run now with a custom
 * window. The board, an order page and the flow editor are checked with axe (no serious or critical
 * WCAG 2.2 AA issues), and a Report Reader sees them read-only. Screenshots go to the test output folder.
 */
test.describe.configure({ mode: 'serial' });

const T0 = Date.UTC(2026, 11, 1, 0, 0);
const at = (h: number) => new Date(T0 + h * 3_600_000).toISOString();
const fixture = (p: string) => readFileSync(`fixtures/flows/${p}`, 'utf8');
const pg = (port: number, database: string, password: string, label: string) => ({
  label,
  engine: 'POSTGRES',
  connectionType: 'DIRECT',
  authMethod: 'PASSWORD',
  sslMode: 'DISABLE',
  queryTimeoutSec: 60,
  host: 'localhost',
  port,
  database,
  username: 'dvt_reader',
  password,
});

let bu = { id: '', slug: '' };
let owner = '';
let reader = '';
let projectId = '';
let flowId = '';
let base = '';
let monitorId = '';

async function runAt(request: Parameters<typeof call>[0], h: number) {
  const r = await call<{ runId: string }>(request, owner, 'POST', `/api/monitors/${monitorId}/runs`, { window: { start: at(h - 1), end: at(h) } });
  const done = await waitForRun(request, owner, projectId, r.runId);
  expect(done.status, `run at ${h}h`).not.toBe('ERROR');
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
  bu = await call(request, sys, 'POST', '/api/bus', { name: `E2E Flows ${Date.now()}`, owner: { entraOid: PEOPLE.owner.oid } });
  owner = await userIdByOid(PEOPLE.owner.oid);
});

test('a parallel environment project starts on an empty flow board', async ({ browser, request }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(`/bu/${bu.slug}/projects/new`, { waitUntil: 'networkidle' });
  await page.getByRole('radio', { name: /Parallel environment/ }).check();
  await expect(page.getByText(/three databases/)).toBeVisible();
  await axe(page, 'new project with type');
  await page.getByRole('textbox', { name: /^Project name/ }).fill('Fuel orders parallel run');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/projects\/[^/?]+\?tab=connections$/);
  projectId = /\/projects\/([^/?]+)/.exec(page.url())![1]!;
  base = `/bu/${bu.slug}/projects/${projectId}`;

  await page.goto(base, { waitUntil: 'networkidle' });
  const tabs = page.getByRole('tab');
  await expect(tabs.first()).toHaveText('Flow board');
  await expect(page.getByRole('tab', { name: /^Flows/ })).toBeVisible();
  await expect(page.getByText('No flows yet').first()).toBeVisible();
  await axe(page, 'empty flow board');
  await page.screenshot({ path: info.outputPath('flow-board-empty.png'), fullPage: true });

  // Connections, query set and rule set the way the workspace builder makes them (MR flows are covered elsewhere).
  await call(request, owner, 'POST', `/api/bus/${bu.id}/members`, { entraOid: PEOPLE.reader.oid, role: 'READER', projectIds: [projectId] });
  reader = await userIdByOid(PEOPLE.reader.oid);
});

test('a flow is created in the UI; the editor validates, previews the stages and keeps versions', async ({ browser, request }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(`${base}?tab=flows`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'New flow' }).first().click();
  await page.getByRole('button', { name: 'Create flow' }).click();
  await expect(page.getByText('Use lowercase letters, digits and _, starting with a letter.')).toBeVisible();
  await page.getByRole('textbox', { name: /^Flow id/ }).fill('fuel_order');
  await page.getByRole('textbox', { name: /^Label/ }).fill('Fuel order');
  await page.getByRole('radio', { name: /minimal flow/ }).check();
  await axe(page, 'new flow sheet');
  await page.getByRole('button', { name: 'Create flow' }).click();
  await page.waitForURL(/\/flows\/[^/]+$/);
  flowId = /\/flows\/([^/?]+)$/.exec(page.url())![1]!;
  await expect(page.getByRole('heading', { level: 1, name: 'Fuel order' })).toBeVisible();
  await expect(page.getByText('No problems found')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Stages' })).toBeVisible();

  // The fixture flow as version 2 (same flow id), then the editor shows it, its preview and the history.
  await call(request, owner, 'PUT', `/api/flows/${flowId}`, { yaml: fixture('flow.yaml'), changeNote: 'Fixture stages' });
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByText('version 2').first()).toBeVisible();
  await expect(page.getByText('Delivered', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Fixture stages')).toBeVisible();
  await page.getByRole('button', { name: 'Compare with editor' }).last().click();
  await axe(page, 'flow editor');
  await page.screenshot({ path: info.outputPath('flow-editor.png'), fullPage: true });
});

test('a flow monitor replays the fixtures on a fake clock', async ({ request }) => {
  const conn = (c: ReturnType<typeof pg>) => call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/connections`, { name: c.label, connection: c });
  const ascend = await conn(pg(5434, 'dvt_source', 'src-Reader-pw-7f3a', 'Ascend-like'));
  const vertrax = await conn(pg(5435, 'dvt_target', 'tgt-Reader-pw-91c2', 'Vertrax-like'));
  const smartdrops = await conn(pg(5434, 'dvt_source', 'src-Reader-pw-7f3a', 'SmartDrops-like'));
  const qs = await call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/query-sets`, {
    name: 'Fuel order flow',
    sourceFile: { fileName: 'ascend_checks.sql', content: fixture('ascend_checks.sql') },
    targetFile: { fileName: 'vertrax_checks.sql', content: fixture('vertrax_checks.sql') },
  });
  const rs = await call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/rule-sets`, { name: 'fuel-order-rules', yaml: fixture('rules.yaml') });
  const m = await call<{ id: string }>(request, owner, 'POST', `/api/projects/${projectId}/monitors`, {
    name: 'Fuel orders',
    sourceConnectionId: ascend.id,
    targetConnectionId: vertrax.id,
    bridgeConnectionId: smartdrops.id,
    querySetId: qs.id,
    ruleSetId: rs.id,
    flowDefinitionId: flowId,
    timezone: 'UTC',
  });
  monitorId = m.id;
  for (const h of [1, 12, 26, 52]) await runAt(request, h);
});

test('FH5: a broken order gets triage, is assigned, the next run shows it fixed, it is resolved and its region is ready', async ({ browser, request }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  // Triage tab: K17 broke at 52h (SmartDrops had no Vertrax order ID yet); its item is open.
  await page.goto(`${base}?tab=triage`, { waitUntil: 'networkidle' });
  const k17 = page.getByRole('row').filter({ hasText: 'K17' });
  await expect(k17).toContainText('Broken');
  await expect(k17).toContainText('Open');
  await expect(page.getByRole('heading', { name: 'Change every open item in this list' })).toBeVisible();
  await axe(page, 'triage tab');
  await page.screenshot({ path: info.outputPath('flow-triage.png'), fullPage: true });

  // Assign it and mark the fix in progress on the order page.
  await page.getByRole('link', { name: 'Open order K17' }).click();
  await page.waitForURL(/\/orders\//);
  const triage = page.getByRole('complementary', { name: 'Triage' });
  await triage.getByLabel('Owner').selectOption({ label: 'Olivia Owner' });
  await triage.getByLabel('Status').selectOption('FIX_IN_PROGRESS');
  await triage.getByLabel('Cause').selectOption('integration');
  await triage.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Triage saved')).toBeVisible();
  await expect(triage.getByLabel('Status')).toHaveValue('FIX_IN_PROGRESS');
  await expect(triage.getByRole('option', { name: 'Resolved' })).toBeDisabled(); // no run has shown it fixed yet
  await axe(page, 'order page triage editor');

  // The next run (54h) sees the Vertrax order ID: K17 is Healthy, so the item can be resolved.
  await runAt(request, 54);
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('main').getByText('Healthy', { exact: true }).first()).toBeVisible();
  await triage.getByLabel('Status').selectOption('RESOLVED');
  await triage.getByRole('button', { name: 'Save' }).click();
  await expect(triage.getByText(/^Resolved by Olivia Owner on /)).toBeVisible();
  await page.screenshot({ path: info.outputPath('flow-order-resolved.png'), fullPage: true });

  // Readiness per region: Darwin (K10, K14, K16 completed; K17 fixed and resolved) passes; the project is not ready yet.
  await call(request, owner, 'PUT', `/api/projects/${projectId}/readiness`, {
    yaml: 'readiness:\n  window_days: 30\n  criteria:\n    - broken_open: 0\n    - extreme_open: 0\n    - review_overdue: 0\n    - completed_rate_pct: { gte: 98 }\n  by: [region]\n',
  });
  await page.goto(`${base}?tab=readiness`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('status').filter({ hasText: 'Not ready' })).toBeVisible();
  const darwin = page.getByRole('region', { name: /^Darwin/ }).first(); // the group card (its table scroller shares the name)
  await expect(darwin.getByText('Pass').first()).toBeVisible(); // the group result
  await expect(darwin.getByText('Fail', { exact: true })).toHaveCount(0); // and every criterion
  const all = page.getByRole('region', { name: /^All orders/ }).first();
  await expect(all.getByText('Fail', { exact: true }).first()).toBeVisible(); // K2 is still broken elsewhere
  await axe(page, 'readiness tab');
  await page.screenshot({ path: info.outputPath('flow-readiness.png'), fullPage: true });
  const href = await page.getByRole('link', { name: 'Export PDF' }).getAttribute('href');
  const pdf = await page.request.get(href!);
  expect(pdf.status(), await pdf.text().catch(() => '')).toBe(200);
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  expect(pdf.headers()['content-disposition']).toMatch(/filename="dvt-readiness-fuel_order-.*\.pdf"/);
  expect((await pdf.body()).subarray(0, 5).toString('latin1')).toBe('%PDF-');
});

test('the board shows KPIs, the funnel, the trend and the work list; a funnel bar and search filter it', async ({ browser }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(base, { waitUntil: 'networkidle' });
  const kpis = page.getByRole('region', { name: 'Flow health' });
  await expect(kpis.getByRole('button', { name: /Broken\s*3/ })).toBeVisible();
  await expect(kpis.getByRole('button', { name: /Diverged\s*1/ })).toBeVisible();
  await expect(kpis.getByRole('button', { name: /Healthy\s*4/ })).toBeVisible(); // K11–K13 clean and on time; K17 fixed
  // Broken first, then Diverged; K2 (not created in Vertrax) is on the list with its first problem.
  const rows = page.getByRole('row');
  await expect(rows.filter({ hasText: 'K2' })).toContainText('Not created in Vertrax');
  await expect(rows.nth(1)).toContainText('Broken');
  await axe(page, 'flow board');
  await page.screenshot({ path: info.outputPath('flow-board.png'), fullPage: true });

  await page.getByRole('button', { name: /^Vertrax, Created in Vertrax: .* missing\. List them\./ }).click();
  await expect(page.getByRole('button', { name: /Remove filter Stage: Created in Vertrax/ })).toBeVisible();
  await expect(rows.filter({ hasText: 'K2' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'K3' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByRole('searchbox', { name: /Search by any ID/ }).fill('K9');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('1 order match')).toBeVisible();
  await expect(rows.filter({ hasText: 'K9' })).toContainText('Diverged');
});

test('an order page shows the two-lane timeline, stages, value differences and history', async ({ browser }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('searchbox', { name: /Search by any ID/ }).fill('K5');
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('combobox', { name: 'Show' }).selectOption('all');
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('link', { name: 'Open order K5' }).click();
  await page.waitForURL(/\/orders\//);
  await expect(page.getByRole('heading', { level: 1, name: /K5/ })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Timeline of order K5 in both systems' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Delivered totals differ' }).first()).toBeVisible();
  await expect(page.getByText('Ended in both systems with problems: Delivered totals differ (Totals differ: net_gallons 1000 vs 600)')).toBeVisible();
  await axe(page, 'order page');
  await page.screenshot({ path: info.outputPath('flow-order.png'), fullPage: true });

  // K9: the placeholder driver is an Extreme value difference from the rule set, linked to the run report.
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: 'Open order K9' }).click();
  await page.waitForURL(/\/orders\//);
  const diffs = page.getByRole('region', { name: 'Value differences' });
  await expect(diffs.getByText('Extreme').first()).toBeVisible();
  await expect(diffs.getByRole('link', { name: 'Open in run report' }).first()).toBeVisible();

  // K10: a clean order, completed in both systems with matching values and no problems.
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.getByRole('searchbox', { name: /Search by any ID/ }).fill('K10');
  await page.getByRole('combobox', { name: 'Show' }).selectOption('all');
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('link', { name: 'Open order K10' }).click();
  await page.waitForURL(/\/orders\//);
  await expect(page.getByRole('heading', { level: 1, name: /K10/ })).toBeVisible();
  await expect(page.getByRole('main').getByText('Completed', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('No open problems.')).toBeVisible();
});

test('a Report Reader sees the board, order pages and flows read-only', async ({ browser }, info) => {
  const page = await (await actAs(browser, reader)).newPage();
  await page.goto(base, { waitUntil: 'networkidle' });
  await expect(page.getByRole('tab').first()).toHaveText('Flow board');
  await expect(page.getByRole('link', { name: 'Open order K2' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /Settings/ })).toHaveCount(0);
  await axe(page, 'reader flow board');
  await page.getByRole('link', { name: 'Open order K2' }).click();
  await page.waitForURL(/\/orders\//);
  await expect(page.getByRole('heading', { name: 'Triage' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('flow-order-reader.png'), fullPage: true });

  await page.goto(`${base}?tab=flows`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('button', { name: 'New flow' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Open flow Fuel order (fixture)' }).click();
  await expect(page.getByText('You can view this flow. Maintainers and above can change it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save new version' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);

  // Triage and readiness: visible, nothing to change; exports allowed (assigned project).
  await page.goto(`${base}?tab=triage`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('link', { name: 'Open order K2' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Change every open item in this list' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Open order K2' }).click();
  await page.waitForURL(/\/orders\//);
  await expect(page.getByText('Read-only: you can view triage but not change it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept the problems' })).toHaveCount(0);
  await page.goto(`${base}?tab=readiness`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('link', { name: 'Export CSV' })).toBeVisible();
  await expect(page.getByText('Only people who can edit flows change the criteria.')).toBeAttached();
});
