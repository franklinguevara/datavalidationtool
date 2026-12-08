// E2E web server: recreates and migrates the E2E database (DATABASE_URL, set by
// playwright.config.ts), then starts `next start` with the fake Graph preloaded. Playwright starts
// the web server before globalSetup, so the database is prepared here.
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url || !/_e2e$/.test(new URL(url).pathname)) throw new Error('E2E server needs DATABASE_URL pointing at a *_e2e database');
const name = new URL(url).pathname.slice(1);
const admin = new URL(url);
admin.pathname = '/postgres';
const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
try {
  await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await client.query(`CREATE DATABASE "${name}"`);
} finally {
  await client.end();
}
execFileSync(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'migrate', 'deploy'], { stdio: 'ignore' });

const server = spawn(
  process.execPath,
  ['--import', './e2e/graph-mock.mjs', 'node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', process.env.PORT ?? '3100'],
  { stdio: 'inherit' },
);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.kill(sig));
server.on('exit', (code) => process.exit(code ?? 0));
