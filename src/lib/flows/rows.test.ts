import { describe, expect, it } from 'vitest';
import { parseFlow } from './parse';
import {
  correctionRows,
  endingRows,
  FlowRowsError,
  idIndex,
  instantOf,
  keyMapRows,
  keysOf,
  rekey,
  stageRows,
  textOf,
  translationMaps,
  valueTiersOf,
  type ResultLike,
} from './rows';
import type { FlowDefinition } from './types';

const r = parseFlow(`
version: 1
flow: order
label: Order
entity: order
track_for: 72h
systems: { source: Ascend, target: Vertrax }
key_map: { connection: bridge, check: km, key: flow_key, source_id: a_id, target_id: v_id, started_at: created_at, attributes: [worked] }
stages:
  - { id: created, label: Created, check: orders, time: created_at }
  - { id: delivered, label: Delivered, check: del, time: at, after: created, within: 48h, cardinality: many, line_key: ticket, totals: [net] }
endings:
  complete: { when_stage_done: delivered }
  cancelled: { check: canc, time: cancelled_at }
corrections: { check: corr, time: corrected_at, reopens_for: 7d }
`);
if (!r.ok) throw new Error(JSON.stringify(r.errors));
const FLOW: FlowDefinition = r.flow;
const stage = (id: string) => FLOW.stages.find((s) => s.id === id)!;
const res = (columns: string[], rows: unknown[][]): ResultLike => ({ columns: columns.map((name) => ({ name })), rows });

describe('values', () => {
  it('textOf normalizes like the comparison; empty is null', () => {
    expect(textOf(null)).toBeNull();
    expect(textOf('  ')).toBeNull();
    expect(textOf(' A1 ')).toBe('A1');
    expect(textOf(42)).toBe('42');
    expect(textOf('007')).toBe('007');
    expect(textOf(BigInt(7))).toBe('7');
    expect(textOf(new Date('2026-12-01T00:00:00Z'))).toBe('2026-12-01T00:00:00.000Z');
  });
  it('instantOf: Date exact, zone-less text in the side’s zone, offsets honoured', () => {
    const d = new Date('2026-12-01T10:00:00Z');
    expect(instantOf(d, 'America/Chicago')).toBe(d);
    expect(instantOf('2026-12-01 10:00:00', 'UTC')).toEqual(d);
    expect(instantOf('2026-12-01 04:00:00', 'America/Chicago')).toEqual(d);
    expect(instantOf('2026-12-01T05:00:00-05:00', 'Asia/Tokyo')).toEqual(d);
    expect(instantOf('soon', 'UTC')).toBeNull();
    expect(instantOf(new Date('x'), 'UTC')).toBeNull();
    expect(instantOf(null, 'UTC')).toBeNull();
  });
});

describe('key map', () => {
  it('reads columns case-insensitively, skips rows without key or time, first duplicate wins', () => {
    const out = keyMapRows(
      res(['FLOW_KEY', 'A_ID', 'V_ID', 'CREATED_AT', 'WORKED'], [
        ['K1', 'A1', 'V1', '2026-12-01 00:00:00', 'Y'],
        ['K2', 'A2', null, '2026-12-01 01:00:00', null],
        [null, 'A3', 'V3', '2026-12-01 01:00:00', 'N'],
        ['K1', 'A9', 'V9', '2026-12-01 02:00:00', 'N'],
        ['K4', 'A4', 'V4', 'never', 'N'],
      ]),
      FLOW,
      'UTC',
    );
    expect(out.rows).toEqual([
      { key: 'K1', sourceId: 'A1', targetId: 'V1', startedAt: new Date('2026-12-01T00:00:00Z'), attributes: { worked: 'Y' } },
      { key: 'K2', sourceId: 'A2', targetId: null, startedAt: new Date('2026-12-01T01:00:00Z'), attributes: { worked: null } },
    ]);
    expect(out.skipped).toEqual([
      { reason: 'no flow_key', count: 1 },
      { reason: 'duplicate flow_key', count: 1 },
      { reason: 'unreadable created_at', count: 1 },
    ]);
  });
  it('a missing column is an error that names it', () => {
    expect(() => keyMapRows(res(['flow_key', 'a_id', 'v_id', 'created_at'], []), FLOW, 'UTC')).toThrow(FlowRowsError);
    expect(() => keyMapRows(res(['flow_key', 'a_id', 'v_id', 'created_at'], []), FLOW, 'UTC')).toThrow('Key map check "km": no column "worked" in the result (columns: flow_key, a_id, v_id, created_at)');
    expect(() => keyMapRows(res([], []), FLOW, 'UTC')).toThrow('(columns: none)');
  });
});

