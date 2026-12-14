import { describe, expect, it } from 'vitest';
import { runDisplayStatus, statusMeta } from './statusMeta';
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

  it('runs show their tier status once classified', () => {
    expect(runDisplayStatus({ status: 'FAILED', tierStatus: 'NEEDS_REVIEW' })).toBe('NEEDS_REVIEW');
    expect(runDisplayStatus({ status: 'FAILED', tierStatus: null })).toBe('FAILED');
    expect(runDisplayStatus({ status: 'ERROR', tierStatus: 'PASSED' })).toBe('ERROR');
    expect(statusMeta('NEEDS_REVIEW')).toMatchObject({ label: 'Needs review', tone: 'review' });
  });
});
