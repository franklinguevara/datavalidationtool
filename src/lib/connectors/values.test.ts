import { describe, expect, it } from 'vitest';
import {
  bytesToHex,
  dateToIsoDate,
  jsonToCanonical,
  numberToString,
  timestampTextToIso,
  toPlain,
} from './values';
import { createConnector } from './index';
import type { ConnectionConfig } from './types';

describe('value conversion helpers', () => {
  it('converts numbers without exponent notation or float noise', () => {
    expect(numberToString(10.5)).toBe('10.5');
    expect(numberToString(-0)).toBe('0');
    expect(numberToString(1e21)).toBe('1000000000000000000000');
    expect(numberToString(1e-7)).toBe('0.0000001');
    expect(numberToString(0.1 + 0.2)).toBe('0.30000000000000004');
  });

  it('converts timestamps, dates, binary and JSON', () => {
    expect(timestampTextToIso('2025-06-03 23:59:59.999')).toBe('2025-06-03T23:59:59.999Z');
    expect(timestampTextToIso('infinity')).toBe('infinity');
    expect(dateToIsoDate(new Date('2026-01-02T00:00:00Z'))).toBe('2026-01-02');
    expect(bytesToHex(new Uint8Array([0, 255, 16]))).toBe('00ff10');
    expect(jsonToCanonical('{"b":[1,{"d":1,"c":2}],"a":null}')).toBe('{"a":null,"b":[1,{"c":2,"d":1}]}');
    expect(jsonToCanonical('not json')).toBe('not json');
    expect(jsonToCanonical({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });

  it('toPlain handles every JS type', () => {
    expect(toPlain(undefined)).toBeNull();
    expect(toPlain(true)).toBe(true);
    expect(toPlain(Number.NaN)).toBe('NaN');
    expect(toPlain(BigInt(5))).toBe('5');
    expect(toPlain(new Date('2026-01-01T00:00:00Z'))).toBe('2026-01-01T00:00:00.000Z');
    expect(toPlain(new Date('nope'))).toBeNull();
    expect(toPlain(Buffer.from([1]))).toBe('01');
    expect(toPlain({ z: 1, a: 1 })).toBe('{"a":1,"z":1}');
  });
});

describe('createConnector', () => {
  const base = {
    connectionType: 'DIRECT',
    database: 'd',
    username: 'u',
    authMethod: 'PASSWORD',
    sslMode: 'DISABLE',
    queryTimeoutSec: 1,
  } as const;
  it.each(['POSTGRES', 'MYSQL', 'MSSQL', 'SNOWFLAKE'] as const)('creates a %s connector', (engine) => {
    const c = createConnector({ ...base, engine } as ConnectionConfig);
    expect(typeof c.query).toBe('function');
  });

  it('refuses Oracle unless enabled, and reports it as not implemented when enabled', async () => {
    expect(() => createConnector({ ...base, engine: 'ORACLE' })).toThrow(/not enabled/);
    process.env.DVT_ENABLE_ORACLE = 'true';
    try {
      const c = createConnector({ ...base, engine: 'ORACLE' });
      await expect(c.connect()).rejects.toThrow(/not implemented/);
      await expect(c.close()).resolves.toBeUndefined();
    } finally {
      delete process.env.DVT_ENABLE_ORACLE;
    }
  });
});
