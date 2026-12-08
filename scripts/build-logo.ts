/**
 * DESIGN_SPEC §4.0: builds the DVT wordmark and app icons with the letters converted to paths,
 * so the logo is identical everywhere and never depends on fonts loading.
 *
 * Inputs:  brand-src/Inter-Bold.woff (TODO(brand): replace with the official Crowley typeface, Bold)
 *          src/styles/tokens.css     (colours: --brand-primary, --brand-navy, --bg)
 * Outputs: public/brand/dvt-logo.svg, dvt-logo-white.svg, dvt-logo-black.svg,
 *          public/brand/icon-192.png, icon-512.png, public/manifest.webmanifest,
 *          src/app/icon.svg, src/app/favicon.ico (16/32/48), src/app/apple-icon.png (180),
 *          src/components/brand/logo-path.ts (path data for the inline <DvtLogo>).
 *
 * Run: `npm run build:logo` after changing the font or brand colours, then commit the outputs.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import opentype from 'opentype.js';
import sharp from 'sharp';

const root = process.cwd();
const FONT = path.join(root, 'brand-src/Inter-Bold.woff');
const TRACKING = -0.02; // em

function token(name: string, theme: 'light' | 'dark' = 'light'): string {
  const css = readFileSync(path.join(root, 'src/styles/tokens.css'), 'utf8');
  const block = theme === 'light' ? css.split('.dark')[0] : css.slice(css.indexOf('.dark'));
  const m = block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`token ${name} not found as hex in ${theme} theme`);
  return m[1].toLowerCase();
}

const buf = readFileSync(FONT);
const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const upm = font.unitsPerEm;
const capHeight: number = font.tables.os2?.sCapHeight ?? Math.round(upm * 0.727);

/** Glyph outlines for "DVT" at font size = unitsPerEm, baseline at capHeight, tracking applied. */
function wordmark(tracking = TRACKING) {
  const glyphs = [...'DVT'].map((c) => font.charToGlyph(c)); // no shaping needed for three capitals
  let x = 0;
  const parts: string[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  glyphs.forEach((g, i) => {
    const p = g.getPath(x, capHeight, upm);
    const bb = p.getBoundingBox();
    minX = Math.min(minX, bb.x1);
    maxX = Math.max(maxX, bb.x2);
    parts.push(p.toPathData(1));
    const kern = i < glyphs.length - 1 ? font.getKerningValue(g, glyphs[i + 1]) : 0;
    x += (g.advanceWidth ?? 0) + kern + tracking * upm;
  });
  // Tight horizontal box around the ink; vertical box = cap height (letters have no descenders).
  const d = parts.join(' ');
  return { d, x: Math.floor(minX), width: Math.ceil(maxX - minX), height: capHeight };
}

const mark = wordmark();
const viewBox = `${mark.x} 0 ${mark.width} ${mark.height}`;

function logoSvg(fill: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-label="DVT – Data Validation Tool"><path fill="${fill}" d="${mark.d}"/></svg>\n`;
}

/**
 * App icon: white letters on a brand-primary square with 20% corner radius.
 * `fill` = share of the width the letters take; `stroke` thickens strokes for tiny sizes (§4.0 16 px legibility).
 */
function iconSvg(opts: { fill: number; stroke: number; tracking: number }) {
  const size = 1000;
  const m = wordmark(opts.tracking);
  const scale = (size * opts.fill) / m.width;
  const w = m.width * scale;
  const h = m.height * scale;
  const tx = (size - w) / 2 - m.x * scale;
  const ty = (size - h) / 2;
  const strokeAttrs = opts.stroke > 0 ? ` stroke="#ffffff" stroke-width="${(opts.stroke / scale).toFixed(1)}" stroke-linejoin="round"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${size * 0.2}" fill="${token('--brand-primary')}"/><path transform="translate(${tx.toFixed(1)} ${ty.toFixed(1)}) scale(${scale.toFixed(5)})" fill="#ffffff"${strokeAttrs} d="${m.d}"/></svg>\n`;
}

const LARGE = iconSvg({ fill: 0.7, stroke: 0, tracking: TRACKING });
// Hand-tuned for 32 px (SMALL) and 16 px (TINY): letters wider, tighter, and slightly heavier so the three letters don't blur.
const SMALL = iconSvg({ fill: 0.86, stroke: 18, tracking: -0.04 });
const TINY = iconSvg({ fill: 0.94, stroke: 44, tracking: -0.07 });

const png = (svg: string, size: number) => sharp(Buffer.from(svg), { density: 300 }).resize(size, size).png().toBuffer();

/** ICO with embedded PNGs (supported by every current browser). */
function ico(images: { size: number; data: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries: Buffer[] = [];
  let offset = 6 + 16 * images.length;
  for (const img of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(img.size >= 256 ? 0 : img.size, 0);
    e.writeUInt8(img.size >= 256 ? 0 : img.size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(img.data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += img.data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

async function main() {
  const brand = path.join(root, 'public/brand');
  mkdirSync(brand, { recursive: true });
  writeFileSync(path.join(brand, 'dvt-logo.svg'), logoSvg(token('--brand-primary')));
  writeFileSync(path.join(brand, 'dvt-logo-white.svg'), logoSvg('#ffffff'));
  writeFileSync(path.join(brand, 'dvt-logo-black.svg'), logoSvg('#000000'));
  writeFileSync(path.join(root, 'src/app/icon.svg'), LARGE);
  writeFileSync(path.join(root, 'src/app/apple-icon.png'), await png(LARGE, 180));
  writeFileSync(path.join(brand, 'icon-192.png'), await png(LARGE, 192));
  writeFileSync(path.join(brand, 'icon-512.png'), await png(LARGE, 512));
  writeFileSync(path.join(brand, 'icon-16.png'), await png(TINY, 16)); // for the legibility check in docs/design
  writeFileSync(path.join(brand, 'icon-32.png'), await png(SMALL, 32));
  writeFileSync(
    path.join(root, 'src/app/favicon.ico'),
    ico([
      { size: 16, data: await png(TINY, 16) },
      { size: 32, data: await png(SMALL, 32) },
      { size: 48, data: await png(LARGE, 48) },
    ]),
  );
  writeFileSync(
    path.join(root, 'public/manifest.webmanifest'),
    JSON.stringify(
      {
        name: 'DVT – Data Validation Tool',
        short_name: 'DVT',
        start_url: '/',
        display: 'standalone',
        theme_color: token('--brand-navy'),
        background_color: token('--bg'),
        icons: [
          { src: '/brand/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      null,
      2,
    ) + '\n',
  );
  writeFileSync(
    path.join(root, 'src/components/brand/logo-path.ts'),
    `// Generated by scripts/build-logo.ts — do not edit. "DVT" in ${path.basename(FONT)}, letters as paths (DESIGN_SPEC §4.0).\n` +
      `export const DVT_LOGO_VIEWBOX = '${viewBox}';\nexport const DVT_LOGO_ASPECT = ${(mark.width / mark.height).toFixed(4)};\nexport const DVT_LOGO_PATH =\n  '${mark.d}';\n`,
  );
  console.log(`✓ DVT wordmark and icons written (viewBox ${viewBox}).`);
}

void main();
