import 'server-only';
import net from 'node:net';
import { Client, type ConnectConfig } from 'ssh2';
import { DbError, friendlyMessage, sanitize } from './errors';
import type { SshConfig } from './types';

const sshSecrets = (s: SshConfig) =>
  [s.password, s.privateKey, s.passphrase].filter((x): x is string => typeof x === 'string' && x.length > 0);

function sshError(e: unknown, ssh: SshConfig): DbError {
  if (e instanceof DbError) return e;
  const detail = sanitize(e instanceof Error ? e.message : String(e), sshSecrets(ssh));
  return new DbError(friendlyMessage(e, null, 'ssh') ?? `SSH tunnel failed: ${detail}`, detail);
}

/**
 * SPEC §6.3: open an SSH connection to the bastion, forward a random local port on 127.0.0.1 to
 * dbHost:dbPort (as seen from the bastion), run `fn`, and always close everything.
 */
export async function withSshTunnel<T>(
  ssh: SshConfig,
  dbHost: string,
  dbPort: number,
  fn: (host: string, port: number) => Promise<T>,
): Promise<T> {
  const client = new Client();
  let forwardError: unknown = null;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => sock.destroy());
    client.forwardOut('127.0.0.1', sock.remotePort ?? 0, dbHost, dbPort, (err, stream) => {
      if (err) {
        forwardError = err;
        sock.destroy();
        return;
      }
      stream.on('error', () => sock.destroy());
      sock.pipe(stream).pipe(sock);
    });
  });

  let setupDone = false;
  try {
    const cfg: ConnectConfig = {
      host: ssh.host,
      port: ssh.port || 22,
      username: ssh.username,
      readyTimeout: 20_000,
      keepaliveInterval: 10_000,
      keepaliveCountMax: 3,
    };
    if (ssh.authMethod === 'PASSWORD') cfg.password = ssh.password ?? undefined;
    else {
      cfg.privateKey = ssh.privateKey ?? undefined;
      cfg.passphrase = ssh.passphrase ?? undefined;
    }
    await new Promise<void>((resolve, reject) => {
      client.once('ready', () => resolve());
      client.once('error', reject);
      try {
        client.connect(cfg);
      } catch (e) {
        reject(e); // e.g. unparsable private key
      }
    });
    client.on('error', () => undefined);

    const port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
    });

    setupDone = true;
    try {
      return await fn('127.0.0.1', port);
    } catch (e) {
      // A DB error caused by a failed forward is really an SSH problem: report that instead.
      if (forwardError) throw sshError(forwardError, ssh);
      throw e;
    }
  } catch (e) {
    if (setupDone || e instanceof DbError) throw e;
    throw sshError(e, ssh);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    client.end();
  }
}
