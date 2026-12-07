import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  testConnection: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ prisma: { connection: { findUnique: mocks.findUnique } } }));
vi.mock('@/lib/connectors', () => ({ testConnection: mocks.testConnection }));

process.env.DVT_ENCRYPTION_KEY = randomBytes(32).toString('base64');
const { POST } = await import('./route');
const { encrypt } = await import('@/lib/crypto');

const req = (body: unknown) =>
  new Request('http://localhost/api/connections/test', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });

const connection = {
  engine: 'POSTGRES',
  host: 'db',
  database: 'd',
  username: 'u',
  password: 'Typed-Secret-1',
};

beforeEach(() => {
  mocks.findUnique.mockReset();
  mocks.testConnection
    .mockReset()
    .mockResolvedValue({ ok: true, serverVersion: 'PostgreSQL 16', latencyMs: 5 });
});

describe('POST /api/connections/test', () => {
  it('tests an unsaved connection and returns the result', async () => {
    const res = await POST(req({ connection }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, serverVersion: 'PostgreSQL 16', latencyMs: 5 });
    expect(mocks.testConnection.mock.calls[0][0]).toMatchObject({
      host: 'db',
      port: 5432,
      password: 'Typed-Secret-1',
    });
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });

  it('uses the stored secret of a saved connection when the field is blank', async () => {
    mocks.findUnique.mockResolvedValue({ passwordEnc: encrypt('Stored-Secret-2') });
    const res = await POST(
      req({ projectId: 'p1', role: 'SOURCE', connection: { ...connection, password: '' } }),
    );
    expect(res.status).toBe(200);
    expect(mocks.findUnique).toHaveBeenCalledWith({
      where: { projectId_role: { projectId: 'p1', role: 'SOURCE' } },
    });
    expect(mocks.testConnection.mock.calls[0][0].password).toBe('Stored-Secret-2');
    expect(JSON.stringify(await res.json())).not.toContain('Stored-Secret-2');
  });

  it('returns 404 for an unknown saved connection', async () => {
    mocks.findUnique.mockResolvedValue(null);
    const res = await POST(req({ projectId: 'nope', role: 'TARGET', connection }));
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('NOT_FOUND');
  });

  it('returns 400 with field paths (and no submitted values) for invalid input', async () => {
    const res = await POST(req({ connection: { ...connection, host: '', password: 'Leaky-Secret-3' } }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'connection.host' })]),
    );
    expect(JSON.stringify(body)).not.toContain('Leaky-Secret-3');
  });

  it('returns 400 for invalid JSON, a half saved-connection reference and disabled Oracle', async () => {
    expect((await POST(req('{nope'))).status).toBe(400);
    expect((await POST(req({ projectId: 'p1', connection }))).status).toBe(400);
    const oracle = await POST(req({ connection: { ...connection, engine: 'ORACLE' } }));
    expect(oracle.status).toBe(400);
    expect((await oracle.json()).error.code).toBe('ENGINE_DISABLED');
  });

  it('passes a failed test through as 200 { ok: false }', async () => {
    mocks.testConnection.mockResolvedValue({ ok: false, error: 'Authentication failed', detail: 'x' });
    const res = await POST(req({ connection }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false, error: 'Authentication failed' });
  });
});
