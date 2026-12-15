import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { actAs, sql } from '../support';
import { seedDemo, type Demo } from './seed';

/**
 * DESIGN_SPEC §8, §9.5, §10: axe on every main page (light and dark, zero serious/critical),
 * keyboard-only walkthrough of the main flow, reduced motion, and 10,000 defects in the explorer.
 * Run: `npx playwright test -c playwright.design.config.ts verify`.
 */

test.use({ actionTimeout: 15_000, navigationTimeout: 30_000 });

let d: Demo;
const BU = () => `/bu/${d.bu.slug}`;
const proj = (id: string) => `${BU()}/projects/${id}`;

async function open(browser: Browser, userId: string | null, theme: 'light' | 'dark' = 'light', reducedMotion: 'reduce' | 'no-preference' = 'no-preference'): Promise<Page> {
  const ctx = userId ? await actAs(browser, userId) : await browser.newContext();
  await ctx.addInitScript((th) => localStorage.setItem('theme', th), theme);
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.emulateMedia({ colorScheme: theme, reducedMotion });
  return p;
}

const CACHE = 'test-results/verify-demo.json';

/** Seed once per run; a worker restarted after a failure reuses the seed while it still exists. */
test.beforeAll(async ({ request }) => {
  if (existsSync(CACHE)) {
    const cached = JSON.parse(readFileSync(CACHE, 'utf8')) as Demo;
    const [row] = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM "BusinessUnit" WHERE id = $1`, [cached.bu.id]);
    if (row?.n) {
      d = cached;
      return;
    }
  }
  d = await seedDemo(request);
  mkdirSync('test-results', { recursive: true });
  writeFileSync(CACHE, JSON.stringify(d));
});

// Runs first: frame timing is a measurement, so it should not share the CPU with leftovers of the axe runs.
test('the defect explorer handles 10,000 defects smoothly', async ({ browser }) => {
  test.setTimeout(180_000);
  const [cr] = await sql<{ id: string }>(`SELECT id FROM "CheckResult" WHERE "runId" = $1 AND "checkName" = 'customers_full_compare'`, [d.failingRun]);
  await sql(`DELETE FROM "Defect" WHERE "checkResultId" = $1`, [cr.id]);
  await sql(
    `INSERT INTO "Defect" (id, "checkResultId", type, key, "column", "sourceValue", "targetValue", count, status)
     SELECT 'perf' || g, $1, 'VALUE_MISMATCH', jsonb_build_object('customer_id', g), 'balance', (g * 1.25)::text, (g * 1.25 + 0.5)::text, 1, 'OPEN'
     FROM generate_series(1, 10000) g`,
    [cr.id],
  );
  await sql(`UPDATE "CheckResult" SET "defectCount" = 123456, "defectsStored" = 10000 WHERE id = $1`, [cr.id]);

  const p = await open(browser, d.maintainer);
  const t0 = Date.now();
  await p.goto(`${proj(d.failing)}/runs/${d.failingRun}?check=${cr.id}`, { waitUntil: 'load' });
  await expect(p.getByText('10,000 defects', { exact: false }).first()).toBeVisible();
  const loadMs = Date.now() - t0;

  // Virtualised: only a window of rows is in the DOM.
  const rendered = await p.locator('tbody tr[aria-rowindex]').count();
  expect(rendered).toBeLessThan(150);

  // Scroll from top to bottom and count frames: smooth = no long stalls.
  const stats = await p.evaluate(async () => {
    const box = document.querySelector('[aria-label^="Defects found by"]') as HTMLElement;
    const frames: number[] = [];
    let last = performance.now();
    // A fast fling: 600 px per frame through the first 120 frames (about 1,000 rows), then a jump to the end.
    const steps = 120;
    for (let i = 1; i <= steps; i++) {
      box.scrollTop = i === steps ? box.scrollHeight : i * 600;
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const now = performance.now();
      frames.push(now - last);
      last = now;
    }
    frames.sort((a, b) => a - b);
    return { p95: frames[Math.floor(frames.length * 0.95)], max: frames[frames.length - 1] };
  });
  // After the last scroll, the window ends at the final row (row indexes are 1-based plus the header row).
  await expect
    .poll(async () => {
      // Rows measured while scrolling make the list taller, so scroll to the end again each time.
      await p.locator('[aria-label^="Defects found by"]').evaluate((el) => (el.scrollTop = el.scrollHeight));
      return Number(await p.locator('[aria-label^="Defects found by"] tbody tr[aria-rowindex]').last().getAttribute('aria-rowindex'));
    })
    .toBeGreaterThan(9990);

  // Filtering 10,000 rows by key stays responsive.
  const t1 = Date.now();
  await p.getByRole('textbox', { name: 'Search by key' }).fill('9999');
  await expect(p.getByText('1 of 10,000 defects')).toBeVisible();
  const filterMs = Date.now() - t1;

  console.log(`10k defects: load ${loadMs} ms, scroll frame p95 ${stats.p95.toFixed(1)} ms, max ${stats.max.toFixed(1)} ms, filter ${filterMs} ms, rows in DOM ${rendered}`);
  expect(stats.p95).toBeLessThan(50);
  expect(filterMs).toBeLessThan(2000);

  // Printing this page can't show 10,000 virtualised rows: it says where to print from instead
  // of printing a partial list (test report 1650, F7).
  await p.getByRole('textbox', { name: 'Search by key' }).fill('');
  await p.emulateMedia({ media: 'print' });
  await expect(p.getByText(/too long to print from this page/)).toBeVisible();
  await expect(p.getByRole('table', { name: /^Defects found by/ })).toBeHidden();
});

const AXE_PAGES: [keyof Demo | null, (x: Demo) => string][] = [
  [null, () => '/login'],
  [null, () => '/login/admin'],
  ['maintainer', (x) => `/bu/${x.bu.slug}/projects`],
  ['maintainer', (x) => `/bu/${x.bu.slug}/projects/${x.failing}`],
  ['maintainer', (x) => `/bu/${x.bu.slug}/projects/${x.failing}?tab=query-sets`],
  ['maintainer', (x) => `/bu/${x.bu.slug}/projects/${x.running}`],
  ['maintainer', (x) => `/bu/${x.bu.slug}/projects/${x.failing}/runs/${x.failingRun}`],
  ['maintainer', (x) => `/bu/${x.bu.slug}/projects/${x.passing}/runs/${x.passingRun}`],
  ['maintainer', (x) => `/bu/${x.bu.slug}/projects/${x.broken}/runs/${x.brokenRun}`],
  ['maintainer', (x) => `/bu/${x.bu.slug}/projects/${x.running}/runs/${x.runningRun}`],
  ['maintainer', (x) => `/bu/${x.bu.slug}/projects/new`],
  ['maintainer', (x) => `/bu/${x.bu.slug}/views`],
  ['maintainer', (x) => `/bu/${x.bu.slug}/views/${x.view}`],
  ['owner', (x) => `/bu/${x.emptyBu.slug}/projects`],
  ['owner', (x) => `/bu/${x.bu.slug}/members`],
  ['owner', (x) => `/bu/${x.bu.slug}/audit`],
  ['reader', (x) => `/bu/${x.bu.slug}/projects`],
  ['reader', (x) => `/bu/${x.bu.slug}/projects/${x.failing}`],
  ['sys', () => '/admin'],
  ['sys', () => '/admin/bus'],
  ['sys', () => '/admin/users'],
  ['sys', () => '/admin/system-admins'],
  ['sys', () => '/admin/deleted-reports'],
  ['sys', () => '/admin/audit'],
  ['maintainer', (x) => `/bu/${x.bu.slug}/projects/does-not-exist`],
];

for (const theme of ['light', 'dark'] as const) {
  test(`axe pages (${theme})`, async ({ browser }) => {
    test.setTimeout(300_000);
    const problems: string[] = [];
    const byUser = new Map<string, Page>();
    for (const [who, urlOf] of AXE_PAGES) {
      const user = who ? (d[who] as string) : null;
      const k = who ?? 'anon';
      if (!byUser.has(k)) byUser.set(k, await open(browser, user, theme));
      const p = byUser.get(k)!;
      const url = urlOf(d);
      await p.goto(url, { waitUntil: 'load' });
      await p.waitForTimeout(400);
      problems.push(...(await axeIssues(p, url)));
    }
    for (const p of byUser.values()) await p.context().close();
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test(`axe overlays (${theme})`, async ({ browser }) => {
    test.setTimeout(120_000);
    const m = await open(browser, d.maintainer, theme);
    const problems: string[] = [];
    await m.goto(`${proj(d.failing)}/runs/${d.failingRun}`, { waitUntil: 'networkidle' });
    await m.getByRole('button', { name: /Search or jump to/ }).click();
    await m.getByRole('dialog').waitFor({ timeout: 10_000 });
    await m.getByRole('option').first().waitFor({ timeout: 10_000 });
    problems.push(...(await axeIssues(m, 'command menu')));
    await m.keyboard.press('Escape');
    await m.getByRole('button', { name: 'Open defect details' }).first().click();
    await m.getByRole('dialog').waitFor({ timeout: 10_000 });
    await m.waitForTimeout(600); // let the slide-in finish so axe sees final colours
    problems.push(...(await axeIssues(m, 'defect panel')));
    await m.keyboard.press('Escape');
    await m.goto(`${proj(d.failing)}?tab=connections`, { waitUntil: 'networkidle' });
    await m.getByRole('button', { name: /^Edit Source/ }).click();
    await m.getByRole('dialog').waitFor({ timeout: 10_000 });
    await m.waitForTimeout(600);
    problems.push(...(await axeIssues(m, 'database sheet')));
    await m.context().close();
    expect(problems, problems.join('\n')).toEqual([]);
  });
}

async function axeIssues(p: Page, label: string): Promise<string[]> {
  const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations
    .filter((x) => x.impact === 'serious' || x.impact === 'critical')
    .map((v) => `${label} [${v.impact}] ${v.id}: ${v.help} — ${v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)}`).join(' | ')}`);
}

