import 'server-only';
import { prisma } from '@/lib/db';
import type { RunDetail } from '@/lib/projects/service';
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
}

/** Defects of one check result in stored order (cuid ids are generated in insertion order by the worker). */
async function* defectBatches(checkResultId: string): AsyncGenerator<DefectOut[]> {
  let cursor: string | undefined;
  for (;;) {
    const batch = await prisma.defect.findMany({
      where: { checkResultId },
      orderBy: { id: 'asc' },
      take: BATCH,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: { id: true, type: true, key: true, column: true, sourceValue: true, targetValue: true, count: true, row: true },
    });
    if (batch.length) yield batch;
    if (batch.length < BATCH) return;
    cursor = batch[batch.length - 1].id;
  }
}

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
          .map((d) =>
            [r.checkName, d.type, jsonOrNull(d.key), d.column, d.sourceValue, d.targetValue, d.count, jsonOrNull(d.row)]
              .map(csvField)
              .join(',') + '\r\n',
          )
          .join('');
      }
    }
  }
  return toStream(lines());
}

export function reportJson(run: RunDetail): ReadableStream<Uint8Array> {
  async function* parts(): AsyncGenerator<string> {
    const { results, ...summary } = run;
    const head = JSON.stringify({ format: 'dvt-run-report/v1', exportedAt: new Date().toISOString(), run: summary });
    yield head.slice(0, -1) + ',"checks":[';
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const res = JSON.stringify(r);
      yield (i ? ',' : '') + res.slice(0, -1) + ',"defects":[';
      let first = true;
      for await (const batch of defectBatches(r.id)) {
        const body = batch
          .map(({ type, key, column, sourceValue, targetValue, count, row }) =>
            JSON.stringify({ type, key, column, sourceValue, targetValue, count, row }),
          )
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
