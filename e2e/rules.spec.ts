import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { actAs, call, createProject, PEOPLE, runAndWait, systemAdmin, userIdByOid } from './support';

/**
 * Rules demo (SPEC_MONITORS_AND_RULES §6, §12.5 on the current data model): the example rule set is saved
 * through the API, a run against the fixtures is classified, and the report shows tiers and rule names.
 * A Report Reader sees tiers and rule names but never the YAML. Screenshots go to the test output folder.
 */

const yaml = readFileSync('examples/transaction-rules.yaml', 'utf8');
let bu = { id: '', slug: '' };
let owner = '';
let reader = '';
let projectId = '';
let runId = '';

test.beforeAll(async ({ request }) => {
  const sys = await systemAdmin();
  bu = await call(request, sys, 'POST', '/api/bus', { name: `E2E Rules ${Date.now()}`, owner: { entraOid: PEOPLE.owner.oid } });
  owner = await userIdByOid(PEOPLE.owner.oid);
  projectId = await createProject(request, owner, bu.id, 'Transactions');
  await call(request, owner, 'POST', `/api/bus/${bu.id}/members`, { entraOid: PEOPLE.reader.oid, role: 'READER', projectIds: [projectId] });
  reader = await userIdByOid(PEOPLE.reader.oid);
  const saved = await call<{ warnings: unknown[] }>(request, owner, 'PUT', `/api/projects/${projectId}/rule-set`, { yaml });
  expect(saved.warnings).toEqual([]);
  runId = (await runAndWait(request, owner, projectId)).id;
});

test('the Rule sets tab lists the saved rule set and its editor shows the rules to an Owner', async ({ browser }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(`/bu/${bu.slug}/projects/${projectId}?tab=rule-sets`, { waitUntil: 'networkidle' });
  await page.getByRole('tabpanel').getByRole('link').first().click();
  await page.waitForURL(/\/rule-sets\//);
  await expect(page.getByText('Missing customer').first()).toBeVisible();
  await expect(page.getByText('No problems found')).toBeVisible();
  await page.screenshot({ path: info.outputPath('rules-tab.png'), fullPage: true });
});

test('the run report shows tiers, tier counts and rule names; the tier filter narrows the differences', async ({ browser }, info) => {
  const page = await (await actAs(browser, owner)).newPage();
  await page.goto(`/bu/${bu.slug}/projects/${projectId}/runs/${runId}`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/extreme/i);
  await expect(page.getByText('transaction-rules').first()).toBeVisible();
  // A manual-only project has no time window: the Window fact is hidden.
  await expect(page.locator('dt').filter({ hasText: /^Trigger$/ })).toBeVisible();
  await expect(page.locator('dt').filter({ hasText: /^Window$/ })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('report.png'), fullPage: true });

  const full = page.getByRole('link', { name: /customers_full_compare/ }).first();
  await full.click();
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Balance within tolerance').first()).toBeVisible();
  await expect(page.getByText('Missing customer').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('report-check.png'), fullPage: true });

  // Filter to Extreme: the Expected balance difference disappears, the missing customers stay.
  await page.getByRole('button', { name: /^Extreme/ }).first().click();
  await expect(page).toHaveURL(/[?&]tier=/);
  await expect(page.getByText('Balance within tolerance')).toHaveCount(0);
  await expect(page.getByText('Missing customer').first()).toBeVisible();
});

test('a Report Reader sees tiers and rule names but not the Rule sets tab or the YAML', async ({ browser, request }, info) => {
  const page = await (await actAs(browser, reader)).newPage();
  await page.goto(`/bu/${bu.slug}/projects/${projectId}`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('tab', { name: /^Rule sets/ })).toHaveCount(0);
  await page.goto(`/bu/${bu.slug}/projects/${projectId}/runs/${runId}`, { waitUntil: 'networkidle' });
  await expect(page.getByText('transaction-rules').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('report-reader.png'), fullPage: true });
  const res = await request.get(`/api/projects/${projectId}/rule-set`, { headers: { 'x-dvt-test-user': reader } });
  expect(res.status()).toBe(403);
});