/** The focused element shows a visible focus indicator (outline or ring). */
async function focusVisible(p: Page): Promise<boolean> {
  return p.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return false;
    const s = getComputedStyle(el);
    return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || s.boxShadow !== 'none';
  });
}

test('keyboard-only walkthrough of the main flow', async ({ browser }) => {
  const p = await open(browser, d.maintainer);
  await p.goto(`${BU()}/projects`, { waitUntil: 'networkidle' });

  // Skip link first, then "/" focuses the page search.
  await p.keyboard.press('Tab');
  await expect(p.getByRole('link', { name: /skip to main content/i })).toBeFocused();
  await p.keyboard.press('Escape');
  await p.locator('body').click({ position: { x: 1, y: 1 } });
  await p.keyboard.press('/');
  await expect(p.getByRole('textbox', { name: 'Search projects' })).toBeFocused();
  await p.keyboard.type('Finance');
  await expect(p.getByText('1 of 4 projects')).toBeVisible();

  // Tab to the project link and open it with Enter.
  for (let i = 0; i < 12; i++) {
    await p.keyboard.press('Tab');
    if (await p.getByRole('link', { name: 'Finance GL migration' }).evaluate((el) => el === document.activeElement)) break;
  }
  await expect(p.getByRole('link', { name: 'Finance GL migration' })).toBeFocused();
  expect(await focusVisible(p)).toBe(true);
  await p.keyboard.press('Enter');
  await p.waitForURL(new RegExp(`${proj(d.failing)}$`));

  // Tabs are operable with arrow keys.
  const runsTab = p.getByRole('tab', { name: /^Runs/ });
  await runsTab.focus();
  await p.keyboard.press('ArrowRight');
  await expect(p.getByRole('tab', { name: /^Checks/ })).toBeFocused();
  await p.keyboard.press('Enter');
  await expect(p.getByRole('tab', { name: /^Checks/ })).toHaveAttribute('aria-selected', 'true');
  await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('Enter');

  // Open the latest report from the runs table.
  const view = p.getByRole('link', { name: /^View report from/ }).first();
  await view.focus();
  expect(await focusVisible(p)).toBe(true);
  await p.keyboard.press('Enter');
  await expect(p.getByRole('heading', { level: 1, name: /differences? needs? review/ })).toBeVisible();

  // Select a defect with Space, then reach the bulk action with Tab.
  const first = p.getByRole('checkbox', { name: /^Select defect/ }).first();
  await first.focus();
  await p.keyboard.press('Space');
  await expect(p.getByText(/^1 defect selected$/)).toBeVisible();
  await p.getByRole('button', { name: /^Accept 1 defect$/ }).focus();
  expect(await focusVisible(p)).toBe(true);
  await p.keyboard.press('Enter');
  await expect(p.getByRole('dialog')).toBeVisible();
  await p.keyboard.press('Escape');
  await expect(p.getByRole('dialog')).toHaveCount(0);

  // Command menu: Ctrl+K, type, Enter navigates.
  await p.keyboard.press('Control+k');
  await expect(p.getByRole('dialog')).toBeVisible();
  await expect(p.getByRole('combobox')).toBeFocused();
  await p.keyboard.type('Customer master');
  await expect(p.getByRole('option', { name: /Customer master/ }).first()).toBeVisible({ timeout: 15_000 });
  await p.keyboard.press('Enter');
  await p.waitForURL(new RegExp(`${proj(d.passing)}$`));
  await p.context().close();
});

