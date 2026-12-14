import { describe, expect, it } from 'vitest';
import { checkFilterCounts, checkGroup, parseCheckFilter } from './checkFilters';
import { freshnessLine, freshnessSides } from './freshnessText';
import { differentRows, percent } from './matchReport';

const counts = (extreme: number, review: number, expected: number) => ({ extreme, review, expected });

describe('check filters (§12.5)', () => {
  it('groups by worst tier, couldn’t run apart', () => {
    expect(checkGroup({ rawStatus: 'REVIEW', tierCounts: counts(1, 2, 0) })).toBe('EXTREME');
    expect(checkGroup({ rawStatus: 'REVIEW', tierCounts: counts(0, 2, 5) })).toBe('REVIEW');
    expect(checkGroup({ rawStatus: 'EXPECTED', tierCounts: counts(0, 0, 5) })).toBe('EXPECTED');
    expect(checkGroup({ rawStatus: 'PASS', tierCounts: null })).toBe('MATCH');
    expect(checkGroup({ rawStatus: 'ERROR', tierCounts: null })).toBe('ERROR');
  });
  it('counts non-empty groups in failing order', () => {
    const r = [
      { rawStatus: 'PASS', tierCounts: counts(0, 0, 0) },
      { rawStatus: 'ERROR', tierCounts: null },
      { rawStatus: 'REVIEW', tierCounts: counts(0, 1, 0) },
      { rawStatus: 'REVIEW', tierCounts: counts(0, 3, 0) },
      { rawStatus: 'EXTREME', tierCounts: counts(1, 0, 0) },
    ];
    expect(checkFilterCounts(r)).toEqual([
      { filter: 'EXTREME', count: 1 },
      { filter: 'ERROR', count: 1 },
      { filter: 'REVIEW', count: 2 },
      { filter: 'MATCH', count: 1 },
    ]);
  });
  it('parses only known filters', () => {
    expect(parseCheckFilter('REVIEW')).toBe('REVIEW');
    expect(parseCheckFilter('review')).toBeNull();
    expect(parseCheckFilter(undefined)).toBeNull();
  });
});

describe('match report figures (§7.3)', () => {
  it('never rounds up to 100%', () => {
    expect(percent(9996, 10000)).toBe('99.9%');
    expect(percent(10, 10)).toBe('100%');
    expect(percent(1, 3)).toBe('33.3%');
    expect(percent(0, 5)).toBe('0%');
    expect(percent(1, 0)).toBeNull();
    expect(percent(1, null)).toBeNull();
  });
  it('counts different rows from tiers, else compared − identical', () => {
    expect(differentRows(10, 7, { match: 7, expected: 1, review: 1, extreme: 1 })).toBe(3);
    expect(differentRows(10, 7, null)).toBe(3);
    expect(differentRows(null, 7, null)).toBeNull();
  });
});

describe('freshness line (§2.5)', () => {
  it('says on which attempt the data was ready, or that it never was', () => {
    expect(
      freshnessLine({ configured: true, sides: ['target'], attempts: 2, status: 'NEEDS_REVIEW' }),
    ).toEqual({ kind: 'ready', attempts: 2, sides: ['target'], readyAt: null });
    const at = new Date('2026-12-15T16:04:00Z');
    expect(freshnessLine({ configured: true, sides: ['target'], attempts: 1, status: 'PASSED', readyAt: at })?.readyAt).toBe(at);
    expect(freshnessLine({ configured: true, sides: ['target'], attempts: 3, status: 'RUNNING' })?.kind).toBe(
      'waiting',
    );
    expect(
      freshnessLine({ configured: true, sides: ['source', 'target'], attempts: 5, status: 'NOT_READY' })
        ?.kind,
    ).toBe('notReady');
    expect(freshnessLine({ configured: true, sides: ['target'], attempts: 1, status: 'ERROR' })).toBeNull();
    expect(freshnessLine({ configured: false, sides: [], attempts: 0, status: 'PASSED' })).toBeNull();
  });
  it('reads the configured sides', () => {
    expect(freshnessSides({ sourceSql: ' ', targetSql: 'SELECT 1' })).toEqual(['target']);
    expect(freshnessSides(null)).toEqual([]);
  });
});
