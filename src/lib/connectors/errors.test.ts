import { describe, expect, it } from 'vitest';
import { DbError, friendlyMessage, sanitize, secretsOf, toDbError } from './errors';
import type { ConnectionConfig } from './types';

const cfg: ConnectionConfig = {
  engine: 'POSTGRES',
  connectionType: 'SSH_TUNNEL',
  host: 'db',
  port: 5432,
  database: 'd',
  username: 'u',
  authMethod: 'PASSWORD',
  password: 'Db-Secret-pw!',
  sslMode: 'DISABLE',
  queryTimeoutSec: 30,
  ssh: { host: 'b', port: 22, username: 'x', authMethod: 'PASSWORD', password: 'Ssh-Secret-pw' },
};

const err = (message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), extra);

describe('sanitize', () => {
  it('masks every secret, each long line of multi-line keys, and URL credentials', () => {
    const key = '-----BEGIN KEY-----\nAAAABBBBCCCCDDDD\nEEEEFFFFGGGG\n-----END KEY-----';
    const out = sanitize(
      `pw=Db-Secret-pw! line=EEEEFFFFGGGG url=postgres://bob:hunter2@host/db ssh=Ssh-Secret-pw`,
      [...secretsOf(cfg), key],
    );
    expect(out).toBe('pw=*** line=*** url=postgres://***@host/db ssh=***');
  });

  it('collects all secret fields of a config', () => {
    expect(secretsOf(cfg)).toEqual(['Db-Secret-pw!', 'Ssh-Secret-pw']);
  });
});

describe('friendlyMessage', () => {
  it.each([
    [err('getaddrinfo ENOTFOUND x', { code: 'ENOTFOUND' }), 'connect', /Host not found/],
    [err('connect ECONNREFUSED 127.0.0.1:1', { code: 'ECONNREFUSED' }), 'connect', /Connection refused/],
    [
      err('password authentication failed for user "u"', { code: '28P01' }),
      'connect',
      /Authentication failed/,
    ],
    [
      err("Access denied for user 'u'", { code: 'ER_ACCESS_DENIED_ERROR' }),
      'connect',
      /Authentication failed/,
    ],
    [err("Login failed for user 'u'.", { code: 'ELOGIN' }), 'connect', /Authentication failed/],
    [err('The server does not support SSL connections'), 'connect', /TLS\/SSL/],
    [err('self-signed certificate', { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), 'connect', /TLS\/SSL/],
    [err('needs caching_sha2_password key'), 'connect', /SSL mode to Require/],
    [err('database "nope" does not exist', { code: '3D000' }), 'connect', /Database not found/],
    [err('connect ETIMEDOUT', { code: 'ETIMEDOUT' }), 'connect', /Connection timed out/],
    [err('canceling statement due to statement timeout', { code: '57014' }), 'query', /Query timed out/],
  ] as const)('%s', (e, phase, re) => {
    expect(friendlyMessage(e, 'POSTGRES', phase)).toMatch(re);
  });

  it.each([
    [err('IP 1.2.3.4 is not allowed to access Snowflake.', { code: '390432' }), /network policy/],
    [err('JWT token is invalid.', { code: '390144' }), /rejected the key pair/],
    [err('Programmatic access token is invalid.'), /programmatic access token/],
    [err('Incorrect username or password was specified.', { code: '390100' }), /authentication failed/],
    [err('No active warehouse selected in the current session.'), /warehouse/],
    [err("Warehouse 'X' does not exist or not authorized."), /warehouse/],
    [err("Role 'R' specified in the connect string does not exist or not authorized."), /role/],
    [err('getaddrinfo ENOTFOUND bad.snowflakecomputing.com', { code: 'ENOTFOUND' }), /account identifier/],
    [
      err('Request to Snowflake failed.', { code: 401002, response: { status: 404 } }),
      /Invalid Snowflake account/,
    ],
    [err('Network error.', { code: 401001 }), /Could not reach Snowflake/],
  ] as const)('Snowflake: %s', (e, re) => {
    expect(friendlyMessage(e, 'SNOWFLAKE', 'connect')).toMatch(re);
  });

  it.each([
    [
      err('All configured authentication methods failed', { level: 'client-authentication' }),
      /SSH authentication failed/,
    ],
    [err('Timed out while waiting for handshake', { level: 'client-timeout' }), /SSH connection timed out/],
    [err('Cannot parse privateKey: Unsupported key format'), /private key could not be read/],
    [err('(SSH) Channel open failure: Connection refused'), /could not reach the database/],
  ] as const)('SSH: %s', (e, re) => {
    expect(friendlyMessage(e, null, 'ssh')).toMatch(re);
  });

  it('returns null for unknown errors', () => {
    expect(friendlyMessage(err('something odd'), 'POSTGRES', 'connect')).toBeNull();
  });
});

describe('toDbError', () => {
  it('keeps the database message for query errors, sanitized', () => {
    const e = toDbError(err('relation "x" does not exist near Db-Secret-pw!'), cfg, 'query');
    expect(e).toBeInstanceOf(DbError);
    expect(e.message).toBe('relation "x" does not exist near ***');
  });

  it('uses the friendly message for connection errors and keeps the sanitized detail', () => {
    const e = toDbError(
      err('password authentication failed (pw Db-Secret-pw!)', { code: '28P01' }),
      cfg,
      'connect',
    );
    expect(e.message).toMatch(/Authentication failed/);
    expect(e.detail).toBe('password authentication failed (pw ***)');
    expect(e.code).toBe('28P01');
  });

  it('includes nested driver errors in the detail', () => {
    const e = toDbError(
      err('Failed to connect', { code: 'ESOCKET', originalError: err('connect ECONNREFUSED') }),
      cfg,
      'connect',
    );
    expect(e.message).toMatch(/Connection refused/);
    expect(e.detail).toContain('ECONNREFUSED');
  });

  it('falls back to a generic message and passes DbErrors through', () => {
    expect(toDbError(err('weird'), cfg, 'connect').message).toBe('Connection failed: weird');
    expect(toDbError(err('weird'), cfg, 'ssh').message).toBe('SSH tunnel failed: weird');
    const d = new DbError('x', 'y');
    expect(toDbError(d, cfg, 'query')).toBe(d);
  });
});

describe('Oracle errors (D-103)', () => {
  const ora = (message: string) => Object.assign(new Error(message), { code: message.slice(0, 9), errorNum: Number(message.slice(4, 9)) });
  it('maps the common connect failures', () => {
    expect(friendlyMessage(ora('ORA-01017: invalid credential or not authorized; logon denied'), 'ORACLE', 'connect')).toMatch(/Authentication failed/);
    expect(friendlyMessage(ora('ORA-12514: Cannot connect to database. Service FOO is not registered with the listener'), 'ORACLE', 'connect')).toMatch(/service name/);
    expect(friendlyMessage(ora('ORA-28000: The account is locked.'), 'ORACLE', 'connect')).toMatch(/locked/);
    expect(friendlyMessage(ora('ORA-28001: the password has expired'), 'ORACLE', 'connect')).toMatch(/expired/);
  });
});
