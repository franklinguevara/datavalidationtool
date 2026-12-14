import { describe, expect, it } from 'vitest';
import { CSV_COLUMNS, csvField, exportFileName } from './csv';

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

describe('CSV_COLUMNS', () => {
  it('keeps the earlier columns first and appends tier and rule (gap analysis C-8)', () => {
    expect(CSV_COLUMNS.join(',')).toBe(
      'check_name,type,key,column,source_value,target_value,count,row,status,accepted_by,accepted_at,acceptance_reason,source_side,target_side,difference,tier,rule',
    );
  });
});
