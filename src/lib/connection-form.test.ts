import { describe, expect, it } from 'vitest';
import {
  emptyConnectionState,
  NO_SAVED_SECRETS,
  stateFromDto,
  toConnectionPayload,
  validateConnectionForm,
  withEngine,
  type ConnectionFormState,
} from './connection-form';
import type { ConnectionDto } from './projects/dto';
import { connectionInputSchema } from './validation/connection';

const pg = (): ConnectionFormState => ({
  ...emptyConnectionState('SOURCE'),
  host: 'db.local',
  database: 'app',
  username: 'reader',
  password: 'pw',
});

describe('connection form state', () => {
  it('a filled Postgres form validates and produces a schema-valid payload', () => {
    expect(validateConnectionForm(pg())).toEqual({});
    const parsed = connectionInputSchema.parse(toConnectionPayload(pg()));
    expect(parsed).toMatchObject({ engine: 'POSTGRES', port: 5432, password: 'pw', ssh: null, connectionType: 'DIRECT' });
  });

  it('blank secrets are sent as null and are required only when nothing is saved', () => {
    const s = { ...pg(), password: '' };
    expect(toConnectionPayload(s).password).toBeNull();
    expect(validateConnectionForm(s, NO_SAVED_SECRETS).password).toMatch(/required/);
    expect(validateConnectionForm(s, { ...NO_SAVED_SECRETS, password: true })).toEqual({});
  });

  it('switching engine refills an untouched port and keeps a custom one', () => {
    expect(withEngine(pg(), 'MYSQL').port).toBe('3306');
    expect(withEngine({ ...pg(), port: '6543' }, 'MYSQL').port).toBe('6543');
  });

  it('switching to Snowflake moves to key-pair auth, direct connection and no port', () => {
    const s = withEngine({ ...pg(), connectionType: 'SSH_TUNNEL' }, 'SNOWFLAKE');
    expect(s).toMatchObject({ authMethod: 'KEY_PAIR', connectionType: 'DIRECT', port: '' });
    const errors = validateConnectionForm({ ...s, password: '' });
    expect(errors.sfAccount).toBeDefined();
    expect(errors.privateKey).toMatch(/required/);
    expect(errors.password).toBeUndefined();
  });

  it('maps nested ssh errors to flat field names', () => {
    const errors = validateConnectionForm({ ...pg(), connectionType: 'SSH_TUNNEL' });
    expect(errors.sshHost).toBeDefined();
    expect(errors.sshPrivateKey).toMatch(/required/);
  });

  it('rejects non-object engine options', () => {
    expect(validateConnectionForm({ ...pg(), optionsJson: '[1]' }).optionsJson).toMatch(/object/);
    expect(validateConnectionForm({ ...pg(), optionsJson: '{bad' }).optionsJson).toMatch(/valid JSON/);
    expect(toConnectionPayload({ ...pg(), optionsJson: '{"a":1}' }).options).toEqual({ a: 1 });
  });

  it('a DTO round-trips into a form without any secret values', () => {
    const dto = {
      id: 'c1',
      role: 'TARGET',
      label: 'Target',
      engine: 'MYSQL',
      connectionType: 'SSH_TUNNEL',
      host: 'mysql',
      port: 3306,
      database: 'shop',
      username: 'ro',
      authMethod: 'PASSWORD',
      hasPassword: true,
      hasPrivateKey: false,
      hasPrivateKeyPassphrase: false,
      hasToken: false,
      sfAccount: null,
      sfWarehouse: null,
      sfSchema: null,
      sfRole: null,
      sslMode: 'REQUIRE',
      hasCaCert: false,
      options: null,
      queryTimeoutSec: 120,
      ssh: { host: 'bastion', port: 2222, username: 'tunnel', authMethod: 'PRIVATE_KEY', hasPassword: false, hasPrivateKey: true, hasPassphrase: false },
      sqlFileName: null,
      usesSourceFile: true,
      sqlUploadedAt: null,
      lastTestedAt: null,
      lastTestOk: null,
      lastTestMessage: null,
      name: 'Target',
      maxConcurrentQueries: 3,
    } satisfies ConnectionDto;
    const s = stateFromDto(dto);
    expect(s).toMatchObject({ engine: 'MYSQL', port: '3306', sshHost: 'bastion', sshPort: '2222', queryTimeoutSec: '120', password: '', sshPrivateKey: '' });
    expect(validateConnectionForm(s, { ...NO_SAVED_SECRETS, password: true, sshPrivateKey: true })).toEqual({});
  });
});