test('reduced motion stops decorative animation', async ({ browser }) => {
  const still = await open(browser, null, 'light', 'reduce');
  await still.goto('/login');
  expect(await still.locator('.motion-drift').evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
  const moving = await open(browser, null, 'light', 'no-preference');
  await moving.goto('/login');
  expect(await moving.locator('.motion-drift').evaluate((el) => getComputedStyle(el).animationName)).toBe('motion-drift');
});

test('no page-level horizontal scroll at 390 px', async ({ browser }) => {
  test.setTimeout(180_000);
  const urls: [string, string][] = [
    [d.maintainer, `${BU()}/projects`],
    [d.maintainer, proj(d.failing)],
    [d.maintainer, `${proj(d.failing)}/runs/${d.failingRun}`],
    [d.maintainer, `${proj(d.broken)}/runs/${d.brokenRun}`],
    [d.maintainer, `${BU()}/projects/new`],
    [d.maintainer, `${BU()}/views/${d.view}`],
    [d.owner, `${BU()}/members`],
    [d.owner, `${BU()}/audit`],
    [d.sys, '/admin'],
    [d.sys, '/admin/bus'],
  ];
  const problems: string[] = [];
  const pages = new Map<string, Page>();
  for (const [user, url] of urls) {
    if (!pages.has(user)) {
      const p = await open(browser, user);
      await p.setViewportSize({ width: 390, height: 844 });
      pages.set(user, p);
    }
    const p = pages.get(user)!;
    await p.goto(url, { waitUntil: 'load' });
    const wide = await p.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      if (document.documentElement.scrollWidth <= vw) return null;
      // Deepest elements whose right edge passes the viewport and whose ancestors do not clip.
      const out: string[] = [];
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
        const r = el.getBoundingClientRect();
        if (r.right <= vw + 1 || r.width === 0) continue;
        let clipped = false;
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const o = getComputedStyle(a).overflowX;
          if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') {
            clipped = true;
            break;
          }
        }
        if (!clipped && !Array.from(el.children).some((c) => c.getBoundingClientRect().right > vw + 1)) {
          out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)} (right ${Math.round(r.right)})`);
        }
      }
      return `${document.documentElement.scrollWidth}px: ${out.slice(0, 4).join(' | ')}`;
    });
    if (wide) problems.push(`${url} ${wide}`);
  }
  expect(problems, problems.join('\n')).toEqual([]);
});
