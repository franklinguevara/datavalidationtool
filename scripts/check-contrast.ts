/**
 * DESIGN_SPEC §3.1 / §8: WCAG 2.2 AA contrast over every token pair DVT uses, in both themes.
 * Reads src/styles/tokens.css (the only source of colour values) and exits 1 on any failure.
 * Run: `npm run check:contrast` (also part of `npm run lint`).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

type Theme = Record<string, string>;

const TEXT = 4.5; // body text
const UI = 3; // large text, icons, component boundaries, focus ring, chart marks

/** [foreground, background, minimum ratio, why] */
const PAIRS: [string, string, number, string][] = [
  // Body text on every surface
  ...['--bg', '--surface', '--surface-raised', '--surface-sunken', '--brand-tint'].flatMap(
    (bg): [string, string, number, string][] => [
      ['--text', bg, TEXT, 'body text'],
      ['--text-muted', bg, TEXT, 'secondary text'],
      ['--text-subtle', bg, TEXT, 'hints'],
      ['--brand-primary', bg, TEXT, 'links'],
      ['--status-fail', bg, TEXT, 'destructive / failed text'],
    ],
  ),
  // Brand
  ['--on-brand-primary', '--brand-primary', TEXT, 'primary button label'],
  ['--on-brand-primary', '--brand-primary-hover', TEXT, 'primary button label (hover)'],
  ['--brand-on-navy', '--brand-navy', TEXT, 'header text'],
  ['--brand-on-navy-muted', '--brand-navy', TEXT, 'header descriptor'],
  ['--brand-primary', '--bg', UI, 'focus ring on page'],
  ['--brand-primary', '--surface', UI, 'focus ring on cards'],
  ['--brand-on-navy', '--brand-navy', UI, 'focus ring in header (white)'],
  // Controls
  ['--border-input', '--surface', UI, 'input boundary'],
  ['--border-input', '--bg', UI, 'input boundary on page'],
  // Status: label text on its tint, on surfaces, and as icons
  ...['pass', 'fail', 'error', 'warning', 'running', 'accepted', 'skipped'].flatMap((s): [string, string, number, string][] => [
    [`--status-${s}`, `--status-${s}-bg`, TEXT, `${s} badge`],
    [`--status-${s}`, '--surface', TEXT, `${s} text on card`],
    [`--status-${s}`, '--bg', TEXT, `${s} text on page`],
  ]),
  // Difference tiers (SPEC_MONITORS_AND_RULES §12.1): label on its tint, on surfaces, and as icons
  ...['expected', 'review'].flatMap((s): [string, string, number, string][] => [
    [`--tier-${s}`, `--tier-${s}-bg`, TEXT, `${s} tier badge`],
    [`--tier-${s}`, '--surface', TEXT, `${s} tier text on card`],
    [`--tier-${s}`, '--surface-raised', TEXT, `${s} tier text on raised card`],
    [`--tier-${s}`, '--bg', TEXT, `${s} tier text on page`],
  ]),
  // Diff highlights keep body text readable
  ['--text', '--diff-source-bg', TEXT, 'diff source highlight'],
  ['--text', '--diff-target-bg', TEXT, 'diff target highlight'],
  // SQL syntax colours on code blocks
  ...['keyword', 'string', 'number', 'identifier', 'comment'].flatMap((c): [string, string, number, string][] => [
    [`--code-${c}`, '--surface-sunken', TEXT, `SQL ${c}`],
    [`--code-${c}`, '--surface', TEXT, `SQL ${c} on card`],
  ]),
  // Chart marks on cards
  ...[1, 2, 3, 4, 5].map((n): [string, string, number, string] => [`--chart-${n}`, '--surface', UI, `chart series ${n}`]),
];

function parse(css: string): { light: Theme; dark: Theme } {
  const block = (selector: string): Theme => {
    const m = css.match(new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([\\s\\S]*?)\\n\\}`));
    if (!m) throw new Error(`No ${selector} block in tokens.css`);
    const out: Theme = {};
    for (const d of m[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[d[1]] = d[2].trim();
    return out;
  };
  const light = block(':root');
  return { light, dark: { ...light, ...block('.dark') } };
}

function resolve(theme: Theme, name: string, seen = new Set<string>()): string {
  if (seen.has(name)) throw new Error(`Circular token ${name}`);
  seen.add(name);
  const v = theme[name];
  if (!v) throw new Error(`Unknown token ${name}`);
  const ref = v.match(/^var\((--[\w-]+)\)$/);
  return ref ? resolve(theme, ref[1], seen) : v;
}

function rgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(h)) throw new Error(`Expected a 6-digit hex colour, got ${hex}`);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function main() {
  const css = readFileSync(path.join(process.cwd(), 'src/styles/tokens.css'), 'utf8');
  const themes = parse(css);
  let failures = 0;
  for (const [name, theme] of Object.entries(themes)) {
    for (const [fg, bg, min, why] of PAIRS) {
      const ratio = contrast(resolve(theme, fg), resolve(theme, bg));
      if (ratio < min) {
        failures++;
        console.error(`✗ ${name}: ${fg} on ${bg} = ${ratio.toFixed(2)}:1, needs ${min}:1 (${why})`);
      }
    }
  }
  const total = PAIRS.length * 2;
  if (failures) {
    console.error(`\n${failures} of ${total} contrast pairs fail WCAG 2.2 AA.`);
    process.exit(1);
  }
  console.log(`✓ ${total} contrast pairs pass WCAG 2.2 AA (light and dark).`);
}

main();
