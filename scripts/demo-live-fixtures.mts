import pg from 'pg';
import { LIVE_CLEANUP } from '@/lib/demo/live-orders';

/**
 * Fixture admin access for the live flow demo (scripts/demo-live.mts). Local synthetic fixture containers only:
 * never DVT's validated databases.
 */
const SOURCE_URL = process.env.DVT_FIXTURE_SOURCE_ADMIN_URL ?? 'postgresql://fixture_admin:fixture_admin_pw@localhost:5434/dvt_source';
const TARGET_URL = process.env.DVT_FIXTURE_TARGET_ADMIN_URL ?? 'postgresql://fixture_admin:fixture_admin_pw@localhost:5435/dvt_target';

export async function withClients<T>(fn: (source: pg.Client, target: pg.Client) => Promise<T>): Promise<T> {
  const source = new pg.Client({ connectionString: SOURCE_URL });
  const target = new pg.Client({ connectionString: TARGET_URL });
  try {
    await source.connect();
    await target.connect();
    return await fn(source, target);
  } finally {
    await source.end().catch(() => undefined);
    await target.end().catch(() => undefined);
  }
}

export async function insert(client: pg.Client, table: string, rows: unknown[][]) {
  if (!rows.length) return;
  const width = rows[0].length;
  const values = rows.map((_, r) => `(${Array.from({ length: width }, (_, c) => `$${r * width + c + 1}`).join(', ')})`).join(', ');
  // Fixture columns are `timestamp` (no zone) holding UTC; node-pg would send a Date in the local zone.
  const params = rows.flat().map((v) => (v instanceof Date ? v.toISOString().replace('T', ' ').replace('Z', '') : v));
  await client.query(`INSERT INTO ${table} VALUES ${values}`, params);
}

export async function resetLiveOrders(): Promise<number> {
  return withClients(async (source, target) => {
    const n = Number((await source.query("SELECT count(*) FROM flow_smartdrops.orders WHERE smartdrops_order_id LIKE 'L%'")).rows[0].count);
    await source.query('BEGIN');
    for (const sql of LIVE_CLEANUP.source) await source.query(sql);
    await source.query('COMMIT');
    await target.query('BEGIN');
    for (const sql of LIVE_CLEANUP.target) await target.query(sql);
    await target.query('COMMIT');
    return n;
  });
}

