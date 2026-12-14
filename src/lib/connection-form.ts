/**
 * Pure state helpers for the shared ConnectionForm (create + edit, SPEC §11.2–11.3).
 * Form fields are strings; the payload is what `connectionInputSchema` accepts.
 */
import type { ConnectionDto } from '@/lib/projects/dto';
import { connectionInputSchema } from '@/lib/validation/connection';

export type Engine = ConnectionDto['engine'];
export type Role = 'SOURCE' | 'TARGET';

export interface ConnectionFormState {
  label: string;
  engine: Engine;
  connectionType: 'DIRECT' | 'SSH_TUNNEL';
  host: string;
  port: string;
  database: string;
  username: string;
  authMethod: 'PASSWORD' | 'KEY_PAIR' | 'PAT';
  password: string;
  privateKey: string;
  privateKeyPassphrase: string;
  token: string;
  sfAccount: string;
  sfWarehouse: string;
  sfSchema: string;
  sfRole: string;
  sslMode: 'DISABLE' | 'REQUIRE' | 'VERIFY_FULL';
  caCert: string;
  optionsJson: string;
  queryTimeoutSec: string;
  sshHost: string;
  sshPort: string;
  sshUsername: string;
  sshAuthMethod: 'PASSWORD' | 'PRIVATE_KEY';
  sshPassword: string;
  sshPrivateKey: string;
  sshPassphrase: string;
}

/** Which secrets are already stored (edit mode): blank fields keep them. */
export interface SavedSecrets {
  password: boolean;
  privateKey: boolean;
  token: boolean;
  caCert: boolean;
  sshPassword: boolean;
  sshPrivateKey: boolean;
}

export const NO_SAVED_SECRETS: SavedSecrets = {
  password: false,
  privateKey: false,
  token: false,
  caCert: false,
  sshPassword: false,
  sshPrivateKey: false,
};

/** Client copy of the connector defaults (connectors/types.ts is server-side). */
export const ENGINE_DEFAULT_PORTS: Record<Engine, number | null> = {
  POSTGRES: 5432,
  MYSQL: 3306,
  MSSQL: 1433,
  SNOWFLAKE: null,
  ORACLE: 1521,
};

/** `role` null = a workspace connection (D-121): no default label. */
export function emptyConnectionState(role: Role | null): ConnectionFormState {
  return {
    label: role === 'SOURCE' ? 'Source database' : role === 'TARGET' ? 'Target database' : '',
    engine: 'POSTGRES',
    connectionType: 'DIRECT',
    host: '',
    port: '5432',
    database: '',
    username: '',
    authMethod: 'PASSWORD',
    password: '',
    privateKey: '',
    privateKeyPassphrase: '',
    token: '',
    sfAccount: '',
    sfWarehouse: '',
    sfSchema: '',
    sfRole: '',
    sslMode: 'REQUIRE',
    caCert: '',
    optionsJson: '',
    queryTimeoutSec: '300',
    sshHost: '',
    sshPort: '22',
    sshUsername: '',
    sshAuthMethod: 'PRIVATE_KEY',
    sshPassword: '',
    sshPrivateKey: '',
    sshPassphrase: '',
  };
}

export function stateFromDto(c: ConnectionDto): ConnectionFormState {
  return {
    ...emptyConnectionState(c.role),
    label: c.label,
    engine: c.engine,
    connectionType: c.connectionType,
    host: c.host ?? '',
    port: c.port === null ? '' : String(c.port),
    database: c.database,
    username: c.username,
    authMethod: c.authMethod,
    sfAccount: c.sfAccount ?? '',
    sfWarehouse: c.sfWarehouse ?? '',
    sfSchema: c.sfSchema ?? '',
    sfRole: c.sfRole ?? '',
    sslMode: c.sslMode,
    optionsJson: c.options && Object.keys(c.options).length ? JSON.stringify(c.options, null, 2) : '',
    queryTimeoutSec: String(c.queryTimeoutSec),
    sshHost: c.ssh?.host ?? '',
    sshPort: String(c.ssh?.port ?? 22),
    sshUsername: c.ssh?.username ?? '',
    sshAuthMethod: c.ssh?.authMethod ?? 'PRIVATE_KEY',
  };
}

export function savedSecretsFromDto(c: ConnectionDto | null | undefined): SavedSecrets {
  if (!c) return NO_SAVED_SECRETS;
  return {
    password: c.hasPassword,
    privateKey: c.hasPrivateKey,
    token: c.hasToken,
    caCert: c.hasCaCert,
    sshPassword: Boolean(c.ssh?.hasPassword),
    sshPrivateKey: Boolean(c.ssh?.hasPrivateKey),
  };
}

