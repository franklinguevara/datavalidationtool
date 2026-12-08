import 'server-only';

/**
 * Per-user request limits (P2 §10): directory search 30/min, exports 10/min. A sliding window in
 * process memory: enough for the single ECS task DVT runs as (D-078); with N tasks a user could
 * reach N times the limit, which these limits (abuse/cost guards, not security boundaries) accept.
 */
export const LIMITS = {
  directory: { max: 30, windowMs: 60_000 },
  export: { max: 10, windowMs: 60_000 },
} as const;
export type LimitName = keyof typeof LIMITS;

export class RateLimitError extends Error {
  readonly status = 429;
  readonly code = 'RATE_LIMITED';
  constructor(readonly retryAfterSeconds: number) {
    super(`Too many requests; try again in ${retryAfterSeconds} s`);
  }
}

const hits = new Map<string, number[]>();
let lastSweep = 0;

/** Records one request by `userId`; throws `RateLimitError` when over the limit (the rejected request is not counted). */
export function consume(name: LimitName, userId: string, now = Date.now()): void {
  const { max, windowMs } = LIMITS[name];
  const key = `${name}:${userId}`;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    throw new RateLimitError(Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)));
  }
  recent.push(now);
  hits.set(key, recent);
  if (now - lastSweep > windowMs) {
    lastSweep = now;
    for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  }
}

/** For tests. */
export function resetRateLimits(): void {
  hits.clear();
}
