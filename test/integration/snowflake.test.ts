import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { testConnection, type ConnectionConfig } from '@/lib/connectors';
import { FIXTURES, expectedChecks, runFixtureChecks } from './helpers';

/**
 * PG ↔ Snowflake (SPEC §15). Needs a real Snowflake account loaded with fixtures/snowflake/setup.sql
 * and SNOWFLAKE_TEST_* env vars (see .env.example). Skipped otherwise.
 */
const e = process.env;
const privateKey =
  e.SNOWFLAKE_TEST_PRIVATE_KEY ??
  (e.SNOWFLAKE_TEST_PRIVATE_KEY_PATH ? readFileSync(e.SNOWFLAKE_TEST_PRIVATE_KEY_PATH, 'utf8') : undefined);
const enabled = Boolean(
  e.SNOWFLAKE_TEST_ACCOUNT && e.SNOWFLAKE_TEST_USER && (privateKey || e.SNOWFLAKE_TEST_TOKEN),
);
if (!enabled) {
  console.warn(
    '[integration] Snowflake suite skipped: set SNOWFLAKE_TEST_ACCOUNT, SNOWFLAKE_TEST_USER and SNOWFLAKE_TEST_PRIVATE_KEY(_PATH) or SNOWFLAKE_TEST_TOKEN',
  );
}

const base: ConnectionConfig = {
  engine: 'SNOWFLAKE',
  connectionType: 'DIRECT',
  authMethod: privateKey ? 'KEY_PAIR' : 'PAT',
  sfAccount: e.SNOWFLAKE_TEST_ACCOUNT,
  username: e.SNOWFLAKE_TEST_USER ?? '',
  privateKey,
  privateKeyPassphrase: e.SNOWFLAKE_TEST_PRIVATE_KEY_PASSPHRASE || null,
  token: e.SNOWFLAKE_TEST_TOKEN,
  sfWarehouse: e.SNOWFLAKE_TEST_WAREHOUSE,
  sfRole: e.SNOWFLAKE_TEST_ROLE,
  database: e.SNOWFLAKE_TEST_DATABASE ?? 'DVT_FIXTURES',
  sfSchema: e.SNOWFLAKE_TEST_SCHEMA ?? 'TARGET',
  sslMode: 'REQUIRE',
  queryTimeoutSec: 120,
  queryTag: 'dvt:integration-test',
};

describe.skipIf(!enabled)('Snowflake (real account)', () => {
  it('testConnection reports version, role and warehouse', async () => {
    const r = await testConnection(base);
    expect(r).toMatchObject({
      ok: true,
      details: { role: expect.any(String), warehouse: expect.any(String) },
    });
  });

  it.skipIf(!(privateKey && e.SNOWFLAKE_TEST_TOKEN))(
    'also works with a programmatic access token',
    async () => {
      const r = await testConnection({ ...base, authMethod: 'PAT', privateKey: null });
      expect(r.ok).toBe(true);
    },
  );

  it('PG ↔ Snowflake matches fixtures/expected.json', async () => {
    const actual = await runFixtureChecks(FIXTURES.sourcePg, base, 'target_checks.snowflake.sql');
    expect(actual).toEqual(expectedChecks());
  });
});
