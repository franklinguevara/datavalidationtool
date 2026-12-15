import { describe, expect, it } from 'vitest';
import { currentTierCounts, readTierCounts } from './tier-counts';

describe('currentTierCounts', () => {
  const raw = { expected: 2, review: 5, extreme: 3 };

  it('equals raw when nothing is accepted', () => {
    const c = currentTierCounts(raw, [{ tier: 'REVIEW', status: 'OPEN' }, { tier: 'EXTREME', status: 'OPEN' }]);
    expect(c).toEqual({ ...raw, raw });
  });

  it('moves accepted stored defects to Expected, keeping the exact total', () => {
    const c = currentTierCounts(raw, [
      { tier: 'REVIEW', status: 'ACCEPTED' },
      { tier: 'EXTREME', status: 'ACCEPTED' },
      { tier: 'EXPECTED', status: 'ACCEPTED' },
      { tier: 'REVIEW', status: 'OPEN' },
    ]);
    expect(c).toEqual({ expected: 4, review: 4, extreme: 2, raw });
  });

  it('ignores defects without a tier (not classified)', () => {
    expect(currentTierCounts(raw, [{ tier: null, status: 'ACCEPTED' }])).toEqual({ ...raw, raw });
  });
});

describe('readTierCounts', () => {
  it('reads a stored value and rejects anything else', () => {
    const v = { expected: 1, review: 2, extreme: 0, raw: { expected: 0, review: 3, extreme: 0 } };
    expect(readTierCounts(v)).toEqual(v);
    expect(readTierCounts(null)).toBeNull();
    expect(readTierCounts({ expected: 1 })).toBeNull();
    expect(readTierCounts({ expected: 1, review: 2, extreme: 0 })).toBeNull();
  });
});

describe('currentTierCounts with grouped entries', () => {
  it('weights each entry by n', () => {
    const raw = { expected: 0, review: 10, extreme: 0 };
    expect(currentTierCounts(raw, [{ tier: 'REVIEW', status: 'ACCEPTED', n: 4 }, { tier: 'REVIEW', status: 'OPEN', n: 6 }])).toEqual({ expected: 4, review: 6, extreme: 0, raw });
  });

  it('analyst decisions (MR §8): moves a defect from its raw tier to the decided tier', () => {
    const raw = { expected: 2, review: 5, extreme: 3 };
    const c = currentTierCounts(raw, [
      { tier: 'EXTREME', rawTier: 'REVIEW', status: 'OPEN' },
      { tier: 'EXPECTED', rawTier: 'EXTREME', status: 'ACCEPTED', n: 2 },
      { tier: 'REVIEW', rawTier: null, status: 'OPEN' },
    ]);
    expect(c).toEqual({ expected: 4, review: 4, extreme: 2, raw });
  });
});
