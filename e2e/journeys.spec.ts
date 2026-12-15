import { expect, test } from '@playwright/test';
import { actAs, call, createProject, PEOPLE, runAndWait, systemAdmin, userIdByOid, waitForRun } from './support';

/**
 * P2 §12 end-to-end journeys. One business unit is shared by the journeys, which run in order
 * (members added in the first are used by the next ones).
 */
test.describe.configure({ mode: 'serial' });

let sys = '';
let owner = '';
let bu = { id: '', slug: '' };
let ledger = '';
let payroll = '';

test.beforeAll(async ({ request }) => {
  sys = await systemAdmin();
  bu = await call(request, sys, 'POST', '/api/bus', { name: `E2E Finance ${Date.now()}`, owner: { entraOid: PEOPLE.owner.oid } });
  owner = await userIdByOid(PEOPLE.owner.oid);
  ledger = await createProject(request, owner, bu.id, 'Ledger');
  payroll = await createProject(request, owner, bu.id, 'Payroll', ['customers_row_count']);
  expect((await runAndWait(request, owner, ledger)).status).toBe('NEEDS_REVIEW');
});

test('Owner adds a Maintainer and a Reader; the Reader sees only their project, can comment and export, cannot accept or run', async ({ browser, request }) => {
  const asOwner = await actAs(browser, owner);
  const page = await asOwner.newPage();
  await page.goto(`/bu/${bu.slug}/members`);

  await page.getByRole('button', { name: 'Add people' }).click();
  await page.getByPlaceholder('Name or email').fill('Mara');
  await page.getByRole('listbox', { name: 'Directory results' }).getByRole('button', { name: /Mara Maintainer/ }).click();
  await page.getByLabel('Role').selectOption('MAINTAINER');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('row').filter({ has: page.getByText('mara.maintainer@e2e.test') })).toContainText('Project Maintainer');

  await page.getByRole('button', { name: 'Add people' }).click();
  await page.getByPlaceholder('Name or email').fill('Rafa');
  await page.getByRole('listbox', { name: 'Directory results' }).getByRole('button', { name: /Rafa Reader/ }).click();
  await page.getByLabel('Role').selectOption('READER');
  await page.getByRole('checkbox', { name: 'Ledger' }).check();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('row').filter({ has: page.getByText('rafa.reader@e2e.test') })).toContainText('Report Reader');
  await asOwner.close();

  const reader = await userIdByOid(PEOPLE.reader.oid);
  const asReader = await actAs(browser, reader);
  const rp = await asReader.newPage();
  await rp.goto(`/bu/${bu.slug}/projects`);
  await expect(rp.getByRole('link', { name: 'Ledger' })).toBeVisible();
  await expect(rp.getByRole('link', { name: 'Payroll' })).toHaveCount(0);
  expect((await rp.goto(`/bu/${bu.slug}/projects/${payroll}`))?.status()).toBe(404);

  await rp.goto(`/bu/${bu.slug}/projects/${ledger}`);
  await expect(rp.getByRole('button', { name: 'Run now' })).toHaveCount(0);
  await rp.getByRole('tab', { name: /^Runs/ }).click();
  await rp.getByRole('link', { name: /^View report from/ }).first().click();
  // No rule set: every difference is Review, so the classified verdict asks for review.
  await expect(rp.getByRole('heading', { level: 1, name: /differences? needs? review/ })).toBeVisible();
  await expect(rp.getByRole('checkbox', { name: 'Select all shown defects' })).toHaveCount(0);
  await expect(rp.getByRole('button', { name: /Sign off/ })).toHaveCount(0);

  const comment = `Reader note ${Date.now()}`;
  await rp.getByPlaceholder('Add a comment').last().fill(comment);
  await rp.getByRole('button', { name: 'Comment', exact: true }).last().click();
  await expect(rp.getByText(comment)).toBeVisible();

  const download = rp.waitForEvent('download');
  await rp.getByRole('button', { name: 'Export' }).click();
  await rp.getByRole('menuitem', { name: 'Download CSV (all defects)' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);

  // The API agrees with the UI.
  const runs = await call<{ runs: { id: string }[] }>(request, reader, 'GET', `/api/projects/${ledger}/runs`);
  const accept = await request.post(`/api/runs/${runs.runs[0].id}/defects/accept`, {
    headers: { 'x-dvt-test-user': reader },
    data: { defectIds: [], reason: 'readers cannot do this' },
  });
  expect(accept.status()).toBe(403);
  expect((await request.post(`/api/projects/${ledger}/runs`, { headers: { 'x-dvt-test-user': reader } })).status()).toBe(403);
  await asReader.close();
});

