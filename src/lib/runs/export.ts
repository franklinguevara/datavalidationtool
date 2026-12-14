import 'server-only';
import { prisma } from '@/lib/db';
import type { RunDetail } from '@/lib/repos/projects';
import { differenceExport, differenceOf, sideCell } from '@/lib/defect-display';
import { effectiveTier, type RuleTier } from '@/lib/rules/tiers';
import { CSV_COLUMNS, csvField } from './csv';

export { exportFileName } from './csv';

/** SPEC §11.4 exports: streamed so a run with many defects never sits in memory whole. */

const BATCH = 1000;

const jsonOrNull = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));

interface DefectOut {
  id: string;
  type: string;
  key: unknown;
  column: string | null;
  sourceValue: string | null;
  targetValue: string | null;
  count: number;
  row: unknown;
  status: 'OPEN' | 'ACCEPTED';
  acceptedBy: string | null;
  acceptedAt: string | null;
  acceptanceReason: string | null;
  tier: RuleTier | null;
  ruleName: string | null;
  effectiveTier: RuleTier | null;
}

const ruleTier = (t: string | null): RuleTier | null => (t === 'EXPECTED' || t === 'REVIEW' || t === 'EXTREME' ? t : null);

/** Defects of one check result in stored order (cuid ids are generated in insertion order by the worker). */
async function* defectBatches(checkResultId: string): AsyncGenerator<DefectOut[]> {
  let cursor: string | undefined;
  for (;;) {
    const batch = await prisma.defect.findMany({
      where: { checkResultId },
      orderBy: { id: 'asc' },
      take: BATCH,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: {
        id: true,
        type: true,
        key: true,
        column: true,
        sourceValue: true,
        targetValue: true,
        count: true,
        row: true,
        status: true,
        acceptedById: true,
        acceptedByRuleId: true,
        acceptedAt: true,
        acceptanceReason: true,
        tier: true,
        ruleName: true,
      },
    });
    const ids = [...new Set(batch.map((d) => d.acceptedById).filter((x): x is string => Boolean(x)))];
    const names = new Map(ids.length ? (await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : []);
    if (batch.length) {
      yield batch.map(({ acceptedById, acceptedByRuleId, acceptedAt, tier, ...d }) => ({
        ...d,
        tier: ruleTier(tier),
        effectiveTier: effectiveTier({ tier: ruleTier(tier), status: d.status }),
        acceptedBy: acceptedByRuleId ? 'Acceptance rule' : acceptedById ? (names.get(acceptedById) ?? 'Deleted user') : null,
        acceptedAt: acceptedAt?.toISOString() ?? null,
      }));
    }
    if (batch.length < BATCH) return;
    cursor = batch[batch.length - 1].id;
  }
}

/** What each side holds and the Difference value, shared by the CSV and JSON exports (F3, F4). */
const presentation = (d: DefectOut) => ({
  sourceSide: sideCell(d, 'source').kind,
  targetSide: sideCell(d, 'target').kind,
  difference: differenceExport(differenceOf(d)),
});

function toStream(gen: AsyncGenerator<string>): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await gen.next();
        if (done) controller.close();
        else controller.enqueue(enc.encode(value));
      } catch (e) {
        controller.error(e);
      }
    },
    async cancel() {
      await gen.return(undefined);
    },
  });
}

export function defectsCsv(run: RunDetail): ReadableStream<Uint8Array> {
  async function* lines(): AsyncGenerator<string> {
    yield '﻿' + CSV_COLUMNS.join(',') + '\r\n'; // BOM so Excel reads UTF-8
    for (const r of run.results) {
      for await (const batch of defectBatches(r.id)) {
        yield batch
          .map((d) => {
            const p = presentation(d);
            return [r.checkName, d.type, jsonOrNull(d.key), d.column, d.sourceValue, d.targetValue, d.count, jsonOrNull(d.row), d.status, d.acceptedBy, d.acceptedAt, d.acceptanceReason, p.sourceSide, p.targetSide, p.difference, d.effectiveTier, d.ruleName]
              .map(csvField)
              .join(',') + '\r\n';
          })
          .join('');
      }
    }
  }
  return toStream(lines());
}

export function reportJson(run: RunDetail): ReadableStream<Uint8Array> {
  async function* parts(): AsyncGenerator<string> {
    const { results, ...summary } = run;
    const head = JSON.stringify({ format: 'dvt-run-report/v2', exportedAt: new Date().toISOString(), run: summary });
    yield head.slice(0, -1) + ',"checks":[';
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const res = JSON.stringify(r);
      yield (i ? ',' : '') + res.slice(0, -1) + ',"defects":[';
      let first = true;
      for await (const batch of defectBatches(r.id)) {
        const body = batch
          .map((d) => {
            const { type, key, column, sourceValue, targetValue, count, row, status, acceptedBy, acceptedAt, acceptanceReason, tier, ruleName, effectiveTier } = d;
            return JSON.stringify({ type, key, column, sourceValue, targetValue, count, row, status, acceptedBy, acceptedAt, acceptanceReason, ...presentation(d), tier, ruleName, effectiveTier });
          })
          .join(',');
        yield (first ? '' : ',') + body;
        first = false;
      }
      yield ']}';
    }
    yield ']}';
  }
  return toStream(parts());
}
