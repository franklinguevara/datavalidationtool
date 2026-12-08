/**
 * DESIGN_SPEC §3 / §10.1: colours come from tokens only. Fails on raw colour values in src/
 * outside src/styles/tokens.css:
 *  - hex colours (#abc, #aabbcc, #aabbccdd), rgb()/hsl()/oklch() literals
 *  - Tailwind palette classes (bg-red-50, text-slate-600, border-white, …)
 * The ESLint rule in eslint.config.mjs catches hex strings in TS/TSX as you type; this script
 * also covers CSS files and class names. A line ending in `// raw-color-ok: <reason>` is allowed
 * (only for values a browser API needs as literals, e.g. the manifest theme colour).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.join(process.cwd(), 'src');
const ALLOW_FILES = new Set([path.join('src', 'styles', 'tokens.css')]);
const PALETTE = 'red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone';
const RULES = [
  { name: 'hex colour', re: /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b(?![\w-])/gi },
  { name: 'colour function', re: /\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(\s*[\d.]/g },
  { name: 'Tailwind palette class', re: new RegExp(`(?<![\\w-])(?:[a-z-]+:)*(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|decoration|accent|caret|shadow|placeholder)-(?:${PALETTE})-\\d{2,3}(?:/\\d+)?\\b`, 'g') },
  { name: 'Tailwind black/white class', re: /(?<![\w-])(?:[a-z-]+:)*(?:bg|text|border|ring|fill|stroke|divide|outline)-(?:black|white)(?:\/\d+)?\b/g },
];

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) {
      if (entry === 'generated' || entry === 'fonts') continue;
      yield* walk(p);
    } else if (/\.(tsx?|css|mjs)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) yield p;
  }
}

let failures = 0;
for (const file of walk(ROOT)) {
  const rel = path.relative(process.cwd(), file);
  if (ALLOW_FILES.has(rel)) continue;
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      if (line.includes('raw-color-ok:')) return;
      for (const { name, re } of RULES) {
        for (const m of line.matchAll(re)) {
          failures++;
          console.error(`${rel}:${i + 1}: ${name} "${m[0]}" — use a token from src/styles/tokens.css`);
        }
      }
    });
}
if (failures) {
  console.error(`\n${failures} raw colour value(s) outside src/styles/tokens.css.`);
  process.exit(1);
}
console.log('✓ No raw colour values outside src/styles/tokens.css.');
