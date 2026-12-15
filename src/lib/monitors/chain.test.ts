import { describe, expect, it } from 'vitest';
import { chainFires, chainProblems, type ChainEdge } from './chain';

describe('chainFires (MR §2.3)', () => {
  it.each([
    ['ON_SUCCESS', 'PASSED', true],
    ['ON_SUCCESS', 'PASSED_WITH_EXCEPTIONS', true],
    ['ON_SUCCESS', 'FAILED', false],
    ['ON_SUCCESS', 'NEEDS_REVIEW', false],
    ['ON_SUCCESS', 'ERROR', false],
    ['ON_COMPLETION', 'FAILED', true],
    ['ON_COMPLETION', 'NEEDS_REVIEW', true],
    ['ON_COMPLETION', 'PASSED', true],
    ['ON_COMPLETION', 'ERROR', false],
    ['ON_COMPLETION', 'NOT_READY', false],
    ['ON_COMPLETION', 'SKIPPED', false],
  ] as const)('%s after %s → %s', (cond, status, fires) => {
    expect(chainFires(cond, status)).toBe(fires);
  });
});

describe('chainProblems', () => {
  const e = (u: string, d: string): ChainEdge => ({ upstreamId: u, downstreamId: d });
  it('accepts a simple chain', () => {
    expect(chainProblems([e('A', 'B')], 'C', ['B'], 5)).toEqual([]);
  });
  it('rejects self links', () => {
    expect(chainProblems([], 'A', ['A'], 5)).toEqual(['A monitor cannot run after itself']);
  });
  it('rejects a cycle', () => {
    expect(chainProblems([e('A', 'B'), e('B', 'C')], 'A', ['C'], 5)[0]).toMatch(/loop/);
  });
  it('replaces the edges into the edited monitor (removing a link that made a loop is fine)', () => {
    expect(chainProblems([e('A', 'B'), e('B', 'A')], 'A', [], 5)).toEqual([]);
  });
  it('counts depth through the edited monitor, upstream and downstream', () => {
    const edges = [e('A', 'B'), e('B', 'C'), e('D', 'E'), e('E', 'F')];
    // A→B→C→D→E→F = 5 links: allowed at 5, rejected at 4.
    expect(chainProblems(edges, 'D', ['C'], 5)).toEqual([]);
    expect(chainProblems(edges, 'D', ['C'], 4)[0]).toMatch(/5 links long .*the maximum is 4/);
  });
  it('takes the longest branch', () => {
    const edges = [e('A', 'X'), e('B', 'C'), e('C', 'X')];
    expect(chainProblems(edges, 'Y', ['X'], 2)[0]).toMatch(/3 links long/);
  });
});
