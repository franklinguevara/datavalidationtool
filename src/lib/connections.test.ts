import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { encrypt } from './crypto';
import { toConnectionConfig } from './connections';
import { connectionInputSchema } from './validation/connection';

beforeAll(() => {
  process.env.DVT_ENCRYPTION_KEY = randomBytes(32).toString('base64');
});

const pg = (o: Record<string, unknown> = {}) =>
  connectionInputSchema.parse({ engine: 'POSTGRES', host: 'db', database: 'd', username: 'u', ...o });

describe('connectionInputSchema', () => {
  it('applies defaults', () => {
    expect(pg()).toMatchObject({
      connectionType: 'DIRECT',
      authMethod: 'PASSWORD',
      sslMode: 'REQUIRE',
      queryTimeoutSec: 300,
    });
  });

  it.each([
    [{ engine: 'POSTGRES', database: 'd', username: 'u' }, 'host'],
    [{ engine: 'POSTGRES', host: 'h', database: 'd', username: 'u', authMethod: 'PAT' }, 'authMethod'],
    [{ engine: 'POSTGRES', host: 'h', database: 'd', username: 'u', connectionType: 'SSH_TUNNEL' }, 'ssh'],
    [{ engine: 'SNOWFLAKE', database: 'd', username: 'u', authMethod: 'KEY_PAIR' }, 'sfAccount'],
    [
      {
        engine: 'SNOWFLAKE',
        sfAccount: 'a b',
        sfWarehouse: 'w',
        sfRole: 'r',
        database: 'd',
        username: 'u',
        authMethod: 'KEY_PAIR',
      },
      'sfAccount',
    ],
    [
      { engine: 'SNOWFLAKE', sfAccount: 'a', sfWarehouse: 'w', sfRole: 'r', database: 'd', username: 'u' },
      'authMethod',
    ],
    [
      { engine: 'SNOWFLAKE', sfAccount: 'a', sfRole: 'r', database: 'd', username: 'u', authMethod: 'PAT' },
      'sfWarehouse',
    ],
    [
      { engine: 'POSTGRES', host: 'h', database: 'd', username: 'u', privateKey: 'x'.repeat(16 * 1024 + 1) },
      'privateKey',
    ],
    [{ engine: 'POSTGRES', host: 'h', database: 'd', username: 'u', port: 70000 }, 'port'],
  ])('rejects %j (%s)', (input, path) => {
    const r = connectionInputSchema.safeParse(input);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.map((i) => i.path.join('.'))).toContain(path);
  });
});

describe('toConnectionConfig', () => {
  it('fills the default port and drops secrets of other auth methods', () => {
    const c = toConnectionConfig(pg({ password: 'p', token: 'ignored' }));
    expect(c).toMatchObject({ port: 5432, password: 'p', token: null, ssh: null });
  });

  it('uses stored secrets when the input leaves them blank, and provided ones otherwise', () => {
    const stored = {
      passwordEnc: encrypt('stored-pw'),
      sshPrivateKeyEnc: encrypt('stored-key'),
      sshPassphraseEnc: encrypt('stored-pass'),
    };
    const input = pg({
      password: '',
      connectionType: 'SSH_TUNNEL',
      ssh: { host: 'b', username: 'x', authMethod: 'PRIVATE_KEY', privateKey: null, passphrase: 'new-pass' },
    });
    const c = toConnectionConfig(input, stored);
    expect(c.password).toBe('stored-pw');
    expect(c.ssh).toEqual({
      host: 'b',
      port: 22,
      username: 'x',
      authMethod: 'PRIVATE_KEY',
      password: null,
      privateKey: 'stored-key',
      passphrase: 'new-pass',
    });
    expect(toConnectionConfig(pg({ password: 'typed' }), stored).password).toBe('typed');
  });

  it('builds a Snowflake config without host, port or SSH', () => {
    const c = toConnectionConfig(
      connectionInputSchema.parse({
        engine: 'SNOWFLAKE',
        sfAccount: 'org-acct',
        sfWarehouse: 'WH',
        sfRole: 'R',
        database: 'DB',
        username: 'SVC',
        authMethod: 'PAT',
        token: 't',
        host: 'ignored',
      }),
    );
    expect(c).toMatchObject({
      host: null,
      port: null,
      connectionType: 'DIRECT',
      token: 't',
      privateKey: null,
      ssh: null,
    });
  });

  it('only passes the CA certificate for VERIFY_FULL', () => {
    expect(toConnectionConfig(pg({ caCert: 'CA' })).caCert).toBeNull();
    expect(toConnectionConfig(pg({ sslMode: 'VERIFY_FULL', caCert: 'CA' })).caCert).toBe('CA');
  });
});
