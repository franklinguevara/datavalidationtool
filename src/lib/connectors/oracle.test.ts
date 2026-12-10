import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const { oracleConnectString, oracleNumberText, wallClockIso } = await import('./oracle');

describe('Oracle values (SPEC §6.2, D-103)', () => {
  it('number text is plain and exact', () => {
    expect(oracleNumberText('.5')).toBe('0.5');
    expect(oracleNumberText('-.001')).toBe('-0.001');
    expect(oracleNumberText('12345678901234567890.123456789')).toBe('12345678901234567890.123456789');
    expect(oracleNumberText('1.0E+030')).toBe('1000000000000000000000000000000');
    expect(oracleNumberText('-2.5E-3')).toBe('-0.0025');
    expect(oracleNumberText('-0')).toBe('0');
    expect(oracleNumberText('NaN')).toBe('NaN');
    expect(oracleNumberText('Inf')).toBe('Inf');
  });

  it('DATE and TIMESTAMP give back their wall clock from local fields', () => {
    expect(wallClockIso(new Date(2024, 0, 15, 9, 30, 0, 123))).toBe('2024-01-15T09:30:00.123Z');
    expect(wallClockIso(new Date(1, 0, 1))).toMatch(/^1901-01-01T00:00:00\.000Z$/);
  });

  it('connect string: Easy Connect over TCPS unless SSL is off, or the one given in options', () => {
    const c = { engine: 'ORACLE', connectionType: 'DIRECT', host: 'db', port: 1522, database: 'ORCLPDB1', username: 'u', authMethod: 'PASSWORD', queryTimeoutSec: 1 } as const;
    expect(oracleConnectString({ ...c, sslMode: 'DISABLE' })).toBe('tcp://db:1522/ORCLPDB1');
    expect(oracleConnectString({ ...c, sslMode: 'REQUIRE' })).toBe('tcps://db:1522/ORCLPDB1?ssl_server_dn_match=false');
    expect(oracleConnectString({ ...c, sslMode: 'VERIFY_FULL' })).toBe('tcps://db:1522/ORCLPDB1?ssl_server_dn_match=true');
    expect(oracleConnectString({ ...c, sslMode: 'DISABLE', options: { connectString: ' (DESCRIPTION=(ADDRESS=(HOST=x))) ' } })).toBe('(DESCRIPTION=(ADDRESS=(HOST=x)))');
  });
});