test('Maintainer accepts all defects with a rule: the run passes with exceptions, and the next run auto-accepts', async ({ browser, request }) => {
  const maintainer = await userIdByOid(PEOPLE.maintainer.oid);
  const revenue = await createProject(request, maintainer, bu.id, 'Revenue', ['revenue_total']);
  const first = await runAndWait(request, maintainer, revenue);
  expect(first.status).toBe('NEEDS_REVIEW');

  const ctx = await actAs(browser, maintainer);
  const page = await ctx.newPage();
  await page.goto(`/bu/${bu.slug}/projects/${revenue}/runs/${first.id}`);
  await page.getByRole('checkbox', { name: 'Select all shown defects' }).check();
  await page.getByRole('button', { name: /^Accept \d+ defects?$/ }).click();
  await page.getByLabel('Reason (at least 10 characters)').fill('Rounding difference agreed with Finance');
  await page.getByRole('checkbox', { name: 'Also accept in future runs' }).check();
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.getByText('Passed with exceptions').first()).toBeVisible();
  // The rules alone (no rule set) made every difference Review; the acceptance made them Expected.
  await expect(page.getByText('Originally: needs review').first()).toBeVisible();

  expect((await call<{ rules: unknown[] }>(request, maintainer, 'GET', `/api/projects/${revenue}/acceptance-rules`)).rules.length).toBe(1);
  // Run now from the monitors board (MR §12.2): the project's Default monitor.
  await page.goto(`/bu/${bu.slug}/projects/${revenue}`);
  await page.getByRole('button', { name: 'Run now: Default' }).click();
  await expect.poll(async () => (await call<{ runs: { id: string }[] }>(request, maintainer, 'GET', `/api/projects/${revenue}/runs`)).runs.length).toBe(2);
  const second = await waitForRun(request, maintainer, revenue);
  expect(second.id).not.toBe(first.id);
  expect(second.status).toBe('PASSED_WITH_EXCEPTIONS');
  await page.goto(`/bu/${bu.slug}/projects/${revenue}/runs/${second.id}`);
  await expect(page.getByText('Passed with exceptions').first()).toBeVisible();
  await ctx.close();
});

test('A BU Admin cannot edit the Owner; the System Admin transfers ownership', async ({ browser, request }) => {
  await call(request, owner, 'POST', `/api/bus/${bu.id}/members`, { entraOid: PEOPLE.admin.oid, role: 'ADMIN' });
  const admin = await userIdByOid(PEOPLE.admin.oid);

  const asAdmin = await actAs(browser, admin);
  const page = await asAdmin.newPage();
  await page.goto(`/bu/${bu.slug}/members`);
  const memberRow = (p: typeof page, email: string) => p.getByRole('row').filter({ has: p.getByText(email) });
  const ownerRow = memberRow(page, 'olivia.owner@e2e.test');
  await expect(ownerRow.getByRole('img', { name: /only a System Admin can change the Owner/ })).toBeVisible();
  await expect(ownerRow.getByRole('button')).toHaveCount(0);
  const { members } = await call<{ members: { id: string; role: string }[] }>(request, admin, 'GET', `/api/bus/${bu.id}/members`);
  const ownerMember = members.find((m) => m.role === 'OWNER')!;
  const patch = await request.patch(`/api/bus/${bu.id}/members/${ownerMember.id}`, { headers: { 'x-dvt-test-user': admin }, data: { role: 'READER', projectIds: [ledger] } });
  expect(patch.status()).toBe(403);
  await asAdmin.close();

  const asSys = await actAs(browser, sys);
  const sp = await asSys.newPage();
  await sp.goto('/admin/bus');
  await sp.getByRole('row', { name: /E2E Finance/ }).getByRole('button', { name: 'Transfer owner' }).click();
  await sp.getByPlaceholder('Name or email').fill('Nora');
  await sp.getByRole('listbox', { name: 'Directory results' }).getByRole('button', { name: /Nora Newowner/ }).click();
  await sp.getByRole('button', { name: 'Confirm' }).click();
  await expect(sp.getByText('Owner changed')).toBeVisible();
  await sp.goto(`/bu/${bu.slug}/members`);
  await expect(memberRow(sp, 'nora.newowner@e2e.test')).toContainText('BU Owner');
  await expect(memberRow(sp, 'olivia.owner@e2e.test')).toContainText('BU Admin');
  await asSys.close();
});

test('Deleting a report removes it from lists; the System Admin restores it', async ({ browser, request }) => {
  const maintainer = await userIdByOid(PEOPLE.maintainer.oid);
  const run = await runAndWait(request, maintainer, payroll);
  const count = async () => (await call<{ runs: { id: string }[] }>(request, maintainer, 'GET', `/api/projects/${payroll}/runs`)).runs.filter((r) => r.id === run.id).length;

  const ctx = await actAs(browser, maintainer);
  const page = await ctx.newPage();
  await page.goto(`/bu/${bu.slug}/projects/${payroll}/runs/${run.id}`);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete report' }).click();
  await page.getByLabel('Type delete to confirm').fill('delete');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete report' }).click();
  await expect(page).toHaveURL(new RegExp(`/bu/${bu.slug}/projects/${payroll}$`));
  expect(await count()).toBe(0);
  expect((await page.goto(`/bu/${bu.slug}/projects/${payroll}/runs/${run.id}`))?.status()).toBe(404);
  await ctx.close();

  const asSys = await actAs(browser, sys);
  const sp = await asSys.newPage();
  await sp.goto('/admin/deleted-reports');
  await sp.getByRole('row', { name: /Payroll/ }).getByRole('button', { name: 'Restore' }).click();
  await expect(sp.getByText('No deleted reports.')).toBeVisible();
  await asSys.close();
  expect(await count()).toBe(1);
});
