import 'server-only';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';

/**
 * Microsoft Graph with the client-credentials flow and the `User.Read.All` application permission
 * (P2 §3.4, A9). Used by the people picker, member adds and the daily Entra sync. The client secret
 * and tokens never leave this module (not logged, not in errors).
 */

export interface DirectoryUser {
  oid: string;
  name: string;
  email: string | null;
  jobTitle: string | null;
  department: string | null;
  enabled: boolean;
}

/** Graph is not configured or not reachable: the picker shows an error; sign-in is unaffected. */
export class DirectoryError extends Error {
  constructor(
    message: string,
    readonly status = 503,
  ) {
    super(message);
    this.name = 'DirectoryError';
  }
}

const GRAPH = 'https://graph.microsoft.com/v1.0';
const SELECT = 'id,displayName,mail,userPrincipalName,jobTitle,department,accountEnabled';
const TIMEOUT_MS = 10_000;
export const GRAPH_BATCH_SIZE = 20;

export function directoryConfigured(): boolean {
  const e = env();
  return Boolean(e.ENTRA_TENANT_ID && e.ENTRA_CLIENT_ID && e.ENTRA_CLIENT_SECRET);
}

let token: { value: string; expiresAt: number } | null = null;

/** For tests: forget the cached token. */
export function resetGraphToken(): void {
  token = null;
}

async function getToken(): Promise<string> {
  if (token && token.expiresAt - 60_000 > Date.now()) return token.value;
  if (!directoryConfigured()) throw new DirectoryError('The Entra directory is not configured (ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET)');
  const e = env();
  let res: Response;
  try {
    res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(e.ENTRA_TENANT_ID!)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: e.ENTRA_CLIENT_ID!,
        client_secret: e.ENTRA_CLIENT_SECRET!,
        scope: 'https://graph.microsoft.com/.default',
        grant_type: 'client_credentials',
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    logger.warn({ err: (err as Error).name }, 'graph token request failed');
    throw new DirectoryError('Could not reach Microsoft Entra ID');
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    logger.warn({ status: res.status, error: body.error }, 'graph token request rejected');
    throw new DirectoryError(`Microsoft Entra ID refused the app credentials (${body.error ?? res.status})`);
  }
  const body = (await res.json()) as { access_token: string; expires_in: number };
  token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return token.value;
}

async function graph(path: string, init: RequestInit = {}): Promise<Response> {
  const t = await getToken();
  try {
    return await fetch(`${GRAPH}${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${t}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    logger.warn({ err: (err as Error).name, path: path.split('?')[0] }, 'graph request failed');
    throw new DirectoryError('Could not reach Microsoft Graph');
  }
}

interface GraphUser {
  id: string;
  displayName?: string | null;
  mail?: string | null;
  userPrincipalName?: string | null;
  jobTitle?: string | null;
  department?: string | null;
  accountEnabled?: boolean | null;
}

const toUser = (u: GraphUser): DirectoryUser => ({
  oid: u.id.toLowerCase(),
  name: u.displayName || u.userPrincipalName || u.id,
  email: u.mail || u.userPrincipalName || null,
  jobTitle: u.jobTitle ?? null,
  department: u.department ?? null,
  enabled: u.accountEnabled !== false,
});

/** People picker search (min 2 characters, top 20). Quotes and backslashes are dropped from the term. */
export async function searchDirectory(q: string): Promise<DirectoryUser[]> {
  const term = q.replace(/["\\]/g, '').trim();
  if (term.length < 2) return [];
  const search = `"displayName:${term}" OR "mail:${term}" OR "userPrincipalName:${term}"`;
  const res = await graph(`/users?$search=${encodeURIComponent(search)}&$select=${SELECT}&$top=20`, { headers: { ConsistencyLevel: 'eventual' } });
  if (!res.ok) {
    logger.warn({ status: res.status }, 'graph user search failed');
    throw new DirectoryError('The directory search failed');
  }
  const body = (await res.json()) as { value: GraphUser[] };
  return body.value.map(toUser);
}

/** One user by object ID; null when Entra does not know it. */
export async function getDirectoryUser(oid: string): Promise<DirectoryUser | null> {
  const res = await graph(`/users/${encodeURIComponent(oid)}?$select=${SELECT}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new DirectoryError('The directory lookup failed');
  return toUser((await res.json()) as GraphUser);
}

/**
 * Users by object ID through Graph `$batch` (20 per request). Result: oid → user, or null when the
 * user no longer exists (404). Oids whose lookup failed for another reason are left out.
 */
export async function getDirectoryUsers(oids: readonly string[]): Promise<Map<string, DirectoryUser | null>> {
  const out = new Map<string, DirectoryUser | null>();
  for (let i = 0; i < oids.length; i += GRAPH_BATCH_SIZE) {
    const chunk = oids.slice(i, i + GRAPH_BATCH_SIZE);
    const res = await graph('/$batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests: chunk.map((oid, n) => ({ id: String(n), method: 'GET', url: `/users/${oid}?$select=${SELECT}` })) }),
    });
    if (!res.ok) throw new DirectoryError('The directory batch request failed');
    const body = (await res.json()) as { responses: { id: string; status: number; body?: GraphUser }[] };
    for (const r of body.responses) {
      const oid = chunk[Number(r.id)];
      if (oid === undefined) continue;
      if (r.status === 404) out.set(oid, null);
      else if (r.status >= 200 && r.status < 300 && r.body) out.set(oid, toUser(r.body));
    }
  }
  return out;
}

/** Status page: can DVT get a Graph token? */
export async function checkDirectory(): Promise<{ ok: boolean; message: string }> {
  if (!directoryConfigured()) return { ok: false, message: 'Not configured' };
  try {
    resetGraphToken();
    await getToken();
    return { ok: true, message: 'Graph token obtained' };
  } catch (err) {
    return { ok: false, message: err instanceof DirectoryError ? err.message : 'Unexpected error' };
  }
}
