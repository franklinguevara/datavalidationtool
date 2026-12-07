import { describe, expect, it } from 'vitest';
import { csvField, exportFileName } from './csv';

describe('csvField', () => {
  it('distinguishes SQL NULL (empty) from an empty string ("")', () => {
    expect(csvField(null)).toBe('');
    expect(csvField('')).toBe('""');
  });

  it('quotes commas, quotes, newlines and edge whitespace', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('line1\nline2')).toBe('"line1\nline2"');
    expect(csvField(' padded ')).toBe('" padded "');
    expect(csvField('plain')).toBe('plain');
    expect(csvField(42)).toBe('42');
  });

  it('neutralizes spreadsheet formulas but keeps signed numbers', () => {
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('+cmd')).toBe("'+cmd");
    expect(csvField('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvField('-2+3')).toBe("'-2+3");
    expect(csvField('-5')).toBe('-5');
    expect(csvField('-10.50')).toBe('-10.50');
    expect(csvField('+1e5')).toBe('+1e5');
  });
});

describe('exportFileName', () => {
  it('is ASCII and filesystem-safe', () => {
    expect(exportFileName({ project: { name: 'Demo: Postgres → MySQL "ñ"' }, startedAt: '2026-12-07T21:31:47.563Z' }, 'defects.csv')).toBe(
      'dvt-demo-postgres-mysql-n-2026-12-07_2131-defects.csv',
    );
  });
});
