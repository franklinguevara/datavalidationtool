/**
 * Connection slot rules (SPEC_MONITORS_AND_RULES §3, C5), pure. The database side lives in
 * src/lib/runs/connection-slots.ts (Prisma is not allowed in src/lib/connectors, D-117).
 */

/** The number of slots a connection has: its setting clamped to 1..DVT_MAX_CONNECTION_CONCURRENCY. */
export function effectiveLimit(maxConcurrentQueries: number, upperBound: number): number {
  return Math.max(1, Math.min(Math.floor(maxConcurrentQueries), upperBound));
}

/** FIFO: the k oldest live waiters may hold the k free slots, so a waiter goes when fewer are ahead. */
export function mayTakeSlot(s: { waitersAhead: number; freeSlots: number }): boolean {
  return s.waitersAhead < s.freeSlots;
}

/** Poll delays: start, ×1.5 each time, capped (1 s → 10 s in production). */
export function* backoffDelays(startMs: number, maxMs: number): Generator<number, never> {
  let d = startMs;
  for (;;) {
    yield Math.min(d, maxMs);
    d = Math.min(d * 1.5, maxMs);
  }
}

/** "connection busy: 3 of 3 slots in use by monitors X, Y, Z" (MR §3), holders named once. */
export function busyMessage(limit: number, holders: (string | null)[]): string {
  const names = [...new Set(holders.filter((h): h is string => Boolean(h)))];
  return `connection busy: ${limit} of ${limit} slots in use${names.length ? ` by ${names.join(', ')}` : ''}`;
}
