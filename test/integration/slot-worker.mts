/**
 * A separate worker process for the connection-slot test (MR2 checkpoint "across two worker processes").
 * Usage: tsx --conditions=react-server test/integration/slot-worker.mts <connectionId> <holders> <holdMs> <label>
 * Prints a JSON array of [startMs, endMs] for every query-sized hold it got.
 */
import 'dotenv/config';
import { setTimeout as sleep } from 'node:timers/promises';
import { prisma } from '@/lib/db';
import { acquireSlot } from '@/lib/runs/connection-slots';

const [connectionId, holders, holdMs, label] = process.argv.slice(2);
const spans: [number, number][] = [];
await Promise.all(
  Array.from({ length: Number(holders) }, async (_, i) => {
    const lease = await acquireSlot(connectionId, { label, checkName: `q${i}` }, { pollMinMs: 20, pollMaxMs: 60, waitMs: 60_000 });
    const start = Date.now();
    try {
      await sleep(Number(holdMs));
    } finally {
      spans.push([start, Date.now()]);
      await lease.release();
    }
  }),
);
console.log(JSON.stringify(spans));
await prisma.$disconnect();
