import 'server-only';
import { DbError, toDbError } from './errors';
import { MssqlConnector } from './mssql';
import { MysqlConnector } from './mysql';
import { OracleConnector } from './oracle';
import { oracleEnabled } from './oracle-flag';
import { PostgresConnector } from './postgres';
import { SnowflakeConnector } from './snowflake';
import { withSshTunnel } from './ssh-tunnel';
import { DEFAULT_PORTS, type ConnectionConfig, type DbConnector, type TestConnectionResult } from './types';

export * from './types';
export { DbError, sanitize, secretsOf } from './errors';
export { withSshTunnel } from './ssh-tunnel';

export function createConnector(config: ConnectionConfig): DbConnector {
  switch (config.engine) {
    case 'POSTGRES':
      return new PostgresConnector(config);
    case 'MYSQL':
      return new MysqlConnector(config);
    case 'MSSQL':
      return new MssqlConnector(config);
    case 'SNOWFLAKE':
      return new SnowflakeConnector(config);
    case 'ORACLE':
      if (!oracleEnabled()) throw new DbError('The Oracle connector is turned off (DVT_ENABLE_ORACLE=false)', 'oracle disabled');
      return new OracleConnector(config);
  }
}

const usesTunnel = (c: ConnectionConfig) => c.connectionType === 'SSH_TUNNEL' && c.engine !== 'SNOWFLAKE';

/**
 * Opens a connector (through its SSH tunnel when configured), runs `fn`, and always closes the
 * connector and the tunnel (SPEC §6.3, CLAUDE.md hard rules).
 */
export async function withConnector<T>(
  config: ConnectionConfig,
  fn: (c: DbConnector) => Promise<T>,
): Promise<T> {
  const run = async (cfg: ConnectionConfig) => {
    const connector = createConnector(cfg);
    try {
      await connector.connect();
      return await fn(connector);
    } finally {
      await connector.close();
    }
  };
  if (!usesTunnel(config)) return run(config);
  if (!config.ssh)
    throw new DbError('SSH tunnel is selected but SSH settings are missing', 'missing ssh config');
  if (!config.host) throw new DbError('Database host is required', 'missing host');
  const port = config.port ?? DEFAULT_PORTS[config.engine] ?? 0;
  return withSshTunnel(config.ssh, config.host, port, (host, localPort) =>
    run({ ...config, host, port: localPort, tlsServername: config.host ?? undefined }),
  );
}

/** SPEC §6.4: tunnel → connect → test query → server version → close. Never throws. */
export async function testConnection(config: ConnectionConfig): Promise<TestConnectionResult> {
  const start = Date.now();
  try {
    const result = await withConnector(config, (c) => c.testConnection());
    return result.ok ? { ...result, latencyMs: Date.now() - start } : result;
  } catch (e) {
    const err = toDbError(e, config, 'connect');
    return { ok: false, error: err.message, detail: err.detail };
  }
}

export interface OpenConnector {
  connector: DbConnector;
  /** Closes the connector and its tunnel (idempotent). */
  release: () => Promise<void>;
}

/**
 * Opens a connector (and tunnel) and keeps it open until `release()`, for callers that need
 * several connections open at once (SPEC §8.1 opens SOURCE and TARGET in parallel).
 * Cleanup still runs in withConnector's `finally`.
 */
export function openConnector(config: ConnectionConfig): Promise<OpenConnector> {
  return new Promise((resolve, reject) => {
    let releaseSignal!: () => void;
    const released = new Promise<void>((r) => (releaseSignal = r));
    let opened = false;
    const finished = withConnector(config, async (connector) => {
      opened = true;
      resolve({
        connector,
        release: async () => {
          releaseSignal();
          await finished.catch(() => undefined);
        },
      });
      await released;
    });
    finished.catch((e) => {
      if (!opened) reject(e);
    });
  });
}
