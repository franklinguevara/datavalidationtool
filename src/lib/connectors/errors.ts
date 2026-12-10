import type { ConnectionConfig, DbEngine } from './types';

const MASK = '***';

/** Every secret of a connection (and its SSH tunnel), for scrubbing error text (SPEC §9.3). */
export function secretsOf(config: ConnectionConfig): string[] {
  return [
    config.password,
    config.privateKey,
    config.privateKeyPassphrase,
    config.token,
    config.caCert,
    config.ssh?.password,
    config.ssh?.privateKey,
    config.ssh?.passphrase,
  ].filter((s): s is string => typeof s === 'string' && s.length > 0);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Removes secrets (whole values and, for multi-line keys, each long line) and URL credentials. */
export function sanitize(text: string, secrets: string[]): string {
  let out = text;
  const parts = new Set<string>();
  for (const s of secrets) {
    parts.add(s);
    parts.add(s.trim());
    if (s.includes('\n')) {
      for (const line of s.split(/\r?\n/)) if (line.trim().length >= 8) parts.add(line.trim());
    }
  }
  // Longest first so a whole key is masked before its lines.
  for (const p of [...parts].sort((a, b) => b.length - a.length)) {
    if (p.length < 3) continue;
    out = out.replace(new RegExp(escapeRe(p), 'g'), MASK);
  }
  return out.replace(/(\w+:\/\/)[^/\s:@]+:[^@\s]+@/g, `$1${MASK}@`);
}

/** Error raised by connectors/tunnels. `message` is safe to store and show; `detail` is the sanitized raw text. */
export class DbError extends Error {
  constructor(
    message: string,
    readonly detail: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'DbError';
  }
}

interface ErrLike {
  message?: string;
  code?: string | number;
  errno?: number;
  level?: string;
  originalError?: unknown;
  cause?: unknown;
}

function rawText(err: unknown): string {
  if (err instanceof Error || (err && typeof err === 'object')) {
    const e = err as ErrLike;
    const inner = e.originalError ?? e.cause;
    const own = e.message ?? String(err);
    if (inner && inner !== err) {
      const innerText = rawText(inner);
      if (innerText && !own.includes(innerText)) return `${own}: ${innerText}`;
    }
    return own;
  }
  return String(err);
}

function codes(err: unknown): string[] {
  const out: string[] = [];
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur && typeof cur === 'object'; i++) {
    const e = cur as ErrLike;
    if (e.code !== undefined) out.push(String(e.code));
    if (e.errno !== undefined) out.push(String(e.errno));
    cur = e.originalError ?? e.cause;
  }
  return out;
}

