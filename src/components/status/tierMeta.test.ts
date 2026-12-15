import { describe, expect, it } from 'vitest';
import { statusMeta } from './statusMeta';
import { byTier, readTierCounts, tierCountList, tierMeta } from './tierMeta';

describe('tier display meta', () => {
  it('labels every tier and the unclassified case', () => {
    expect(['MATCH', 'EXPECTED', 'REVIEW', 'EXTREME', null, 'bogus'].map((x) => tierMeta(x).label)).toEqual(['Match', 'Expected', 'Review', 'Extreme', 'Not classified', 'Not classified']);
    expect(tierMeta('REVIEW').text).toBe('text-tier-review');
    expect(tierMeta('EXTREME').text).toBe('text-status-fail');
  });

  it('sorts in failing order', () => {
    expect(['MATCH', null, 'EXPECTED', 'EXTREME', 'REVIEW'].sort(byTier)).toEqual(['EXTREME', 'REVIEW', 'EXPECTED', 'MATCH', null]);
  });

  it('lists non-zero counts worst first', () => {
    expect(tierCountList({ expected: 3, review: 0, extreme: 1 })).toEqual([
      { tier: 'EXTREME', count: 1 },
      { tier: 'EXPECTED', count: 3 },
    ]);
  });

  it('reads stored counts defensively', () => {
    expect(readTierCounts(null)).toBeNull();
    expect(readTierCounts({})).toBeNull();
    expect(readTierCounts({ expected: 1, review: 2, extreme: 0, raw: { expected: 0, review: 3, extreme: 0 } })).toEqual({ expected: 1, review: 2, extreme: 0, raw: { expected: 0, review: 3, extreme: 0 } });
  });

  it('labels the tier statuses of runs and checks (D-122)', () => {
    expect(statusMeta('NEEDS_REVIEW')).toMatchObject({ label: 'Needs review', tone: 'review' });
    expect(statusMeta('EXTREME')).toMatchObject({ label: 'Extreme', tone: 'fail' });
    expect(statusMeta('REVIEW')).toMatchObject({ label: 'Needs review', tone: 'review' });
    expect(statusMeta('EXPECTED')).toMatchObject({ label: 'Expected only', tone: 'expected' });
  });
});
