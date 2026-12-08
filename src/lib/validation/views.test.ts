import { describe, expect, it } from 'vitest';
import { rangeBounds, viewDefinitionSchema } from './views';

describe('viewDefinitionSchema (P2 §5.4)', () => {
  it('fills filter and layout defaults', () => {
    const d = viewDefinitionSchema.parse({ projectIds: 'ALL', timeRange: { kind: 'relative', last: '24h' } });
    expect(d.filters).toEqual({ triggers: [], statuses: [], checkNames: [], defectTypes: [], includeAccepted: true });
    expect(Object.values(d.layout).every(Boolean)).toBe(true);
  });
  it('rejects unknown keys, empty project lists and reversed or too long ranges', () => {
    const base = { projectIds: 'ALL', timeRange: { kind: 'relative', last: '7d' } };
    expect(viewDefinitionSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(viewDefinitionSchema.safeParse({ ...base, projectIds: [] }).success).toBe(false);
    expect(viewDefinitionSchema.safeParse({ ...base, filters: { includeAccepted: true, raw: 'x' } }).success).toBe(false);
    expect(viewDefinitionSchema.safeParse({ ...base, timeRange: { kind: 'absolute', from: '2026-02-01', to: '2026-01-01' } }).success).toBe(false);
    expect(viewDefinitionSchema.safeParse({ ...base, timeRange: { kind: 'absolute', from: '2024-12-31', to: '2026-01-01' } }).success).toBe(false);
    expect(viewDefinitionSchema.safeParse({ ...base, timeRange: { kind: 'absolute', from: '2025-01-01', to: '2026-01-01' } }).success).toBe(true);
  });
});

describe('rangeBounds', () => {
  const now = new Date('2026-12-08T12:00:00Z');
  it('relative ranges end now', () => {
    expect(rangeBounds({ kind: 'relative', last: '24h' }, now)).toEqual({ from: new Date('2026-12-07T12:00:00Z'), to: now });
    expect(rangeBounds({ kind: 'relative', last: '30d' }, now).from).toEqual(new Date('2026-11-08T12:00:00Z'));
  });
  it('absolute ranges cover whole UTC days, "to" inclusive', () => {
    expect(rangeBounds({ kind: 'absolute', from: '2026-12-01', to: '2026-12-01' }, now)).toEqual({ from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-02T00:00:00Z') });
  });
});
