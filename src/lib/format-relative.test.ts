import { describe, expect, it } from 'vitest';
import { formatRelative } from './format';

const now = new Date('2026-12-08T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const ahead = (ms: number) => new Date(now.getTime() + ms).toISOString();
const MIN = 60_000;
const H = 60 * MIN;

describe('formatRelative', () => {
  it('describes the past in plain units', () => {
    expect(formatRelative(ago(20_000), now)).toBe('just now');
    expect(formatRelative(ago(5 * MIN), now)).toBe('5 min ago');
    expect(formatRelative(ago(2 * H + 10 * MIN), now)).toBe('2 h ago');
    expect(formatRelative(ago(26 * H), now)).toBe('1 day ago');
    expect(formatRelative(ago(5 * 24 * H), now)).toBe('5 days ago');
  });
  it('describes the future', () => {
    expect(formatRelative(ahead(30 * MIN), now)).toBe('in 30 min');
    expect(formatRelative(ahead(3 * H), now)).toBe('in 3 h');
    expect(formatRelative(ahead(49 * H), now)).toBe('in 2 days');
  });
  it('handles missing values', () => {
    expect(formatRelative(null, now)).toBe('—');
  });
});
