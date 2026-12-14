import { describe, expect, it } from 'vitest';
import { capPerTier, countTiers, effectiveTier, runTierStatus, worstTier } from './tiers';

describe('tiers', () => {
  it('effective tier: a Phase 2 acceptance counts as Expected', () => {
    expect(effectiveTier({ tier: 'EXTREME', status: 'ACCEPTED' })).toBe('EXPECTED');
    expect(effectiveTier({ tier: 'REVIEW', status: 'OPEN' })).toBe('REVIEW');
    expect(effectiveTier({ tier: null, status: 'OPEN' })).toBeNull();
  });

  it('worst tier and A3 run status', () => {
    expect(worstTier(countTiers([]))).toBe('MATCH');
    expect(runTierStatus([])).toBe('PASSED');
    expect(runTierStatus([countTiers(['EXPECTED'])])).toBe('PASSED_WITH_EXCEPTIONS');
    expect(runTierStatus([countTiers(['EXPECTED']), countTiers(['REVIEW'])])).toBe('NEEDS_REVIEW');
    expect(runTierStatus([countTiers(['REVIEW', 'EXPECTED']), countTiers(['EXTREME'])])).toBe('FAILED');
  });

  it('caps per tier, Extreme first, keeping original order', () => {
    const items = [
      { id: 1, tier: 'EXPECTED' as const },
      { id: 2, tier: 'REVIEW' as const },
      { id: 3, tier: 'EXTREME' as const },
      { id: 4, tier: 'EXPECTED' as const },
      { id: 5, tier: 'EXTREME' as const },
    ];
    expect(capPerTier(items, 3).map((i) => i.id)).toEqual([2, 3, 5]);
    expect(capPerTier(items, 1).map((i) => i.id)).toEqual([3]);
    expect(capPerTier(items, 10)).toHaveLength(5);
  });
});