/** Maps a driver/network error to a short, friendly message (SPEC §6.4), or null if unknown. */
export function friendlyMessage(
  err: unknown,
  engine: DbEngine | null,
  phase: 'ssh' | 'connect' | 'query',
): string | null {
  const text = rawText(err);
  const c = codes(err);
  const has = (...xs: string[]) => xs.some((x) => c.includes(x));
  const matches = (re: RegExp) => re.test(text);

  if (phase === 'ssh') {
    const level = (err as ErrLike)?.level;
    if (level === 'client-authentication' || matches(/authentication methods failed/i)) {
      return 'SSH authentication failed: check the SSH username and key/password';
    }
    if (level === 'client-timeout' || matches(/timed out while waiting for handshake/i)) {
      return 'SSH connection timed out: check the bastion host, port and firewall';
    }
    if (matches(/Cannot parse privateKey|Encrypted private OpenSSH key detected|bad passphrase/i)) {
      return 'SSH private key could not be read: check the key format and passphrase';
    }
    if (matches(/forward|Connection refused \(administratively prohibited\)|Channel open failure/i)) {
      return 'SSH tunnel could not reach the database from the bastion: check the database host/port and that TCP forwarding is allowed';
    }
  }

  if (engine === 'SNOWFLAKE') {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (has('401002') && (status === 404 || status === 403)) {
      return 'Invalid Snowflake account identifier (use orgname-accountname)';
    }
    if (has('401001')) {
      return 'Could not reach Snowflake: check the account identifier and outbound HTTPS (443) / proxy settings';
    }
    if (has('390432') || matches(/IP .* is not allowed to access Snowflake/i)) {
      return 'Blocked by a Snowflake network policy: allow-list the DVT egress IP';
    }
    if (has('390144') || matches(/JWT token is invalid/i)) {
      return 'Snowflake rejected the key pair: check the user name and that the public key is set on the user (RSA_PUBLIC_KEY)';
    }
    if (matches(/programmatic access token/i) && matches(/invalid|expired/i)) {
      return 'Snowflake rejected the programmatic access token (invalid or expired)';
    }
    if (has('390100') || matches(/Incorrect username or password/i)) {
      return 'Snowflake authentication failed: check the user name and credentials';
    }
    if (matches(/warehouse/i) && matches(/does not exist|not authorized|No active warehouse/i)) {
      return 'Snowflake warehouse not found or not authorized for this role';
    }
    if (matches(/role/i) && matches(/does not exist|not authorized/i)) {
      return 'Snowflake role not found or not granted to this user';
    }
    if (
      has('ENOTFOUND') ||
      matches(
        /snowflakecomputing\.com.*(ENOTFOUND|getaddrinfo)|Invalid account|account.*(not found|does not exist)/i,
      )
    ) {
      return 'Invalid Snowflake account identifier (use orgname-accountname)';
    }
    if (matches(/private key|privateKey|PEM|decrypt/i) && phase === 'connect') {
      return 'Snowflake private key could not be read: provide a PKCS#8 PEM key and the right passphrase';
    }
  }

  if (matches(/caching_sha2_password/i)) {
    return 'This MySQL user authenticates with caching_sha2_password, which needs TLS: set SSL mode to Require';
  }
  if (has('ENOTFOUND', 'EAI_AGAIN') || matches(/getaddrinfo (ENOTFOUND|EAI_AGAIN)/)) {
    return 'Host not found (DNS lookup failed): check the host name';
  }
  if (has('ECONNREFUSED') || matches(/ECONNREFUSED/)) {
    return 'Connection refused: check the host, port and that the database accepts connections';
  }
  if (has('EHOSTUNREACH', 'ENETUNREACH')) return 'Host unreachable: check network routes and security groups';
  if (
    has('28P01', '28000', 'ER_ACCESS_DENIED_ERROR', '1045', 'ELOGIN', 'ORA-01017') ||
    matches(/password authentication failed|Access denied for user|Login failed for user|ORA-01017/i)
  ) {
    return 'Authentication failed: check the user name and password';
  }
  if (
    has('3D000', 'ER_BAD_DB_ERROR', '1049') ||
    matches(/database ".*" does not exist|Unknown database|Cannot open database/i)
  ) {
    return 'Database not found or not accessible for this user';
  }
  if (matches(/ORA-12514|NJS-518|ORA-12505|service .* is not registered/i)) {
    return 'Oracle service name not found on this listener: check the service name (not the SID)';
  }
  if (matches(/ORA-28000/)) return 'This Oracle account is locked';
  if (matches(/ORA-28001/)) return 'The password of this Oracle account has expired';
  if (
    has(
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'CERT_HAS_EXPIRED',
      'EPROTO',
    ) ||
    matches(/does not support SSL|SSL connection|certificate|TLS|ssl/i)
  ) {
    return 'TLS/SSL error: check the SSL mode and CA certificate';
  }
  if (
    has('ETIMEDOUT', 'ETIMEOUT', 'PROTOCOL_SEQUENCE_TIMEOUT', '57014') ||
    matches(
      /timeout|timed out|canceling statement due to statement timeout|maximum statement execution time exceeded/i,
    )
  ) {
    return phase === 'query'
      ? 'Query timed out'
      : 'Connection timed out: check host, port and firewall rules';
  }
  return null;
}

/**
 * Wraps any error as a sanitized DbError. Connection/SSH errors get the friendly message;
 * query errors keep the database's own message (useful for fixing the SQL), sanitized.
 */
export function toDbError(
  err: unknown,
  config: ConnectionConfig,
  phase: 'ssh' | 'connect' | 'query',
): DbError {
  if (err instanceof DbError) return err;
  const secrets = secretsOf(config);
  const detail = sanitize(rawText(err), secrets);
  const friendly = friendlyMessage(err, config.engine, phase);
  const code = codes(err)[0];
  if (phase === 'query') {
    const msg = friendly === 'Query timed out' ? `Query timed out: ${detail}` : detail;
    return new DbError(msg, detail, code);
  }
  return new DbError(
    friendly ?? (phase === 'ssh' ? `SSH tunnel failed: ${detail}` : `Connection failed: ${detail}`),
    detail,
    code,
  );
}
