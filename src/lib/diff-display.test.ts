import { describe, expect, it } from 'vitest';
import { charDiff, classifyText, numericDelta, visibleSegments } from './diff-display';

describe('numericDelta', () => {
  it('shows the signed difference with the inputs’ scale and the percentage of the source', () => {
    expect(numericDelta('125.00', '125.50')).toMatchObject({ delta: '+0.50', percent: '+0.4%' });
    expect(numericDelta('250', '255')).toMatchObject({ delta: '+5', percent: '+2.0%' });
    expect(numericDelta('10', '9')).toMatchObject({ delta: '-1', percent: '-10.0%' });
  });
  it('compares as decimals, never floats', () => {
    expect(numericDelta('0.1', '0.3')).toMatchObject({ delta: '+0.2', percent: '+200.0%' });
    expect(numericDelta('12345678901234567890.01', '12345678901234567890.02')).toMatchObject({ delta: '+0.01', percent: '+0.0%' });
  });
  it('omits the percentage when the source is zero', () => {
    expect(numericDelta('0', '3.5')).toMatchObject({ delta: '+3.5', percent: null });
  });
  it('adds thousands separators to large deltas, and keeps a plain form for exports', () => {
    expect(numericDelta('1000', '1251000')).toEqual({ delta: '+1,250,000', percent: '+125000.0%', plain: '+1250000' });
    expect(numericDelta('1250.50', '0')).toMatchObject({ delta: '-1,250.50', plain: '-1250.50' });
  });
  it('returns null for anything that is not two numbers', () => {
    expect(numericDelta('abc', '1')).toBeNull();
    expect(numericDelta(null, '1')).toBeNull();
    expect(numericDelta('', '1')).toBeNull();
    expect(numericDelta('2026-01-01', '2026-01-02')).toBeNull();
    expect(numericDelta('1', '1')).toBeNull();
  });
});

describe('charDiff', () => {
  it('splits strings into common prefix, differing middles and common suffix', () => {
    expect(charDiff('carla@example.com', 'carla.diaz@example.com')).toEqual({ prefix: 'carla', source: '', target: '.diaz', suffix: '@example.com' });
    expect(charDiff('phone', 'phone_number')).toEqual({ prefix: 'phone', source: '', target: '_number', suffix: '' });
    expect(charDiff('abc', 'xyz')).toEqual({ prefix: '', source: 'abc', target: 'xyz', suffix: '' });
  });
  it('does not let prefix and suffix overlap', () => {
    expect(charDiff('aa', 'aaa')).toEqual({ prefix: 'aa', source: '', target: 'a', suffix: '' });
  });
  it('keeps surrogate pairs whole', () => {
    const r = charDiff('a😀b', 'a😁b');
    expect(r.prefix + r.source + r.suffix).toBe('a😀b');
    expect(r.prefix + r.target + r.suffix).toBe('a😁b');
    expect(r.source).toBe('😀');
  });
});

describe('classifyText (test report 1650, F4)', () => {
  it('labels the fixture differences', () => {
    expect(classifyText('Portland', 'Portland ')).toEqual(['whitespace']); // D8
    expect(classifyText('thomas.mueller@example.net', 'Thomas.Mueller@example.net')).toEqual(['case']); // D10
    expect(classifyText('Lefèvre', 'Lefevre')).toEqual(['accents']); // D9
    expect(classifyText('92122', null)).toEqual(['nullVsValue']); // D11
    expect(classifyText('chloe.dubois@example.org', 'chloe.dubios@example.org')).toEqual(['different']); // D6
    expect(classifyText('Salt Lake City', 'Las Vegas')).toEqual(['different']); // D12
    // D7 differs by the "+1" country code, so its digits differ: not a format-only change.
    expect(classifyText('+1-713-555-0105', '(713) 555-0105')).toEqual(['different']);
  });

  it('combines whitespace, case and accents when several apply', () => {
    expect(classifyText('Lefèvre', 'LEFEVRE')).toEqual(['case', 'accents']);
    expect(classifyText(' Ana', 'ana')).toEqual(['whitespace', 'case']);
  });

  it('sees tabs, no-break and zero-width spaces as whitespace', () => {
    expect(classifyText('a b', 'a b')).toEqual(['whitespace']);
    expect(classifyText('ab', 'a​b')).toEqual(['whitespace']);
    expect(classifyText('a\tb', 'a b')).toEqual(['whitespace']);
  });

  it('tells a Unicode form difference from an accent loss', () => {
    expect(classifyText('Chloé', 'Chloé')).toEqual(['unicode']);
  });

  it('labels punctuation-only changes with the same letters and digits as format', () => {
    expect(classifyText('713-555-0105', '(713) 555 0105')).toEqual(['format']);
    expect(classifyText('2026/01/02', '2026-01-02')).toEqual(['format']);
  });

  it('says NULL vs value for NULL against the empty string', () => {
    expect(classifyText('', null)).toEqual(['nullVsValue']);
    expect(classifyText(null, '')).toEqual(['nullVsValue']);
  });

  it('leaves numbers to numericDelta and equal values alone', () => {
    expect(classifyText('10.5', '11')).toBeNull();
    expect(classifyText('x', 'x')).toBeNull();
    expect(classifyText(null, null)).toBeNull();
  });

  it('does not classify values cut at 1,000 characters', () => {
    expect(classifyText('a'.repeat(1000), 'A'.repeat(1000))).toEqual(['different']);
  });
});

describe('visibleSegments (test report 1650, F4)', () => {
  it('marks leading and trailing spaces only at the ends of the value', () => {
    expect(visibleSegments('Portland ', true, true)).toEqual(['Portland', { mark: '␣', name: 'space' }]);
    expect(visibleSegments(' a b', true, true)).toEqual([{ mark: '␣', name: 'space' }, 'a b']);
    expect(visibleSegments(' ', false, false)).toEqual([' ']);
    expect(visibleSegments(' x ', false, true)).toEqual([' x', { mark: '␣', name: 'space' }]);
  });

  it('marks tabs, no-break spaces, zero-width characters and line breaks anywhere', () => {
    expect(visibleSegments('a\tb c​d', true, true)).toEqual([
      'a',
      { mark: '⇥', name: 'tab' },
      'b',
      { mark: '⍽', name: 'no-break space' },
      'c',
      { mark: '∅', name: 'zero-width character' },
      'd',
    ]);
    expect(visibleSegments('a\nb', true, true)).toEqual(['a', { mark: '↵', name: 'line break' }, '\nb']);
  });

  it('returns plain text unchanged', () => {
    expect(visibleSegments('García O\'Connor', true, true)).toEqual(["García O'Connor"]);
    expect(visibleSegments('', true, true)).toEqual([]);
  });
});
