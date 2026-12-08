import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const { consume, RateLimitError, resetRateLimits } = await import('./rate-limit');

describe('per-user rate limits (P2 §10)', () => {
  beforeEach(() => resetRateLimits());
  it('allows 10 exports a minute per user, then 429 with Retry-After, per user', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 10; i++) consume('export', 'u1', t0 + i);
    expect(() => consume('export', 'u1', t0 + 20)).toThrow(RateLimitError);
    try {
      consume('export', 'u1', t0 + 30_000);
    } catch (e) {
      expect((e as InstanceType<typeof RateLimitError>).retryAfterSeconds).toBe(30);
    }
    consume('export', 'u2', t0 + 20); // another user is not affected
    consume('export', 'u1', t0 + 60_001); // the window slides
  });
  it('allows 30 directory searches a minute', () => {
    for (let i = 0; i < 30; i++) consume('directory', 'u1', i);
    expect(() => consume('directory', 'u1', 31)).toThrow(RateLimitError);
    consume('export', 'u1', 31); // separate budgets
  });
});
