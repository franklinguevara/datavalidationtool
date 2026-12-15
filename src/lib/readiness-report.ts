/**
 * Readiness report exports (SPEC_FLOW_HEALTH §6.2): CSV and PDF evidence for a go/no-go meeting, rendered from the
 * same evaluation the panel shows. No I/O. Neither carries SQL, connection details or data values: criteria,
 * counts, pass/fail and the flow keys of the orders that block.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { t } from '@/i18n/en';
import type { CriterionResult, ReadinessResult } from '@/lib/flows/readiness';
import { csvField } from '@/lib/runs/csv';

const R = t.flows.readiness;

export interface ReportMeta {
  project: string;
  bu: string;
  flow: string;
  windowDays: number;
  generatedAt: string; // formatted in the project zone
  generatedBy: string;
}

export function limitText(c: Pick<CriterionResult, 'max' | 'gte'>): string {
  return c.gte !== undefined ? R.atLeast(c.gte) : R.atMost(c.max ?? 0);
}
export function valueText(c: Pick<CriterionResult, 'id' | 'value'>): string {
  if (c.value === null) return R.noEvidence;
  return c.id === 'completed_rate_pct' ? R.percent(c.value) : c.value.toLocaleString('en-US');
}

export const READINESS_CSV_COLUMNS = ['project', 'flow', 'generated_at', 'window_days', 'group', 'orders', 'criterion', 'criterion_label', 'value', 'limit', 'result', 'blocking_count', 'blocking_orders'] as const;

export function readinessCsv(result: ReadinessResult, meta: ReportMeta): string {
  const lines = [READINESS_CSV_COLUMNS.join(',')];
  for (const g of result.groups) {
    for (const c of g.criteria) {
      lines.push(
        [meta.project, meta.flow, meta.generatedAt, meta.windowDays, g.label, g.orders, c.id, R.criteria[c.id], c.value, c.gte ?? c.max ?? null, c.pass ? 'pass' : 'fail', c.blockingCount, c.blocking.map((b) => b.flowKey).join(' ')]
          .map((v) => csvField(v as string | number | null))
          .join(','),
      );
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** Text a standard PDF font can draw (WinAnsi): common symbols spelled out, anything else replaced. */
function pdfText(s: string): string {
  return s
    .replace(/→/g, '->')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/[^\x20-\x7E\xA0-\xFF–—‘’“”•…€]/g, '?');
}

export async function readinessPdf(result: ReadinessResult, meta: ReportMeta): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfText(`Readiness report: ${meta.project}`));
  doc.setProducer('DVT Data Validation Tool');
  doc.setCreator('DVT');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28; // A4
  const H = 841.89;
  const M = 48;
  // A PDF has no CSS variables: the light-theme token values (src/styles/tokens.css), in 0–1 RGB.
  const ink = rgb(0.059, 0.090, 0.165); // raw-color-ok: PDF, --text (light)
  const muted = rgb(0.278, 0.333, 0.412); // raw-color-ok: PDF, --text-muted (light)
  const pass = rgb(0.118, 0.498, 0.310); // raw-color-ok: PDF, --status-pass (light)
  const fail = rgb(0.776, 0.157, 0.157); // raw-color-ok: PDF, --status-fail (light)
  let page: PDFPage = doc.addPage([W, H]);
  let y = H - M;

  const ensure = (h: number) => {
    if (y - h < M + 20) {
      page = doc.addPage([W, H]);
      y = H - M;
    }
  };
  const text = (s: string, x: number, size: number, f: PDFFont = font, color = ink) => page.drawText(pdfText(s), { x, y, size, font: f, color });
  const wrap = (s: string, width: number, size: number, f: PDFFont = font): string[] => {
    const out: string[] = [];
    let line = '';
    for (const word of pdfText(s).split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (f.widthOfTextAtSize(next, size) > width && line) {
        out.push(line);
        line = word;
      } else line = next;
    }
    if (line) out.push(line);
    return out;
  };

  text(`Readiness report`, M, 20, bold);
  y -= 26;
  text(meta.project, M, 13, bold);
  y -= 22;
  for (const [k, v] of [
    ['Business unit', meta.bu],
    ['Flow', meta.flow],
    ['Window', `last ${meta.windowDays} day${meta.windowDays === 1 ? '' : 's'}`],
    ['Generated', `${meta.generatedAt} by ${meta.generatedBy}`],
  ] as const) {
    text(k, M, 10, font, muted);
    text(v, M + 90, 10);
    y -= 15;
  }
  y -= 6;
  text(`Overall: ${result.pass ? R.overall.pass : R.overall.fail}`, M, 14, bold, result.pass ? pass : fail);
  y -= 26;

  const col = { crit: M, now: M + 250, limit: M + 330, result: M + 430 };
  for (const g of result.groups) {
    ensure(60);
    page.drawRectangle({ x: M - 6, y: y - 6, width: W - 2 * M + 12, height: 22, color: rgb(0.933, 0.949, 0.965) }); // raw-color-ok: PDF, --surface-sunken (light)
    text(`${g.label}  ·  ${R.orders(g.orders)}`, M, 11, bold);
    text(g.pass ? R.pass : R.fail, col.result, 11, bold, g.pass ? pass : fail);
    y -= 24;
    text(R.criterion, col.crit, 8, bold, muted);
    text(R.value, col.now, 8, bold, muted);
    text(R.limit, col.limit, 8, bold, muted);
    text(R.result, col.result, 8, bold, muted);
    y -= 13;
    for (const c of g.criteria) {
      const label = wrap(R.criteria[c.id], col.now - col.crit - 10, 9);
      const blockers = c.blockingCount ? wrap(`${R.blocking}: ${c.blocking.map((b) => b.flowKey).join(', ')}${c.blockingCount > c.blocking.length ? ` ${R.more(c.blockingCount - c.blocking.length)}` : ''}`, W - 2 * M - 12, 8) : [];
      ensure(label.length * 12 + blockers.length * 10 + 6);
      text(label[0]!, col.crit, 9);
      text(valueText(c), col.now, 9);
      text(limitText(c), col.limit, 9);
      text(c.pass ? R.pass : R.fail, col.result, 9, bold, c.pass ? pass : fail);
      for (const extra of label.slice(1)) {
        y -= 12;
        text(extra, col.crit, 9);
      }
      for (const b of blockers) {
        y -= 10;
        text(b, col.crit + 12, 8, font, muted);
      }
      y -= 14;
    }
    y -= 8;
  }

  const pages = doc.getPages();
  pages.forEach((p, n) => p.drawText(pdfText(`DVT · ${meta.project} · page ${n + 1} of ${pages.length}`), { x: M, y: 24, size: 8, font, color: muted }));
  return doc.save();
}
