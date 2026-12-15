import { expect, test } from '@playwright/test';
import { actAs, call, createProject, PEOPLE, runAndWait, sql, systemAdmin, userIdByOid } from './support';

/**
 * Analyst decisions and rule suggestions (SPEC_MONITORS_AND_RULES §8–9, §15 E2E): an Owner sets the tier of
 * every "missing in target" difference of a run at once ("same pattern"), decides the same in a second run,
 * reviews the rule DVT proposes in the Rule suggestions tab and accepts it; the next run classifies those
 * differences as Expected by the new rule.
 */

const CHECK = 'order_status_distribution'; // 3 MISSING_IN_TARGET + 3 MISSING_IN_SOURCE per run
const RULES = `version: 1
name: e2e-decisions
rules:
  - name: Schema drift
    when: { defect_types: [SCHEMA_MISMATCH] }
    tier: extreme
`;
let bu = { id: '', slug: '' };
let owner = '';
let projectId = '';
const runs: string[] = [];

const missingInTarget = (runId: string) =>
  sql<{ id: string; tier: string; ruleName: string | null }>(
    `SELECT d.id, d.tier, d."ruleName" FROM "Defect" d JOIN "CheckResult" c ON c.id = d."checkResultId"
     WHERE c."runId" = $1 AND c."checkName" = $2 AND d.type = 'MISSING_IN_TARGET' ORDER BY d.id`,
    [runId, CHECK],
  );

test.beforeAll(async ({ request }) => {
  const sys = await systemAdmin();
  bu = await call(request, sys, 'POST', '/api/bus', { name: `E2E Suggestions ${Date.now()}`, owner: { entraOid: PEOPLE.owner.oid } });
  owner = await userIdByOid(PEOPLE.owner.oid);
  projectId = await createProject(request, owner, bu.id, 'Order statuses', [CHECK], RULES);
  runs.push((await runAndWait(request, owner, projectId)).id);
  runs.push((await runAndWait(request, owner, projectId)).id);
});

test('set tier on every difference with the same pattern, then accept the suggested rule', async ({ browser, request }, info) => {
  test.setTimeout(180_000);
  const page = await (await actAs(browser, owner)).newPage();

  // 1. Report of run 1: open one "missing in target" difference and set Expected for all with that pattern.
  await page.goto(`/bu/${bu.slug}/projects/${projectId}/runs/${runs[0]}`, { waitUntil: 'networkidle' });
  await page.getByRole('link', { name: new RegExp(CHECK) }).first().click();
  await page.waitForLoadState('networkidle');
  await page.getByRole('group', { name: /type/i }).getByRole('button', { name: /Missing in target/ }).click();
  await page.getByRole('button', { name: 'Open defect details' }).first().click();
  await page.getByRole('button', { name: 'Set tier', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /Set the tier/ });
  await dialog.getByRole('radio', { name: /same pattern/ }).check();
  await dialog.getByLabel('New tier').selectOption('EXPECTED');
  await dialog.getByLabel('Reason').fill('Retired statuses were not migrated on purpose');
  await page.screenshot({ path: info.outputPath('set-tier.png'), fullPage: true });
  await dialog.getByRole('button', { name: 'Set tier', exact: true }).click();
  await expect(page.getByText('Tier set for 3 differences')).toBeVisible();
  expect((await missingInTarget(runs[0]!)).every((d) => d.tier === 'EXPECTED')).toBe(true);

  // 2. Run 2: three single decisions through the API (the bulk above counts once: 1 + 3 = 4 is not enough).
  for (const d of await missingInTarget(runs[1]!)) {
    await call(request, owner, 'POST', `/api/runs/${runs[1]}/decisions`, { defectIds: [d.id], toTier: 'EXPECTED', reason: 'Retired statuses were not migrated on purpose' });
  }
  // One more single decision in run 1 is impossible (all decided), so run 3 brings the fifth piece of evidence.
  runs.push((await runAndWait(request, owner, projectId)).id);
  const [extra] = await missingInTarget(runs[2]!);
  await call(request, owner, 'POST', `/api/runs/${runs[2]}/decisions`, { defectIds: [extra!.id], toTier: 'EXPECTED', reason: 'Retired statuses were not migrated on purpose' });

  // 3. The worker refreshes suggestions after each decision.
  await expect
    .poll(async () => (await call<{ open: number }>(request, owner, 'GET', `/api/projects/${projectId}/suggestions`)).open, { timeout: 60_000, intervals: [1000] })
    .toBe(1);

  // 4. Rule suggestions tab: review and accept.
  await page.goto(`/bu/${bu.slug}/projects/${projectId}?tab=suggestions`, { waitUntil: 'networkidle' });
  await expect(page.getByRole('tab', { name: /Rule suggestions/ })).toContainText('1');
  const card = page.getByRole('article').filter({ hasText: CHECK });
  await expect(card.getByText('Structural: missing in target')).toBeVisible();
  await expect(card.getByText(/5 decisions from 3 runs/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('suggestions-tab.png'), fullPage: true });
  await card.getByRole('button', { name: 'Accept…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Accept rule suggestion' });
  await expect(sheet.getByLabel('Position')).toHaveValue('1');
  await page.screenshot({ path: info.outputPath('accept-sheet.png'), fullPage: true });
  await sheet.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.getByText('Rule added to e2e-decisions (v2)')).toBeVisible();
  await expect(page.getByText('Recently accepted')).toBeVisible();

  // 5. The next run classifies those differences as Expected by the new rule.
  const next = (await runAndWait(request, owner, projectId)).id;
  const defects = await missingInTarget(next);
  expect(defects).toHaveLength(3);
  for (const d of defects) {
    expect(d.tier).toBe('EXPECTED');
    expect(d.ruleName).toMatch(/missing in target/);
  }
});
