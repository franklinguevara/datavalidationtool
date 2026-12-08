import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SECRET = 'client-Secret-value-123';
vi.mock('@/lib/env', () => ({
  env: () => ({ ENTRA_TENANT_ID: '11111111-1111-1111-1111-111111111111', ENTRA_CLIENT_ID: '22222222-2222-2222-2222-222222222222', ENTRA_CLIENT_SECRET: SECRET }),
}));

const { getDirectoryUser, getDirectoryUsers, resetGraphToken, searchDirectory, DirectoryError } = await import('./graph');

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  resetGraphToken();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const tokenOk = () => json(200, { access_token: 'tok', expires_in: 3600 });

describe('Graph client (P2 §3.4)', () => {
  it('gets a client-credentials token once and reuses it', async () => {
    fetchMock.mockResolvedValueOnce(tokenOk()).mockImplementation(async () => json(200, { value: [] }));
    await searchDirectory('ann');
    await searchDirectory('bob');
    const tokenCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('login.microsoftonline.com'));
    expect(tokenCalls).toHaveLength(1);
    const body = String(tokenCalls[0][1]!.body);
    expect(body).toContain('grant_type=client_credentials');
    expect(body).toContain('scope=https%3A%2F%2Fgraph.microsoft.com%2F.default');
  });

  it('searches name, mail and UPN with ConsistencyLevel: eventual, top 20, and maps the result', async () => {
    fetchMock.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(
      json(200, { value: [{ id: 'AAAA-1', displayName: 'Ann Lee', mail: null, userPrincipalName: 'ann@contoso.test', jobTitle: 'CFO', department: null, accountEnabled: false }] }),
    );
    const users = await searchDirectory('an"n');
    const [url, init] = fetchMock.mock.calls[1];
    const decoded = decodeURIComponent(String(url));
    expect(decoded).toContain('$search="displayName:ann" OR "mail:ann" OR "userPrincipalName:ann"');
    expect(decoded).toContain('$top=20');
    expect((init!.headers as Record<string, string>).ConsistencyLevel).toBe('eventual');
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(users).toEqual([{ oid: 'aaaa-1', name: 'Ann Lee', email: 'ann@contoso.test', jobTitle: 'CFO', department: null, enabled: false }]);
  });

  it('does not call Graph for fewer than 2 characters', async () => {
    expect(await searchDirectory(' a ')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns null for an unknown user', async () => {
    fetchMock.mockResolvedValueOnce(tokenOk()).mockResolvedValueOnce(json(404, { error: { code: 'Request_ResourceNotFound' } }));
    expect(await getDirectoryUser('x')).toBeNull();
  });

  it('batches 20 users per $batch request; 404 → null, other failures left out', async () => {
    const oids = Array.from({ length: 23 }, (_, i) => `oid-${i}`);
    fetchMock.mockResolvedValueOnce(tokenOk()).mockImplementation(async (_u, init) => {
      const reqs = JSON.parse(String(init!.body)).requests as { id: string; url: string }[];
      return json(200, {
        responses: reqs.map((r) => {
          const oid = r.url.split('/')[2].split('?')[0];
          if (oid === 'oid-1') return { id: r.id, status: 404 };
          if (oid === 'oid-2') return { id: r.id, status: 429 };
          return { id: r.id, status: 200, body: { id: oid, displayName: oid, accountEnabled: true } };
        }),
      });
    });
    const out = await getDirectoryUsers(oids);
    const batchCalls = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/$batch'));
    expect(batchCalls.map(([, i]) => JSON.parse(String(i!.body)).requests.length)).toEqual([20, 3]);
    expect(out.get('oid-1')).toBeNull();
    expect(out.has('oid-2')).toBe(false);
    expect(out.get('oid-22')).toMatchObject({ oid: 'oid-22', enabled: true });
  });

  it('turns token and network failures into a DirectoryError without the client secret', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { error: 'invalid_client', error_description: `bad secret ${SECRET}` }));
    const e1 = await searchDirectory('ann').catch((e) => e);
    expect(e1).toBeInstanceOf(DirectoryError);
    expect(e1.message).toContain('invalid_client');
    expect(e1.message).not.toContain(SECRET);

    fetchMock.mockRejectedValueOnce(new TypeError(`fetch failed ${SECRET}`));
    const e2 = await searchDirectory('ann').catch((e) => e);
    expect(e2).toBeInstanceOf(DirectoryError);
    expect(e2.message).not.toContain(SECRET);
  });
});
