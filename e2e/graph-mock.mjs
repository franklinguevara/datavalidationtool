// Loaded with `node --import` into the E2E server only (playwright.config.ts). Answers the two
// Microsoft hosts DVT calls (token endpoint, Graph users) from e2e/directory.json; everything else
// goes to the real fetch. Production code is unchanged.
import { readFileSync } from 'node:fs';

const directory = JSON.parse(readFileSync(new URL('./directory.json', import.meta.url), 'utf8'));
const users = directory.users.map((u) => ({ userPrincipalName: u.mail, accountEnabled: true, ...u }));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;

function graphUsers(url) {
  const path = url.pathname.replace(/^\/v1\.0/, '');
  if (path === '/users') {
    const search = (url.searchParams.get('$search') ?? '').toLowerCase();
    const term = /:(.*?)"/.exec(search)?.[1] ?? '';
    return json({ value: users.filter((u) => u.displayName.toLowerCase().includes(term) || u.mail.toLowerCase().includes(term)) });
  }
  const one = /^\/users\/([^/?]+)$/.exec(path);
  if (one) {
    const u = users.find((x) => x.id === decodeURIComponent(one[1]));
    return u ? json(u) : json({ error: { code: 'Request_ResourceNotFound' } }, 404);
  }
  return json({ error: { code: 'NotImplementedInE2E' } }, 501);
}

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === 'login.microsoftonline.com' && url.pathname.endsWith('/oauth2/v2.0/token')) {
    return json({ access_token: 'e2e-token', token_type: 'Bearer', expires_in: 3600 });
  }
  if (url.hostname === 'graph.microsoft.com') {
    if (url.pathname === '/v1.0/$batch') {
      const body = JSON.parse(String(init?.body ?? '{"requests":[]}'));
      return json({
        responses: await Promise.all(
          body.requests.map(async (r) => {
            const res = graphUsers(new URL(`https://graph.microsoft.com/v1.0${r.url}`));
            return { id: r.id, status: res.status, body: await res.json() };
          }),
        ),
      });
    }
    return graphUsers(url);
  }
  return realFetch(input, init);
};