describe('stage, ending and correction rows', () => {
  it('stage rows use the side’s id column, line key and totals', () => {
    const out = stageRows(res(['v_id', 'at', 'ticket', 'net'], [['V1', '2026-12-01 05:00:00', 'T1', '10.50'], [null, null, null, null], ['V1', null, 'T2', null]]), FLOW, stage('delivered'), 'target', 'UTC');
    expect(out.rows).toEqual([
      { system: 'target', stageId: 'delivered', id: 'V1', time: new Date('2026-12-01T05:00:00Z'), lineKey: 'T1', totals: { net: '10.50' } },
      { system: 'target', stageId: 'delivered', id: 'V1', time: null, lineKey: 'T2', totals: { net: null } },
    ]);
    expect(out.skipped).toEqual([{ reason: 'no v_id', count: 1 }]);
    expect(stageRows(res(['a_id', 'created_at'], [['A1', '2026-12-01 00:00:00']]), FLOW, stage('created'), 'source', 'UTC').rows[0]).toEqual({ system: 'source', stageId: 'created', id: 'A1', time: new Date('2026-12-01T00:00:00Z') });
    expect(() => stageRows(res(['a_id'], []), FLOW, stage('created'), 'source', 'UTC')).toThrow('Stage "created" check "orders" (source): no column "created_at"');
  });
  it('endings and corrections need an id and a readable time', () => {
    const ending = FLOW.endings.find((e) => e.kind === 'cancel')!;
    const e = endingRows(res(['a_id', 'cancelled_at'], [['A1', '2026-12-01 03:00:00'], ['A2', null], [null, '2026-12-01 03:00:00']]), FLOW, { name: ending.name, check: ending.check!, time: ending.time! }, 'source', 'UTC');
    expect(e.rows).toEqual([{ system: 'source', ending: 'cancelled', id: 'A1', time: new Date('2026-12-01T03:00:00Z') }]);
    expect(e.skipped).toEqual([{ reason: 'unreadable cancelled_at', count: 1 }, { reason: 'no a_id', count: 1 }]);
    expect(correctionRows(res(['v_id', 'corrected_at'], [['V1', '2026-12-02 00:00:00']]), FLOW, 'target', 'UTC').rows).toEqual([{ system: 'target', id: 'V1', time: new Date('2026-12-02T00:00:00Z') }]);
  });
});

describe('translation and comparison', () => {
  it('translationMaps groups by map name and skips incomplete rows', () => {
    const maps = translationMaps(res(['MAP', 'SOURCE_VALUE', 'TARGET_VALUE'], [['driver', 'DRV-7', 'D0007'], ['truck', 'T1', 'TRK1'], ['driver', null, 'x']]));
    expect(Object.keys(maps)).toEqual(['driver', 'truck']);
    expect(maps.driver!.get('DRV-7')).toBe('D0007');
    expect(maps.driver!.size).toBe(1);
    expect(() => translationMaps(res(['map'], []))).toThrow('no column "source_value"');
  });

  it('idIndex: this run’s key map wins over stored instances', () => {
    const idx = idIndex([{ key: 'K1', sourceId: 'A1', targetId: 'V1', startedAt: new Date(0) }], [{ flowKey: 'K0', sourceId: 'A1', targetId: null }, { flowKey: 'K2', sourceId: 'A2', targetId: 'V2' }]);
    expect(idx.source.get('A1')).toBe('K1');
    expect(idx.source.get('A2')).toBe('K2');
    expect(idx.target.get('V2')).toBe('K2');
  });

  it('rekey replaces the id column with flow_key and drops unmapped or one-sided keys', () => {
    const src = res(['a_id', 'amount', 'flow_key'], [['A1', '1', 'x'], ['A2', '2', 'x'], ['A-UNKNOWN', '3', 'x']]);
    const byId = new Map([['A1', 'K1'], ['A2', 'K2']]);
    const all = rekey(src, FLOW, 'source', byId, null);
    expect(all).toEqual({ columns: [{ name: 'flow_key' }, { name: 'amount' }], rows: [['K1', '1'], ['K2', '2']] });
    expect(keysOf(all)).toEqual(new Set(['K1', 'K2']));
    expect(rekey(src, FLOW, 'source', byId, new Set(['K2'])).rows).toEqual([['K2', '2']]);
  });

  it('valueTiersOf: worst VALUE_MISMATCH tier per flow key and stage', () => {
    const t = valueTiersOf(
      [
        { type: 'VALUE_MISMATCH', key: { flow_key: 'K1' }, tier: 'EXPECTED' },
        { type: 'VALUE_MISMATCH', key: { flow_key: 'K1' }, tier: 'EXTREME' },
        { type: 'VALUE_MISMATCH', key: { flow_key: 'K1' }, tier: 'REVIEW' },
        { type: 'MISSING_IN_TARGET', key: { flow_key: 'K2' }, tier: 'EXTREME' },
        { type: 'VALUE_MISMATCH', key: null, tier: 'EXTREME' },
      ],
      'created',
    );
    expect(t).toEqual({ K1: { created: 'EXTREME' } });
    expect(valueTiersOf([{ type: 'VALUE_MISMATCH', key: { flow_key: 'K1' }, tier: 'REVIEW' }], 'delivered', t)).toEqual({ K1: { created: 'EXTREME', delivered: 'REVIEW' } });
  });
});
