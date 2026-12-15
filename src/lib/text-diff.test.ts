import { describe, expect, it } from 'vitest';
import { diffStats, lineDiff } from './text-diff';

describe('lineDiff', () => {
  it('marks unchanged, removed and added lines in order', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc')).toEqual([
      { kind: 'same', text: 'a', oldLine: 1, newLine: 1 },
      { kind: 'removed', text: 'b', oldLine: 2, newLine: null },
      { kind: 'added', text: 'x', oldLine: null, newLine: 2 },
      { kind: 'same', text: 'c', oldLine: 3, newLine: 3 },
    ]);
  });
  it('handles empty sides and trailing newlines', () => {
    expect(lineDiff('', 'a\n')).toEqual([{ kind: 'added', text: 'a', oldLine: null, newLine: 1 }]);
    expect(lineDiff('a', '')).toEqual([{ kind: 'removed', text: 'a', oldLine: 1, newLine: null }]);
    expect(lineDiff('a\r\nb', 'a\nb')).toEqual([
      { kind: 'same', text: 'a', oldLine: 1, newLine: 1 },
      { kind: 'same', text: 'b', oldLine: 2, newLine: 2 },
    ]);
  });
  it('counts changes and stays fast on large unchanged files', () => {
    const big = Array.from({ length: 20_000 }, (_, i) => `line ${i}`).join('\n');
    const t0 = Date.now();
    const d = lineDiff(big, `${big}\nnew`);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(diffStats(d)).toEqual({ added: 1, removed: 0 });
  });
});
