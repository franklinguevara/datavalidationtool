import { mkdirSync } from 'node:fs';
import { test, type Browser, type Page } from '@playwright/test';
import { actAs } from '../support';
import { seedDemo, type Demo } from './seed';

/**
 * DESIGN_SPEC §9.1/§9.5 screenshots of every page and key state.
 * SHOTS=before|after (folder under docs/design/), THEME=light|dark, WIDTH=1440|1024|390.
 */
const shots = process.env.SHOTS ?? 'before';
const theme = (process.env.THEME ?? 'light') as 'light' | 'dark';
const width = Number(process.env.WIDTH ?? 1440);
const suffix = `${theme === 'dark' ? '-dark' : ''}${width !== 1440 ? `-${width}` : ''}`;
const dir = `docs/design/${shots}`;
mkdirSync(dir, { recursive: true });

let d: Demo;

async function page(browser: Browser, userId: string | null): Promise<Page> {
  const ctx = userId ? await actAs(browser, userId) : await browser.newContext();
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {
      /* ignore */
    }
  }, theme);
  const p = await ctx.newPage();
  await p.setViewportSize({ width, height: 900 });
  await p.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  return p;
}

async function shot(p: Page, name: string, url?: string) {
  if (url) await p.goto(url, { waitUntil: 'networkidle' });
  await p.waitForTimeout(300);
  await p.screenshot({ path: `${dir}/${name}${suffix}.png`, fullPage: true });
}

test('capture', async ({ browser, request }) => {
  d = await seedDemo(request);
  const bu = `/bu/${d.bu.slug}`;
  const proj = (id: string) => `${bu}/projects/${id}`;

  const anon = await page(browser, null);
  await shot(anon, '01-sign-in', '/login');
  await shot(anon, '02-sign-in-emergency', '/login/admin');

  const m = await page(browser, d.maintainer);
  await shot(m, '03-start-bu-picker', '/');
  await shot(m, '10-projects-home', `${bu}/projects`);
  await shot(m, '20-project-overview-failed', proj(d.failing));
  await shot(m, '21-project-overview-running', proj(d.running));
  await shot(m, '22-project-overview-passed', proj(d.passing));
  await shot(m, '30-run-report-failed', `${proj(d.failing)}/runs/${d.failingRun}`);
  const capped = m.getByRole('link', { name: 'customers_full_compare' });
  if (await capped.count()) {
    await capped.first().click();
    await m.waitForLoadState('networkidle');
    await shot(m, '31-run-report-capped-defects');
  }
  await shot(m, '32-run-report-passed', `${proj(d.passing)}/runs/${d.passingRun}`);
  await shot(m, '33-run-report-couldnt-run', `${proj(d.broken)}/runs/${d.brokenRun}`);
  await shot(m, '34-run-report-print', `${proj(d.failing)}/runs/${d.failingRun}?print=1`);
  await m.goto(`${proj(d.failing)}/runs/${d.failingRun}`, { waitUntil: 'networkidle' });
  const selectAll = m.getByRole('checkbox', { name: 'Select all shown defects' });
  if (await selectAll.count()) {
    await selectAll.check();
    await shot(m, '36-run-report-bulk-bar');
    await m.getByRole('button', { name: /^Accept \d+ defects?$/ }).click();
    await shot(m, '35-run-report-accept-dialog');
    await m.keyboard.press('Escape');
    await selectAll.uncheck();
  }
  const details = m.getByRole('button', { name: 'Open defect details' });
  if (await details.count()) {
    await details.first().click();
    await m.waitForTimeout(400);
    await shot(m, '37-run-report-defect-panel');
    await m.keyboard.press('Escape');
  }
  await shot(m, '38-run-report-running', `${proj(d.running)}/runs/${d.runningRun}`);
  await shot(m, '40-new-project', `${bu}/projects/new`);
  if (shots !== 'before') {
    await m.getByRole('button', { name: 'Continue' }).click();
    await shot(m, '41-new-project-validation');
    await m.getByLabel('Project name').fill('Fleet maintenance');
    await m.getByRole('button', { name: 'Continue' }).click();
    await m.getByRole('textbox', { name: /^Label/ }).fill('Legacy fleet');
    await m.getByRole('textbox', { name: /^Host/ }).fill('localhost');
    await m.getByRole('textbox', { name: /^Port/ }).fill('5434');
    await m.getByRole('textbox', { name: /^Database/ }).fill('dvt_source');
    await m.getByRole('textbox', { name: /^Username/ }).fill('dvt_reader');
    await m.getByLabel(/^Password/).fill('wrong-password');
    await m.getByLabel(/^SSL mode/).selectOption('DISABLE');
    await m.locator('input[type=file][accept=".sql"]').setInputFiles('fixtures/checks/source_checks.sql');
    await m.getByText(/checks? found/).first().waitFor();
    await m.getByRole('button', { name: 'Test connection' }).click();
    await m.getByText(/Connected|couldn't connect/).first().waitFor();
    await shot(m, '42-new-project-source');
    await m.getByRole('button', { name: /^Continue/ }).click();
    await m.getByRole('textbox', { name: /^Label/ }).fill('New fleet');
    await m.getByRole('textbox', { name: /^Host/ }).fill('localhost');
    await m.getByRole('textbox', { name: /^Port/ }).fill('5435');
    await m.getByRole('textbox', { name: /^Database/ }).fill('dvt_target');
    await m.getByRole('textbox', { name: /^Username/ }).fill('dvt_reader');
    await m.getByLabel(/^Password/).fill('not-tested');
    await m.getByText('Use the same checks file as the source').click();
    await m.getByText(/checks matched|same SQL runs/).first().waitFor();
    await shot(m, '43-new-project-target');
    await m.getByRole('button', { name: /^Continue/ }).click();
    await m.getByText('Daily', { exact: true }).click();
    await m.getByText('Next 5 runs').waitFor();
    await shot(m, '44-new-project-review');
    await m.goto(proj(d.failing));
    await m.getByRole('button', { name: /^Edit source database/ }).click();
    await m.getByRole('dialog').waitFor();
    await shot(m, '45-database-sheet');
  }
  await shot(m, '50-saved-views', `${bu}/views`);
  await shot(m, '51-saved-view', `${bu}/views/${d.view}`);
  await shot(m, '90-not-found', `${bu}/projects/does-not-exist`);

  const o = await page(browser, d.owner);
  await shot(o, '11-projects-home-empty', `/bu/${d.emptyBu.slug}/projects`);
  await shot(o, '60-members', `${bu}/members`);
  await o.getByRole('button', { name: 'Add people' }).click();
  await shot(o, '61-members-add-dialog');
  await o.keyboard.press('Escape');
  await shot(o, '70-audit-bu', `${bu}/audit`);

  const r = await page(browser, d.reader);
  await shot(r, '12-projects-home-reader', `${bu}/projects`);
  await shot(r, '23-project-overview-reader', proj(d.failing));
  await shot(r, '91-forbidden-or-404-reader', proj(d.passing));

  const s = await page(browser, d.sys);
  await shot(s, '80-admin-status', '/admin');
  await shot(s, '81-admin-business-units', '/admin/bus');
  await shot(s, '82-admin-users', '/admin/users');
  await shot(s, '83-admin-system-admins', '/admin/system-admins');
  await shot(s, '84-admin-deleted-reports', '/admin/deleted-reports');
  await shot(s, '85-admin-audit', '/admin/audit');
});
