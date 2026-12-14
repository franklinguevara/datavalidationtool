import { describe, expect, it } from 'vitest';
import { backoffDelays, busyMessage, effectiveLimit, mayTakeSlot } from './slot-policy';

describe('effectiveLimit (MR §3: 1..DVT_MAX_CONNECTION_CONCURRENCY)', () => {
  it('clamps the connection setting to 1..upper bound', () => {
    expect(effectiveLimit(3, 3)).toBe(3);
    expect(effectiveLimit(2, 3)).toBe(2);
    expect(effectiveLimit(3, 1)).toBe(1);
    expect(effectiveLimit(0, 3)).toBe(1);
    expect(effectiveLimit(9, 3)).toBe(3);
  });
});

describe('mayTakeSlot (FIFO by request time)', () => {
  it('a waiter takes a slot only when fewer waiters are ahead of it than slots are free', () => {
    expect(mayTakeSlot({ waitersAhead: 0, freeSlots: 1 })).toBe(true);
    expect(mayTakeSlot({ waitersAhead: 1, freeSlots: 1 })).toBe(false);
    expect(mayTakeSlot({ waitersAhead: 1, freeSlots: 2 })).toBe(true);
    expect(mayTakeSlot({ waitersAhead: 0, freeSlots: 0 })).toBe(false);
  });
});

describe('backoffDelays (1 s → 10 s)', () => {
  it('grows by half each poll and stays at the maximum', () => {
    const d = backoffDelays(1000, 10_000);
    expect([d.next().value, d.next().value, d.next().value]).toEqual([1000, 1500, 2250]);
    let last = 0;
    for (let i = 0; i < 20; i++) last = d.next().value as number;
    expect(last).toBe(10_000);
  });
});

describe('busyMessage', () => {
  it('names the holders once each, in order', () => {
    expect(busyMessage(3, ['Transactions (hourly)', 'Oracle load check', 'Transactions (hourly)'])).toBe(
      'connection busy: 3 of 3 slots in use by Transactions (hourly), Oracle load check',
    );
    expect(busyMessage(1, [])).toBe('connection busy: 1 of 1 slots in use');
  });
});
