import { describe, expect, it } from 'vitest';
import { readJson } from './api';
import { connectionInputSchema } from './validation/connection';
import { sqlFileSchema } from './validation/project';

const req = (body: string | ReadableStream, headers: Record<string, string> = {}) =>
  new Request('http://dvt.test/api', { method: 'POST', body, headers, ...(typeof body === 'string' ? {} : { duplex: 'half' }) } as RequestInit);

describe('readJson', () => {
  it('parses JSON and rejects invalid JSON with 400', async () => {
    expect(await readJson(req('{"a":1}'))).toEqual({ ok: true, body: { a: 1 } });
    const bad = await readJson(req('{nope'));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.response.status).toBe(400);
  });

  it('rejects bodies over the limit with 413, by header or while streaming', async () => {
    const byHeader = await readJson(req('{}', { 'content-length': '999999999' }), 100);
    expect(byHeader.ok || byHeader.response.status).toBe(413);

    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(64).fill(32));
      },
    });
    const streamed = await readJson(req(endless), 1000);
    expect(streamed.ok || streamed.response.status).toBe(413);
    expect(pulled).toBeLessThan(40); // stopped reading soon after the limit
  });
});

describe('upload limits are bytes (SPEC §9.3)', () => {
  it('.sql files: 2 MB of multi-byte text is rejected even though it is fewer characters', () => {
    const twoMbChars = 'é'.repeat(1024 * 1024 + 10); // ~2 MB + 20 bytes in UTF-8, ~1M characters
    expect(sqlFileSchema.safeParse({ fileName: 'a.sql', content: twoMbChars }).success).toBe(false);
    expect(sqlFileSchema.safeParse({ fileName: 'a.sql', content: 'é'.repeat(1000) }).success).toBe(true);
    expect(sqlFileSchema.safeParse({ fileName: 'a.txt', content: 'x' }).success).toBe(false);
  });

  it('private keys max 16 KB, CA certs max 64 KB', () => {
    const base = { engine: 'POSTGRES', host: 'h', database: 'd', username: 'u' };
    expect(connectionInputSchema.safeParse({ ...base, caCert: 'x'.repeat(64 * 1024) }).success).toBe(true);
    const tooBig = connectionInputSchema.safeParse({ ...base, caCert: 'x'.repeat(64 * 1024 + 1) });
    expect(tooBig.success).toBe(false);
    if (!tooBig.success) expect(tooBig.error.issues[0].message).toBe('must be at most 64 KB');
    const sf = { engine: 'SNOWFLAKE', database: 'd', username: 'u', sfAccount: 'a-b', sfWarehouse: 'w', sfRole: 'r', authMethod: 'KEY_PAIR' };
    expect(connectionInputSchema.safeParse({ ...sf, privateKey: 'k'.repeat(16 * 1024 + 1) }).success).toBe(false);
  });
});
