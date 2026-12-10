import { describe, expect, it } from 'vitest';
import { expected } from '../../fixtures/cross-engine-customers/model';
import { differenceOf, differenceText, keyColumnsOf, keyParts, orderedRow, rowPreview, sideCell } from './defect-display';

const run2 = expected().run2.checks.customers_full_compare.defects;
const byKey = (id: string, column: string | null = null) => run2.find((d) => d.key?.customer_id === id && d.column === column)!;

describe('sideCell (test report 1650, F3)', () => {
  it('shows NULL only for id 22 / postal_code in the fixture', () => {
    const nulls = run2.flatMap((d) =>
      (['source', 'target'] as const).filter((s) => {
        const c = sideCell(d, s);
        return c.kind === 'value' && c.value === null;
      }).map((s) => `${d.key?.customer_id}/${d.column}/${s}`),
    );
    expect(nulls).toEqual(['22/postal_code/target']);
  });

  it('shows the absent side of missing and extra rows as no row', () => {
    expect([sideCell(byKey('7'), 'source'), sideCell(byKey('7'), 'target')]).toEqual([{ kind: 'row' }, { kind: 'noRow' }]);
    expect([sideCell(byKey('26'), 'source'), sideCell(byKey('26'), 'target')]).toEqual([{ kind: 'noRow' }, { kind: 'row' }]);
  });

  it('shows the duplicate key as row counts, 1 vs 2', () => {
    expect([sideCell(byKey('10'), 'source'), sideCell(byKey('10'), 'target')]).toEqual([
      { kind: 'count', value: '1' },
      { kind: 'count', value: '2' },
    ]);
  });

  it('handles schema defects and one-sided older duplicate records', () => {
    const schema = { type: 'SCHEMA_MISMATCH', key: null, sourceValue: 'phone', targetValue: null };
    expect([sideCell(schema, 'source'), sideCell(schema, 'target')]).toEqual([{ kind: 'column', name: 'phone' }, { kind: 'noColumn' }]);
    const old = { type: 'DUPLICATE_KEY', key: { id: '1' }, sourceValue: null, targetValue: '2' };
    expect(sideCell(old, 'source')).toEqual({ kind: 'unknown' });
  });
});

describe('differenceText (test report 1650, F4)', () => {
  const label = (id: string, column: string) => differenceText(differenceOf(byKey(id, column)));

  it('labels the fixture value mismatches', () => {
    expect(label('12', 'city')).toBe('Whitespace only'); // D8
    expect(label('20', 'email')).toBe('Case only'); // D10
    expect(label('16', 'last_name')).toBe('Accents only'); // D9
    expect(label('22', 'postal_code')).toBe('NULL vs value'); // D11
    expect(label('5', 'phone')).toBe('Different'); // D7: "+1" country code dropped
    expect(label('3', 'email')).toBe('Different'); // D6
    expect(label('24', 'city')).toBe('Different'); // D12
    expect(label('24', 'state')).toBe('Different'); // D13
  });

  it('keeps the numeric delta for numbers and nothing for other types', () => {
    expect(differenceText(differenceOf({ type: 'VALUE_MISMATCH', key: null, sourceValue: '25', targetValue: '24' }))).toBe('-1 (-4.0%)');
    expect(differenceText(differenceOf({ type: 'ROW_COUNT_MISMATCH', key: null, sourceValue: '10', targetValue: '9' }))).toBe('-1 (-10.0%)');
    expect(differenceOf(byKey('10'))).toBeNull();
    expect(differenceOf(byKey('7'))).toBeNull();
  });

  it('joins combined classifications', () => {
    expect(differenceText({ kind: 'text', codes: ['whitespace', 'case', 'accents'] })).toBe('Whitespace, case and accents only');
  });
});

describe('keys (test report 1650, F8)', () => {
  it('finds the key columns of a check', () => {
    expect(keyColumnsOf(run2)).toEqual(['customer_id']);
    expect(keyColumnsOf([{ key: null }])).toEqual([]);
  });

  it('splits a key into its parts', () => {
    expect(keyParts({ customer_id: '10' })).toEqual([{ name: 'customer_id', value: '10' }]);
    expect(keyParts({ a: '1', b: null })).toEqual([
      { name: 'a', value: '1' },
      { name: 'b', value: null },
    ]);
    expect(keyParts(null)).toBeNull();
  });
});

describe('row preview (test report 1650, F6)', () => {
  // As stored: jsonb returns keys shortest-first, not in query order.
  const stored = { city: 'Raleigh', email: 'uma.patel@example.com', phone: '+1-919-555-0121', state: 'NC', country: 'US', last_name: 'Patel', first_name: 'Uma', customer_id: '21', postal_code: '27601', street_address: '421 Fayetteville Street' };
  const columns = ['customer_id', 'first_name', 'last_name', 'email', 'phone', 'street_address', 'city', 'state', 'postal_code', 'country'];
  const missing = { type: 'MISSING_IN_TARGET', key: { customer_id: '21' }, sourceValue: null, targetValue: null, row: stored };

  it('orders a stored row by the query columns of the side that has it', () => {
    expect(orderedRow(missing, { source: columns, target: [] })!.map(([k]) => k)).toEqual(columns);
    // Older results without column order keep the stored order.
    expect(orderedRow(missing, { source: [], target: [] })!.map(([k]) => k)).toEqual(Object.keys(stored));
    // Extra rows use the target's columns.
    const extra = { ...missing, type: 'MISSING_IN_SOURCE' };
    expect(orderedRow(extra, { source: [], target: columns })!.map(([k]) => k)).toEqual(columns);
  });

  it('previews the first three non-key columns', () => {
    expect(rowPreview(orderedRow(missing, { source: columns, target: [] }), ['customer_id'])).toBe('Uma, Patel, uma.patel@example.com');
  });

  it('matches key columns case-insensitively, shows NULL and "", and shortens long values', () => {
    const entries: [string, string | null][] = [['ID', '1'], ['note', null], ['code', ''], ['text', 'x'.repeat(60)]];
    expect(rowPreview(entries, ['id'])).toBe(`NULL, "", ${'x'.repeat(39)}…`);
  });

  it('previews keyless rows from their first columns', () => {
    expect(rowPreview([['status', 'shipped'], ['n', '7']], [])).toBe('shipped, 7');
    expect(rowPreview(null, [])).toBeNull();
  });
});
