import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * P2 §12 "Migration from a Phase 1 database snapshot": build a scratch database at the Phase 1 schema,
 * fill it with Phase 1 data, apply the Phase 2 migration and check nothing was lost.
 */
const MIGRATIONS = path.resolve(__dirname, '../../prisma/migrations');
const INIT = readFileSync(path.join(MIGRATIONS, '20261207194541_init/migration.sql'), 'utf8');
const PHASE2 = readFileSync(path.join(MIGRATIONS, '20261208120000_phase2_enterprise/migration.sql'), 'utf8');
const DB_NAME = 'dvt_migration_test';

function urlFor(db: string): string {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${db}`;
  return url.toString();
}

let admin: Client;
let db: Client;

beforeAll(async () => {
  admin = new Client({ connectionString: urlFor('postgres') });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  db = new Client({ connectionString: urlFor(DB_NAME) });
  await db.connect();
  await db.query(INIT);

  // Phase 1 data: two projects (one with the same name later used in another BU), runs, results, defects.
  await db.query(`
    INSERT INTO "Project" (id, name, "updatedAt") VALUES ('p1', 'Orders', now()), ('p2', 'Customers', now());
    INSERT INTO "Run" (id, "projectId", trigger, status, snapshot, "defectsTotal")
      VALUES ('r1', 'p1', 'MANUAL', 'FAILED', '{}', 2), ('r2', 'p1', 'SCHEDULED', 'PASSED', '{}', 0),
             ('r3', 'p2', 'MANUAL', 'SKIPPED', '{}', 0);
    INSERT INTO "CheckResult" (id, "runId", "checkName", status, "defectCount", "defectsStored")
      VALUES ('c1', 'r1', 'orders_by_id', 'FAIL', 2, 2), ('c2', 'r2', 'orders_by_id', 'PASS', 0, 0);
    INSERT INTO "Defect" (id, "checkResultId", type, "column", "sourceValue", "targetValue")
      VALUES ('d1', 'c1', 'VALUE_MISMATCH', 'amount', '1.10', '1.1'), ('d2', 'c1', 'MISSING_IN_TARGET', NULL, NULL, NULL);
  `);
  await db.query(PHASE2);
});

afterAll(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
  await admin?.end();
});

describe('Phase 2 migration on Phase 1 data', () => {
  it('creates the Default BU and moves every project into it', async () => {
    const bu = await db.query(`SELECT id, name, slug FROM "BusinessUnit"`);
    expect(bu.rows).toEqual([{ id: 'bu_default', name: 'Default', slug: 'default' }]);
    const projects = await db.query(`SELECT id, "buId" FROM "Project" ORDER BY id`);
    expect(projects.rows).toEqual([
      { id: 'p1', buId: 'bu_default' },
      { id: 'p2', buId: 'bu_default' },
    ]);
  });

  it('keeps run history and backfills raw statuses', async () => {
    const runs = await db.query(`SELECT id, status, "rawStatus", "deletedAt" FROM "Run" ORDER BY id`);
    expect(runs.rows).toEqual([
      { id: 'r1', status: 'FAILED', rawStatus: 'FAILED', deletedAt: null },
      { id: 'r2', status: 'PASSED', rawStatus: 'PASSED', deletedAt: null },
      { id: 'r3', status: 'SKIPPED', rawStatus: 'SKIPPED', deletedAt: null },
    ]);
    const results = await db.query(`SELECT id, status, "rawStatus", "defectsAccepted" FROM "CheckResult" ORDER BY id`);
    expect(results.rows).toEqual([
      { id: 'c1', status: 'FAIL', rawStatus: 'FAIL', defectsAccepted: 0 },
      { id: 'c2', status: 'PASS', rawStatus: 'PASS', defectsAccepted: 0 },
    ]);
    const defects = await db.query(`SELECT id, status, "sourceValue", "targetValue" FROM "Defect" ORDER BY id`);
    expect(defects.rows).toEqual([
      { id: 'd1', status: 'OPEN', sourceValue: '1.10', targetValue: '1.1' },
      { id: 'd2', status: 'OPEN', sourceValue: null, targetValue: null },
    ]);
  });

  it('makes project names unique per BU, not globally', async () => {
    await db.query(`INSERT INTO "BusinessUnit" (id, name, slug, "updatedAt") VALUES ('bu2', 'Finance', 'finance', now())`);
    await db.query(`INSERT INTO "Project" (id, "buId", name, "updatedAt") VALUES ('p3', 'bu2', 'Orders', now())`);
    await expect(
      db.query(`INSERT INTO "Project" (id, "buId", name, "updatedAt") VALUES ('p4', 'bu2', 'Orders', now())`),
    ).rejects.toThrow(/Project_buId_name_key/);
  });

  it('allows at most one System Admin per auth type and one local account', async () => {
    const insert = (id: string, authType: string, admin: boolean, username: string | null = null) =>
      db.query(
        `INSERT INTO "user" (id, name, email, "updatedAt", "authType", "isSystemAdmin", username)
         VALUES ($1, $1, $1 || '@example.test', now(), $2, $3, $4)`,
        [id, authType, admin, username],
      );
    await insert('local-admin', 'LOCAL', true, 'breakglass');
    await insert('cio', 'ENTRA', true);
    await insert('someone', 'ENTRA', false);
    await expect(insert('second-cio', 'ENTRA', true)).rejects.toThrow(/user_one_sysadmin_per_authtype/);
    await expect(insert('second-local', 'LOCAL', false, 'other')).rejects.toThrow(/user_one_local_account/);
    await expect(db.query(`UPDATE "user" SET "isSystemAdmin" = true WHERE id = 'someone'`)).rejects.toThrow(
      /user_one_sysadmin_per_authtype/,
    );
  });

  it('allows at most one Owner per BU and one role per user per BU', async () => {
    const add = (id: string, userId: string, role: string) =>
      db.query(`INSERT INTO "BuMembership" (id, "buId", "userId", role, "updatedAt") VALUES ($1, 'bu2', $2, $3, now())`, [
        id,
        userId,
        role,
      ]);
    await add('m1', 'cio', 'OWNER');
    await expect(add('m2', 'someone', 'OWNER')).rejects.toThrow(/BuMembership_one_owner_per_bu/);
    await add('m3', 'someone', 'ADMIN');
    await expect(add('m4', 'someone', 'READER')).rejects.toThrow(/BuMembership_buId_userId_key/);
  });

  it('refuses to delete a BU that still has projects', async () => {
    await expect(db.query(`DELETE FROM "BusinessUnit" WHERE id = 'bu2'`)).rejects.toThrow(/Project_buId_fkey/);
  });
});