/** Switching engine: refill the port when it was blank or the previous engine's default; fix auth/SSH for Snowflake. */
export function withEngine(s: ConnectionFormState, engine: Engine): ConnectionFormState {
  const prevDefault = ENGINE_DEFAULT_PORTS[s.engine];
  const portUntouched = s.port === '' || s.port === String(prevDefault ?? '');
  const sf = engine === 'SNOWFLAKE';
  return {
    ...s,
    engine,
    port: portUntouched ? String(ENGINE_DEFAULT_PORTS[engine] ?? '') : s.port,
    authMethod: sf ? (s.authMethod === 'PASSWORD' ? 'KEY_PAIR' : s.authMethod) : 'PASSWORD',
    connectionType: sf ? 'DIRECT' : s.connectionType,
  };
}

const orNull = (v: string) => (v.trim() === '' ? null : v);

/** Form state → API payload. Blank secrets are sent as null ("keep the stored value" on edit). */
export function toConnectionPayload(s: ConnectionFormState): Record<string, unknown> {
  let options: unknown = null;
  if (s.optionsJson.trim()) {
    try {
      options = JSON.parse(s.optionsJson);
    } catch {
      options = s.optionsJson; // rejected by validation with a clear message
    }
  }
  const ssh = s.connectionType === 'SSH_TUNNEL' && s.engine !== 'SNOWFLAKE';
  return {
    label: orNull(s.label),
    engine: s.engine,
    connectionType: ssh ? 'SSH_TUNNEL' : 'DIRECT',
    host: orNull(s.host),
    port: s.port.trim() === '' ? null : Number(s.port),
    database: s.database,
    username: s.username,
    authMethod: s.authMethod,
    password: orNull(s.password),
    privateKey: orNull(s.privateKey),
    privateKeyPassphrase: orNull(s.privateKeyPassphrase),
    token: orNull(s.token),
    sfAccount: orNull(s.sfAccount),
    sfWarehouse: orNull(s.sfWarehouse),
    sfSchema: orNull(s.sfSchema),
    sfRole: orNull(s.sfRole),
    sslMode: s.sslMode,
    caCert: orNull(s.caCert),
    options,
    queryTimeoutSec: s.queryTimeoutSec.trim() === '' ? 300 : Number(s.queryTimeoutSec),
    ssh: ssh
      ? {
          host: s.sshHost,
          port: s.sshPort.trim() === '' ? 22 : Number(s.sshPort),
          username: s.sshUsername,
          authMethod: s.sshAuthMethod,
          password: orNull(s.sshPassword),
          privateKey: orNull(s.sshPrivateKey),
          passphrase: orNull(s.sshPassphrase),
        }
      : null,
  };
}

/** Field errors keyed by form field name (`ssh.host` style paths map to `sshHost`). Empty = valid. */
export function validateConnectionForm(s: ConnectionFormState, saved: SavedSecrets = NO_SAVED_SECRETS): Record<string, string> {
  const errors: Record<string, string> = {};
  const add = (field: string, message: string) => {
    errors[field] ??= message;
  };

  if (s.optionsJson.trim()) {
    try {
      const o = JSON.parse(s.optionsJson);
      if (!o || typeof o !== 'object' || Array.isArray(o)) add('optionsJson', 'Engine options must be a JSON object');
    } catch {
      add('optionsJson', 'Engine options must be valid JSON');
    }
  }

  const parsed = connectionInputSchema.safeParse(toConnectionPayload(s));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [head, sub] = issue.path.map(String);
      const field = head === 'ssh' && sub ? `ssh${sub[0].toUpperCase()}${sub.slice(1)}` : head === 'options' ? 'optionsJson' : (head ?? 'form');
      add(field, issue.message);
    }
  }

  // Secrets are required unless one is already stored for this auth method.
  const blank = (v: string) => v.trim() === '';
  if (s.engine === 'SNOWFLAKE') {
    if (s.authMethod === 'KEY_PAIR' && blank(s.privateKey) && !saved.privateKey) add('privateKey', 'Private key is required');
    if (s.authMethod === 'PAT' && blank(s.token) && !saved.token) add('token', 'Token is required');
  } else {
    if (blank(s.password) && !saved.password) add('password', 'Password is required');
    // VERIFY_FULL without a CA cert uses the system trust store, so the cert stays optional.
    if (s.connectionType === 'SSH_TUNNEL') {
      if (s.sshAuthMethod === 'PASSWORD' && blank(s.sshPassword) && !saved.sshPassword) add('sshPassword', 'SSH password is required');
      if (s.sshAuthMethod === 'PRIVATE_KEY' && blank(s.sshPrivateKey) && !saved.sshPrivateKey)
        add('sshPrivateKey', 'SSH private key is required');
    }
  }
  return errors;
}
