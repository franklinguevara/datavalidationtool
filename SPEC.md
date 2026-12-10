# Data Validation Tool (DVT) — Technical Specification

**Version:** 1.0 (MVP) · **Target date:** working build by Wednesday, Dec 9 2026 (24-hour build)
**Audience:** Claude Code (implementer) and the DVT team (reviewers)

---

## 0. Decisions (confirmed with the DVT team, Dec 7 2026)

| # | Question | Decision | Where it matters |
|---|----------|----------|------------------|
| D1 | Which database engines must be supported? | **PostgreSQL, MySQL/MariaDB, Microsoft SQL Server, Snowflake** in MVP. Oracle is a stretch goal (adapter stubbed). | §6 Connectors |
| D2 | What does "connect via API or SSH" mean? | **Direct** = native DB driver (host/port over TCP; for Snowflake, the official driver over HTTPS). **SSH tunnel** = driver connection forwarded through an SSH bastion (not applicable to Snowflake). HTTP-based SQL APIs (Redshift Data API, Snowflake SQL API, Databricks) are **out of scope**. | §6 |
| D3 | Is the same SQL run on both DBs, or different SQL per DB? | **One `.sql` file per database**, because schemas often change during a migration. Queries are paired across the two files by a check name. If the target has no file, the source file is reused for both. | §5 |
| D4 | Who can log in to DVT? | Single shared admin login via env vars (HTTP Basic Auth). Company SSO via ALB OIDC can be added in front of the container later. | §9 |
| D5 | Notifications on failures? | **Not needed.** Reports are viewed in the DVT UI and exported. | — |
| D6 | Default timezone for schedules | Each project stores an IANA timezone; default comes from `DVT_DEFAULT_TIMEZONE` (fallback `UTC`). | §7 |
| D7 | Where does DVT store its own data? | A **PostgreSQL** database owned by DVT (Amazon RDS in AWS, a container locally). Not the databases being validated. | §4 |

---

## 1. Purpose

After a data migration, the team must prove that the data in the **target** database matches the **source** database. DVT automates this:

1. Connect to two databases (source and target), directly or through SSH.
2. Run pre-agreed SQL validation queries (written with the data team) against both.
3. Compare the results and record every **defect** (any mismatch between the two sides).
4. Produce a report for **every run**, whether started manually or by a schedule.
5. Repeat on a schedule (e.g., daily, twice a day, every N hours).

## 2. Scope

**In scope (MVP)**
- Create, view, edit, delete DVT projects.
- Per project: exactly two database connections — `SOURCE` and `TARGET` — each with engine (PostgreSQL, MySQL, SQL Server, Snowflake), connection type, credentials, optional SSH tunnel, and a `.sql` checks file.
- "Test connection" button per database.
- Encrypted storage of credentials.
- Recurrence: manual only, daily, twice daily, every N hours, custom cron.
- Manual "Run now".
- Comparison engine (row-level, keyed, and aggregate checks).
- Run history and per-run report (UI + CSV + JSON export).
- Docker image runnable on AWS ECS (Fargate).

**Out of scope (MVP)**
- More than two databases per project; multi-target comparisons.
- HTTP SQL APIs as connection types (see D2).
- Writing to source/target databases (DVT is strictly read-only).
- Multi-user roles/permissions.
- Notifications (email, Slack, Teams, webhooks).
- Comparing result sets too large for memory (see limits §8.4) — use aggregate checks instead.

## 3. Glossary

| Term | Meaning |
|------|---------|
| **Project** | One migration validation setup: two connections, their checks, a schedule, and run history. |
| **Connection** | Settings for one database (`SOURCE` or `TARGET`). |
| **Check** | A named validation query. Has a SQL text for each side and comparison options. |
| **Run** | One execution of all enabled checks of a project. |
| **Check result** | Outcome of one check within a run: `PASS`, `FAIL`, or `ERROR`. |
| **Defect** | One concrete mismatch found by a check (missing row, extra row, different value, schema difference). |

---

## 4. Architecture

```
┌───────────────────────── Docker container (one image) ─────────────────────────┐
│                                                                                │
│   Next.js app (App Router, Node runtime)                                       │
│   ├── UI (React Server Components + client forms)                              │
│   ├── Route handlers / server actions  (/api/*)                                │
│   └── instrumentation.ts  → starts the Job Worker on server boot               │
│                                                                                │
│   Job Worker (pg-boss)                                                         │
│   ├── Cron schedules per project  → enqueue "run-project" jobs                 │
│   └── Executes runs: Connector → Comparator → Report persistence               │
│                                                                                │
│   Connectors:  pg | mysql2 | mssql | snowflake-sdk | (oracledb stub) + ssh2    │
└──────────────┬─────────────────────────────────────────────┬───────────────────┘
               │ Prisma                                      │ TCP / SSH / HTTPS
        ┌──────▼──────┐                          ┌───────────▼───────────┐
        │ DVT app DB  │  (PostgreSQL / RDS)      │ Source DB   Target DB │
        └─────────────┘                          └───────────────────────┘
```

### 4.1 Tech stack

| Concern | Choice | Notes |
|---------|--------|-------|
| Framework | **Next.js (latest stable), App Router, TypeScript strict** | `output: 'standalone'` for Docker. |
| UI | Tailwind CSS + shadcn/ui | Forms with react-hook-form + zod. |
| App persistence | **Prisma** + PostgreSQL | Migrations committed to repo. |
| Job queue / scheduler | **pg-boss** (uses the same app Postgres) | Cron schedules, retries, and safe with multiple ECS tasks (each job runs once). |
| Source/target drivers | `pg`, `mysql2`, `mssql` (tedious), `snowflake-sdk`, `oracledb` (thin mode, stretch) | Raw SQL only — no ORM for validated DBs. |
| SSH | `ssh2` | Local port forwarding (§6.3). |
| Validation | zod | Shared between client and server. |
| Logging | pino → stdout (JSON) | CloudWatch via ECS awslogs driver. |
| Tests | Vitest (unit), docker-compose fixtures (integration) | |

`next.config` must list `ssh2`, `pg`, `mysql2`, `mssql`, `snowflake-sdk`, `oracledb`, `pg-boss` in `serverExternalPackages` so they are not bundled.

### 4.2 Process model

- One image, one process (`node server.js`). On boot, `instrumentation.ts` (guarded by `process.env.NEXT_RUNTIME === 'nodejs'`) starts pg-boss and registers the worker, **unless** `DVT_WORKER_ENABLED=false`.
- This allows scaling later: run N web tasks with the worker disabled and 1 worker task, all from the same image.
- pg-boss guarantees a scheduled job is created once per tick and consumed by one worker, even with several tasks running.

---

## 5. Checks file format (`.sql`)

Each database has one uploaded `.sql` file containing one or more **checks**. A check is a block that starts with a header comment and contains **exactly one** `SELECT` (or `WITH … SELECT`) statement.

### 5.1 Syntax

```sql
-- @check: customers_row_count
-- @description: Total customers must match
SELECT COUNT(*) AS total FROM customers;

-- @check: customers_full_compare
-- @key: customer_id
-- @ignore: updated_at, etl_batch_id
-- @tolerance: 0.01
SELECT customer_id, first_name, last_name, email, balance, updated_at, etl_batch_id
FROM customers;

-- @check: orders_by_month
-- @key: order_month
SELECT DATE_TRUNC('month', created_at) AS order_month,
       COUNT(*) AS orders,
       SUM(total_amount) AS revenue
FROM orders
GROUP BY 1;
```

### 5.2 Directives

| Directive | Required | Applies | Meaning |
|-----------|----------|---------|---------|
| `-- @check: <name>` | **Yes** | Starts a check | Unique name in the file. `[a-z0-9_]+`, max 100 chars. Used to pair source/target. |
| `-- @description: <text>` | No | Check | Shown in UI/report. |
| `-- @key: col1, col2` | No | Check | Key columns for row-level matching. If absent → keyless comparison (§8.2). |
| `-- @ignore: colA, colB` | No | Check | Columns returned but excluded from value comparison. |
| `-- @tolerance: <number>` | No | Check | Absolute tolerance for numeric comparisons (default `0`). |
| `-- @case_insensitive` | No | Check | Compare strings case-insensitively. |
| `-- @trim` | No | Check | Trim whitespace on strings before comparing. |
| `-- @disabled` | No | Check | Parsed but skipped during runs. |

Rules:
- Directives are read from the comment lines immediately above the statement, after `@check`.
- Directives may appear in either file; **the source file is authoritative** for comparison options (`@key`, `@ignore`, `@tolerance`, flags). If the target file sets a different value, the UI shows a warning and the source value wins.
- Text after the statement until the next `@check` is ignored except comments.
- The trailing `;` is optional and is stripped before execution.

### 5.3 Parsing & pairing (on upload and on save)

The parser returns a list of `ParsedCheck { name, description, sql, keyColumns[], ignoreColumns[], tolerance, caseInsensitive, trim, disabled, lineStart }` plus `errors[]` and `warnings[]`.

Validation errors (block saving):
- No `@check` header found, or duplicate check names in one file.
- A check with no SQL, or more than one statement.
- The statement does not start with `SELECT` or `WITH` (after comments/whitespace).
- Statement contains write/DDL keywords as standalone tokens outside strings/comments: `INSERT, UPDATE, DELETE, MERGE, DROP, ALTER, CREATE, TRUNCATE, GRANT, REVOKE, EXEC, EXECUTE, CALL, COPY, INTO` (the `SELECT … INTO` form is also blocked).

Pairing errors/warnings (shown on the project page):
- **Error:** check exists in source file but not target (or vice versa). The project cannot run until fixed, *unless* the target file is empty, in which case the source file is reused for both sides.
- **Warning:** directive conflicts between files (source wins).

Store both the raw file content and the parsed checks. Re-uploading a file replaces the checks for that side; check history in old runs is preserved because runs store a snapshot of the SQL they executed.

---

## 6. Connections

### 6.1 Connection fields

| Field | Type | Notes |
|-------|------|-------|
| `role` | `SOURCE` \| `TARGET` | Fixed; exactly one of each per project. |
| `label` | string | e.g., "Legacy Oracle (on-prem)". Defaults to "Source database" / "Target database". |
| `engine` | `POSTGRES` \| `MYSQL` \| `MSSQL` \| `SNOWFLAKE` \| `ORACLE` | `ORACLE` hidden behind a feature flag until implemented. |
| `connectionType` | `DIRECT` \| `SSH_TUNNEL` | See D2. Snowflake: `DIRECT` only (the UI hides the SSH option). |
| `host`, `port`, `database` | string, int, string | Default ports: 5432 / 3306 / 1433 / 1521. For Oracle, `database` = service name. Snowflake: `host`/`port` not used (nullable); `database` = Snowflake database. |
| `username` | string | |
| `authMethod` | `PASSWORD` \| `KEY_PAIR` \| `PAT` | Postgres/MySQL/MSSQL: `PASSWORD` only. Snowflake: `KEY_PAIR` (default) or `PAT` — see §6.5. |
| `password` | secret | Encrypted (§9.2). Used when `authMethod=PASSWORD`. |
| `privateKey`, `privateKeyPassphrase` | secret | Snowflake `KEY_PAIR`: PKCS#8 PEM private key (upload or paste) + optional passphrase. |
| `token` | secret | Snowflake `PAT`: programmatic access token. |
| `account`, `warehouse`, `schema`, `role` | string | Snowflake only. `account` = account identifier (`orgname-accountname`); `warehouse` and `role` required; `schema` optional. |
| `ssl` | `DISABLE` \| `REQUIRE` \| `VERIFY_FULL` | Default `REQUIRE`. Optional CA certificate upload (PEM, encrypted). Hidden for Snowflake (always TLS). |
| `options` | JSON | Engine extras: MSSQL `encrypt`/`trustServerCertificate`/`instanceName`; Postgres `schema` search path. |
| `queryTimeoutSec` | int | Default 300. |
| `ssh.host`, `ssh.port`, `ssh.username` | string, int, string | Only for `SSH_TUNNEL`. Port default 22. |
| `ssh.authMethod` | `PASSWORD` \| `PRIVATE_KEY` | |
| `ssh.password` / `ssh.privateKey` / `ssh.passphrase` | secret | Encrypted. Private key uploaded as file or pasted (PEM/OpenSSH). |

### 6.2 Connector interface

```ts
interface DbConnector {
  connect(): Promise<void>;
  testConnection(): Promise<{ ok: true; serverVersion: string; latencyMs: number } | { ok: false; error: string }>;
  query(sql: string, opts: { timeoutMs: number; maxRows: number }): Promise<QueryResult>;
  close(): Promise<void>;
}

interface QueryResult {
  columns: { name: string; type: string }[];   // name lower-cased for comparison; original kept for display
  rows: unknown[][];                           // values in column order
  rowCount: number;
  truncated: boolean;                          // true if maxRows hit
  durationMs: number;
}
```

- One implementation per engine in `src/lib/connectors/{postgres,mysql,mssql,snowflake,oracle}.ts`, created by `createConnector(config)`.
- **Read-only enforcement (defense in depth):**
  - Postgres: run inside `BEGIN READ ONLY` … `ROLLBACK`; set `statement_timeout`.
  - MySQL: `START TRANSACTION READ ONLY` … `ROLLBACK`; set `max_execution_time` (ms) for the session.
  - MSSQL: wrap in a transaction that is always rolled back; use request timeout.
  - Snowflake: has no read-only transaction mode, so protection comes from the parser block plus a **read-only role** (USAGE on warehouse/database/schema + SELECT only). See §6.5.
  - All engines: parser-level keyword block (§5.3).
  - Documentation must tell teams to give DVT **read-only DB users** (and a read-only role for Snowflake).
- Rows are streamed where the driver supports it and collection stops at `maxRows + 1` to detect truncation.
- Driver-specific types are converted to plain JS before returning: big integers and decimals → **strings** (no float precision loss), dates/timestamps → ISO-8601 UTC strings, binary → hex string, booleans → `true/false`, JSON → canonical JSON string.

### 6.3 SSH tunnel

`withSshTunnel(sshConfig, dbHost, dbPort, fn)`:
1. Open `ssh2` client to the bastion (timeout 20 s, keepalive on).
2. Start a local `net` server on `127.0.0.1:0` (random free port); for each socket call `forwardOut` to `dbHost:dbPort`.
3. Call `fn('127.0.0.1', localPort)` — the DB connector connects there.
4. Always close the server and SSH client in `finally`.

One tunnel per connection per run (reused across all checks in that run).

### 6.4 Test connection

`POST /api/connections/test` with the (unsaved or saved) connection payload. If a secret field is blank on a saved connection, use the stored value. Runs: tunnel (if any) → connect → `SELECT 1` (Oracle: `SELECT 1 FROM DUAL`; Snowflake: `SELECT CURRENT_VERSION(), CURRENT_ROLE(), CURRENT_WAREHOUSE()`) → server version → close. Response shows ok/error, server version, latency (Snowflake also shows the active role and warehouse). Errors are mapped to friendly messages (DNS failure, connection refused, auth failed, TLS error, SSH auth failed, timeout; Snowflake: invalid account identifier, JWT/key rejected, warehouse not found or not authorized, IP blocked by network policy) with the raw message in an expandable detail.

### 6.5 Snowflake connector

Driver: official **`snowflake-sdk`** (Node.js), not the SQL REST API.

**Authentication.** Snowflake has finished retiring single-factor password sign-ins: service users (`TYPE=SERVICE`) cannot use passwords, and from Aug–Oct 2026 strong authentication is enforced for all users. DVT therefore does **not** offer password auth for Snowflake. Supported methods:
- `KEY_PAIR` (default, recommended): `authenticator: 'SNOWFLAKE_JWT'`, `privateKey` (decrypted PEM string from the DB, never written to disk), `privateKeyPass` if a passphrase is set.
- `PAT`: `authenticator: 'PROGRAMMATIC_ACCESS_TOKEN'`, `token`.
- The UI help text explains how to create a `TYPE=SERVICE` user with an RSA public key (link to Snowflake docs on key-pair authentication).

**Connection options:** `account`, `username`, `warehouse`, `database`, `schema` (optional), `role`, `application: 'DVT'`.

**Session setup** (run right after connect, before any check):
```sql
ALTER SESSION SET
  TIMEZONE = 'UTC',
  STATEMENT_TIMEOUT_IN_SECONDS = <queryTimeoutSec>,
  QUERY_TAG = 'dvt:<projectId>:<runId>',
  DATE_OUTPUT_FORMAT = 'YYYY-MM-DD',
  TIMESTAMP_NTZ_OUTPUT_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3',
  TIMESTAMP_LTZ_OUTPUT_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZH:TZM',
  TIMESTAMP_TZ_OUTPUT_FORMAT  = 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZH:TZM';
```
`QUERY_TAG` lets the data team find DVT queries (and their credit cost) in Snowflake's query history.

**Fetching:**
- Execute with `streamResult: true` and consume `statement.streamRows()`; stop at `maxRows + 1` and cancel the statement to detect truncation without pulling everything.
- Set `fetchAsString: ['Number', 'Date', 'JSON']` so `NUMBER`/`DECIMAL` arrive as exact strings (no float loss) and dates use the session formats above; the shared normalizer (§8.2) then converts to ISO UTC.
- `VARIANT`/`OBJECT`/`ARRAY` → canonical JSON string. `BINARY` → hex. `BOOLEAN` → `true/false`.

**Column names:** Snowflake returns unquoted identifiers in UPPERCASE. Comparison is already case-insensitive (§8.2 step 1), and `@key` / `@ignore` directive values are matched case-insensitively too. The report displays the source-side column name.

**Driver housekeeping:** call `snowflake.configure({ logLevel: 'ERROR' })` once at startup and point driver logs to stderr or `/tmp` so it never writes a log file into the app directory (the container runs as non-root with a read-only app dir). Disable token caching (`clientStoreTemporaryCredential: false`).

**Cost note (shown in the UI under the schedule section when either side is Snowflake):** "Each run uses your Snowflake warehouse and consumes credits. Use a small warehouse with auto-suspend for DVT." Scheduling high-frequency runs (every 1–2 hours) shows this note in amber.

**Networking:** the ECS task needs outbound HTTPS (443) to `<account>.snowflakecomputing.com` (and Snowflake's stage/OCSP hosts). If the Snowflake account uses a network policy, the NAT gateway's public IP must be allow-listed (or use AWS PrivateLink if the account has it — then `account` uses the privatelink identifier).

---

## 7. Scheduling

### 7.1 Recurrence options (UI → stored cron)

| UI option | Inputs | Stored as |
|-----------|--------|-----------|
| Manual only | — | `scheduleType=MANUAL`, `cron=null` |
| Daily | time (HH:mm) | `{m} {h} * * *` (5-field cron) |
| Twice a day | two times | `{m1} {h1},{h2} * * *` if minutes equal; otherwise two cron entries (store as `string[]`) |
| Every N hours | N ∈ {1,2,3,4,6,8,12}, start minute | `{m} */{N} * * *` |
| Custom | cron expression | validated with `cron-parser`; show next 5 run times as preview |

Always stored with `timezone` (IANA). The UI shows "Next run: …" computed server-side.

### 7.2 Behavior

- On project create/update/enable/disable, sync the pg-boss schedule(s): name `project:{projectId}:{index}`, payload `{ projectId, trigger: 'SCHEDULED' }`. Unschedule on delete or disable.
- On worker boot, reconcile: every enabled project's schedules exist; orphan schedules are removed.
- **No overlapping runs per project:** if a run for the project is `RUNNING`, the new scheduled job creates a run with status `SKIPPED` and reason "previous run still in progress" (so the history shows it).
- "Run now" enqueues the same job with `trigger: 'MANUAL'` (also blocked if a run is in progress — UI shows a message).
- Job retry: none for runs (a failed run is a result, not a crash). Worker crash mid-run: on boot, any run stuck in `RUNNING` for longer than `DVT_RUN_STALE_MINUTES` (default 120) is marked `ERROR` with reason "worker interrupted".

---

## 8. Run execution & comparison engine

### 8.1 Run pipeline

```
createRun(status=RUNNING, snapshot of checks + connection labels/engines)
open SOURCE connector (+ tunnel)  ─┐  in parallel
open TARGET connector (+ tunnel)  ─┘
  on failure → run ERROR, every check ERROR with "connection failed: …"
for each enabled check (sequential by default; DVT_CHECK_CONCURRENCY, default 1):
    run sourceSql and targetSql in parallel (each with timeout + maxRows)
    if either fails → CheckResult ERROR (store error text, which side)
    if either truncated → CheckResult ERROR "result exceeds DVT_MAX_ROWS_PER_CHECK"
    else compare(sourceResult, targetResult, options) → defects
    persist CheckResult + defects (capped) immediately (report fills in live)
close connectors/tunnels (finally)
finalize run: status, counts, durations
```

Run status:
- `PASSED` — all checks `PASS`.
- `FAILED` — at least one `FAIL`, no `ERROR`.
- `ERROR` — at least one `ERROR` (failures also counted).
- `SKIPPED` — not executed (overlap).
- `RUNNING` — in progress.

### 8.2 Comparison algorithm (`src/lib/compare/`)

Pure functions, no I/O — fully unit-tested.

**Step 1 – Column alignment.** Compare column names case-insensitively, ignoring order.
- Columns only in source → defect `SCHEMA_MISMATCH` ("column X missing in target").
- Columns only in target → defect `SCHEMA_MISMATCH` ("unexpected column X in target").
- Compare only the shared columns minus `@ignore` columns. If a `@key` column is missing on either side → CheckResult `ERROR`.

**Step 2 – Value normalization** (applied to every compared value):
- `null`/`undefined` → `NULL` sentinel (`NULL` equals `NULL`).
- Numbers and numeric strings (`/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/`): parse with a decimal library (`decimal.js`); equal if `|a − b| ≤ tolerance`. Trailing zeros don't matter (`10.50` = `10.5`).
- Dates/timestamps: ISO-8601 UTC string, compared at millisecond precision. Timestamps **without** a time zone (Postgres `timestamp`, MySQL `DATETIME`, MSSQL `datetime2`, Snowflake `TIMESTAMP_NTZ`) are treated as UTC wall-clock on every engine, so the same value matches across engines. Date-only values stay `YYYY-MM-DD`.
- Booleans: `1/0`, `'t'/'f'`, `true/false`, `'Y'/'N'` are **not** auto-converted (avoid false passes) — numbers/strings compared as-is. Document this; teams should cast in SQL.
- Strings: exact match, unless `@trim` / `@case_insensitive`.

**Step 3a – Keyed comparison (`@key` present).**
- Build `Map<keyString, row>` for each side (`keyString` = JSON of normalized key values).
- Duplicate key on either side → defect `DUPLICATE_KEY`, once per key, with the row count on each side (`sourceValue`/`targetValue`). A duplicated key is not value-compared: which of its rows would be compared depends on row order (D-096).
- Key only in source → `MISSING_IN_TARGET`.
- Key only in target → `MISSING_IN_SOURCE` (extra row in target).
- Key in both (and not duplicated) → for each compared column with different values → `VALUE_MISMATCH` (one defect per column per row).

**Step 3b – Keyless comparison (no `@key`).**
- Treat each side as a multiset of normalized rows (hash = JSON of normalized values in sorted-column order).
- Count occurrences; surplus in source → `MISSING_IN_TARGET` (with `count`), surplus in target → `MISSING_IN_SOURCE`.
- Note: numeric tolerance cannot apply in keyless mode except for single-row results (aggregate checks), where rows are compared column-by-column like keyed mode and produce `VALUE_MISMATCH`. The parser warns if `@tolerance` is set on a keyless check.

**Step 4 – Row count.** Always record `sourceRowCount` and `targetRowCount`. If they differ in a keyless check, add one summary defect `ROW_COUNT_MISMATCH`. Keyed checks show the counts as figures only: their difference is the net of the `MISSING_*` and `DUPLICATE_KEY` defects (D-096).

A check `PASS`es when it has zero defects.

### 8.3 Defect record

```ts
type DefectType =
  | 'SCHEMA_MISMATCH' | 'ROW_COUNT_MISMATCH' | 'MISSING_IN_TARGET'
  | 'MISSING_IN_SOURCE' | 'VALUE_MISMATCH' | 'DUPLICATE_KEY';

interface Defect {
  type: DefectType;
  key: Record<string, string> | null;   // key column values (keyed mode)
  column: string | null;                // VALUE_MISMATCH / SCHEMA_MISMATCH
  sourceValue: string | null;           // normalized, truncated to 1,000 chars
  targetValue: string | null;
  count: number;                        // keyless duplicates; default 1
  row: Record<string, string> | null;   // full row for MISSING_* (truncated values)
}
```

### 8.4 Limits (env-configurable)

| Env var | Default | Meaning |
|---------|---------|---------|
| `DVT_MAX_ROWS_PER_CHECK` | 500000 | Max rows fetched per side per check; beyond → check `ERROR`. |
| `DVT_MAX_DEFECTS_STORED_PER_CHECK` | 10000 | Defects persisted per check. Total count is still recorded (`defectCount`) and the report says "showing first N of M". |
| `DVT_QUERY_TIMEOUT_SEC` | 300 | Default per-query timeout (overridable per connection). |
| `DVT_CHECK_CONCURRENCY` | 1 | Checks run in parallel within a run. |
| `DVT_RUN_STALE_MINUTES` | 120 | Stuck-run recovery threshold. |
| `DVT_RUN_RETENTION_DAYS` | 90 | Daily cleanup job deletes older runs + defects. |

---

## 9. Security

### 9.1 Authentication (MVP)
- If `DVT_AUTH_USER` and `DVT_AUTH_PASSWORD` are set, Next.js middleware enforces HTTP Basic Auth on all routes **except** `/api/health`. Compare in constant time.
- If unset and `NODE_ENV=production`, the app refuses to start unless `DVT_AUTH_DISABLED=true` (explicit opt-out for when ALB OIDC handles auth).

### 9.2 Secrets at rest
- All secret fields (DB password, Snowflake private key + passphrase, Snowflake PAT, SSH password, SSH private key + passphrase, CA cert) are encrypted with **AES-256-GCM** using `DVT_ENCRYPTION_KEY` (32 bytes, base64). Stored as `v1:{iv}:{authTag}:{ciphertext}` (base64 parts). The version prefix allows key rotation later.
- The app fails to boot if the key is missing or not 32 bytes.
- Secrets are **never** sent to the browser. API responses return `hasPassword: true` etc. Edit forms show "•••• (saved) — leave blank to keep".
- Secrets are never logged. The logger has a redaction list (`password`, `privateKey`, `privateKeyPass`, `passphrase`, `token`, `ca`, `DATABASE_URL`, `authorization`).

### 9.3 Other
- DVT only runs SELECT/WITH statements (§5.3, §6.2).
- Uploaded files: `.sql` only, max 2 MB; private keys (SSH or Snowflake) max 16 KB; CA cert max 64 KB. Contents stored in DB, never written to disk.
- Error messages from drivers are stored and shown, but passed through a sanitizer that strips anything matching the connection's password, token or passphrase.

---

## 10. Data model (Prisma, DVT app DB)

```prisma
enum DbRole          { SOURCE TARGET }
enum DbEngine        { POSTGRES MYSQL MSSQL SNOWFLAKE ORACLE }
enum ConnectionType  { DIRECT SSH_TUNNEL }
enum DbAuthMethod    { PASSWORD KEY_PAIR PAT }
enum SslMode         { DISABLE REQUIRE VERIFY_FULL }
enum SshAuthMethod   { PASSWORD PRIVATE_KEY }
enum ScheduleType    { MANUAL DAILY TWICE_DAILY EVERY_N_HOURS CUSTOM }
enum RunTrigger      { MANUAL SCHEDULED }
enum RunStatus       { RUNNING PASSED FAILED ERROR SKIPPED }
enum CheckStatus     { PASS FAIL ERROR }

model Project {
  id            String   @id @default(cuid())
  name          String   @unique
  description   String?
  enabled       Boolean  @default(true)
  scheduleType  ScheduleType @default(MANUAL)
  scheduleConfig Json?          // UI inputs, e.g. { times: ["06:00","18:00"] } or { everyHours: 4, minute: 0 }
  cronExpressions String[]      // derived from scheduleConfig
  timezone      String   @default("UTC")
  connections   Connection[]
  checks        Check[]
  runs          Run[]
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
}

model Connection {
  id               String   @id @default(cuid())
  projectId        String
  project          Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)
  role             DbRole
  label            String
  engine           DbEngine
  connectionType   ConnectionType @default(DIRECT)
  host             String?   // null for Snowflake
  port             Int?      // null for Snowflake
  database         String
  username         String
  authMethod       DbAuthMethod @default(PASSWORD)
  passwordEnc      String?
  privateKeyEnc    String?   // Snowflake KEY_PAIR
  privateKeyPassphraseEnc String?
  tokenEnc         String?   // Snowflake PAT
  sfAccount        String?   // Snowflake account identifier
  sfWarehouse      String?
  sfSchema         String?
  sfRole           String?
  sslMode          SslMode  @default(REQUIRE)
  caCertEnc        String?
  options          Json?
  queryTimeoutSec  Int      @default(300)
  sshHost          String?
  sshPort          Int?     @default(22)
  sshUsername      String?
  sshAuthMethod    SshAuthMethod?
  sshPasswordEnc   String?
  sshPrivateKeyEnc String?
  sshPassphraseEnc String?
  sqlFileName      String?
  sqlFileContent   String?   // raw uploaded file
  sqlUploadedAt    DateTime?
  createdAt        DateTime @default(now())
  updatedAt        DateTime @updatedAt
  @@unique([projectId, role])
}

model Check {
  id              String   @id @default(cuid())
  projectId       String
  project         Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)
  name            String
  description     String?
  sourceSql       String
  targetSql       String
  keyColumns      String[]
  ignoreColumns   String[]
  tolerance       Decimal  @default(0)
  caseInsensitive Boolean  @default(false)
  trim            Boolean  @default(false)
  disabled        Boolean  @default(false)
  sortOrder       Int
  @@unique([projectId, name])
}

model Run {
  id              String     @id @default(cuid())
  projectId       String
  project         Project    @relation(fields: [projectId], references: [id], onDelete: Cascade)
  trigger         RunTrigger
  status          RunStatus
  statusReason    String?
  startedAt       DateTime   @default(now())
  finishedAt      DateTime?
  durationMs      Int?
  checksTotal     Int        @default(0)
  checksPassed    Int        @default(0)
  checksFailed    Int        @default(0)
  checksErrored   Int        @default(0)
  defectsTotal    Int        @default(0)
  snapshot        Json       // connection labels/engines/hosts (no secrets) + checks as executed
  results         CheckResult[]
  @@index([projectId, startedAt])
}

model CheckResult {
  id              String      @id @default(cuid())
  runId           String
  run             Run         @relation(fields: [runId], references: [id], onDelete: Cascade)
  checkName       String
  status          CheckStatus
  errorSide       DbRole?
  errorMessage    String?
  sourceRowCount  Int?
  targetRowCount  Int?
  sourceDurationMs Int?
  targetDurationMs Int?
  defectCount     Int         @default(0)   // true total
  defectsStored   Int         @default(0)   // ≤ DVT_MAX_DEFECTS_STORED_PER_CHECK
  defectSummary   Json?       // counts by DefectType
  defects         Defect[]
  @@index([runId])
}

model Defect {
  id            String   @id @default(cuid())
  checkResultId String
  checkResult   CheckResult @relation(fields: [checkResultId], references: [id], onDelete: Cascade)
  type          String
  key           Json?
  column        String?
  sourceValue   String?
  targetValue   String?
  count         Int      @default(1)
  row           Json?
  @@index([checkResultId, type])
}
```

Defects are inserted with `createMany` in batches of 1,000.

---

## 11. User interface

General: clean admin layout, left nav ("Projects"), top bar with app name "Data Validation Tool". Status badges: PASS/PASSED green, FAIL/FAILED red, ERROR amber, RUNNING blue (animated), SKIPPED gray. Times shown in the project's timezone with the zone abbreviation.

### 11.1 `/` — Projects list
Table: name, source → target (labels + engine icons), schedule summary ("Twice daily 06:00, 18:00 America/Guatemala"), next run, last run status + time, enabled toggle. Button **New project**. Empty state with a short explanation and the button.

### 11.2 `/projects/new` — Create project (single page form, three sections)
1. **Project** — name (required, unique), description.
2. **Databases** — two side-by-side cards, "Source database" and "Target database". Each card:
   - Label, engine (select), connection type (Direct / SSH tunnel; SSH hidden for Snowflake).
   - For PostgreSQL / MySQL / SQL Server: host, port (auto-filled by engine), database/service, username, password, SSL mode (+ optional CA cert upload when `VERIFY_FULL`).
   - For **Snowflake** the fields switch to: account identifier (placeholder `myorg-myaccount`), username, warehouse, role, database, schema (optional), auth method (Key pair / Programmatic access token), then either private key (upload `.p8`/paste) + passphrase, or token. A short help note links to Snowflake's key-pair setup docs and recommends a `TYPE=SERVICE` user with a read-only role.
   - Collapsible **SSH tunnel** section (shown when SSH selected): host, port, username, auth method, password or private key (upload/paste) + passphrase.
   - Collapsible **Advanced**: query timeout, engine options.
   - **Queries file**: drag & drop `.sql` upload. After upload, show parsed checks inline (name, key, flags) and any errors/warnings with line numbers. Target card has a checkbox "Use the same queries file as source" (default **off**; when on, hides the target upload).
   - **Test connection** button with inline result.
3. **Schedule** — radio: Manual only / Daily / Twice a day / Every N hours / Custom cron; matching inputs; timezone select (searchable, default `DVT_DEFAULT_TIMEZONE`); "Next 5 runs" preview; Snowflake cost note when applicable (§6.5).

Footer: **Create project** (disabled until form valid and checks pair without errors). Connection tests are recommended but not required to save.

### 11.3 `/projects/[id]` — Project overview
- Header: name, description, enabled toggle, **Run now**, **Edit schedule**, delete (confirm dialog by typing the project name).
- **Two database cards** (source and target) summarizing label, engine, host/db, connection type, last test result, queries file name + check count. Clicking a card opens a **side sheet** with the same form as §11.2 for that database, to edit and save (including re-uploading the `.sql` file). This satisfies "by default we will have two databases where we can click and edit".
- **Checks** table: name, description, key, options, status in the latest run; per-check disable toggle; click shows source SQL and target SQL side by side (read-only, syntax-highlighted).
- **Runs** history table (paginated, 20/page): started at, trigger, status, duration, checks passed/failed/errored, defects total → link to report. Auto-refresh every 5 s while a run is `RUNNING`.

### 11.4 `/projects/[id]/runs/[runId]` — Run report
- Summary header: project, run status, trigger, start/end/duration, source & target (labels, engines, hosts from snapshot), totals.
- Checks summary table: check, status, source rows, target rows, defects (by type), durations. Failing/erroring checks first.
- Per-check detail (expandable or tab): error message, or defect table with filters by type and a column filter; columns: type, key, column, source value, target value, count. Server-side pagination (50/page). Banner "Showing first 10,000 of 123,456 defects" when capped.
- Exports:
  - **CSV (all defects of run)**: `GET /api/runs/{id}/defects.csv` — columns `check_name,type,key,column,source_value,target_value,count,row`. Streamed.
  - **JSON report**: `GET /api/runs/{id}/report.json` — summary + check results + defects.
  - **Print view** (`?print=1`) for saving as PDF from the browser.

---

## 12. API surface

Use route handlers under `/api` (server actions are fine for forms, but these endpoints must exist for testability/automation). All bodies validated with zod; errors return `{ error: { code, message, details? } }`.

| Method & path | Purpose |
|---------------|---------|
| `GET /api/health` | `{ status: 'ok', db: 'ok', worker: 'running' \| 'disabled' }`. Unauthenticated. 200 if app DB reachable. |
| `GET /api/projects` | List with last run. |
| `POST /api/projects` | Create project + both connections + checks (multipart or JSON with file contents). |
| `GET /api/projects/:id` | Detail (secrets masked). |
| `PATCH /api/projects/:id` | Update name/description/enabled/schedule. |
| `DELETE /api/projects/:id` | Delete + unschedule. |
| `PUT /api/projects/:id/connections/:role` | Update one connection (blank secrets = keep). |
| `POST /api/projects/:id/connections/:role/sql` | Upload `.sql` file → parse → re-pair checks. Returns parse result. |
| `POST /api/sql/parse` | Parse file content without saving (for the form preview). |
| `POST /api/connections/test` | Test a connection payload (§6.4). |
| `PATCH /api/projects/:id/checks/:checkId` | Toggle `disabled`. |
| `POST /api/projects/:id/runs` | Run now → `{ runId }` (409 if a run is in progress). |
| `GET /api/projects/:id/runs?page=` | Run history. |
| `GET /api/runs/:runId` | Run + check results. |
| `GET /api/runs/:runId/checks/:checkResultId/defects?type=&page=` | Paginated defects. |
| `GET /api/runs/:runId/defects.csv` | CSV export. |
| `GET /api/runs/:runId/report.json` | JSON export. |

---

## 13. Infrastructure & deployment

### 13.1 Docker
- Multi-stage `Dockerfile`: `deps` (npm ci) → `build` (`prisma generate`, `next build` with `output: 'standalone'`) → `runtime` on `node:22-bookworm-slim` (install `openssl` + `ca-certificates` for Prisma/TLS).
- Run as non-root user `nextjs` (uid 1001). `EXPOSE 3000`. `HEALTHCHECK` hitting `/api/health`.
- Entrypoint script `docker/entrypoint.sh`: `npx prisma migrate deploy` (skip if `DVT_SKIP_MIGRATIONS=true`) then `node server.js`. Include the Prisma CLI and `prisma/` folder in the runtime image.
- Image must build for `linux/amd64` (Fargate default); note `--platform` in README for Apple Silicon builders.

### 13.2 Local development — `docker-compose.yml`
Services:
- `app-db`: postgres:16 (DVT's own DB).
- `fixture-source-pg`: postgres:16 seeded from `fixtures/source/*.sql`.
- `fixture-target-pg`: postgres:16 seeded from `fixtures/target/*.sql` with **intentional differences** (missing rows, changed values, extra rows, a renamed column).
- `fixture-target-mysql`: mysql:8 seeded with the same target data (cross-engine test).
- `fixture-mssql` (optional profile): `mcr.microsoft.com/mssql/server:2022-latest`.
- `fixture-ssh`: `linuxserver/openssh-server` with key auth, on the same network as `fixture-source-pg`, to test SSH tunneling.
- **Snowflake** cannot run in Docker. Snowflake integration tests run against a real dev/sandbox account only when `SNOWFLAKE_TEST_ACCOUNT`, `SNOWFLAKE_TEST_USER`, `SNOWFLAKE_TEST_PRIVATE_KEY` (+ warehouse/role/database) are set; otherwise they are skipped with a clear message. Provide `fixtures/snowflake/setup.sql` that creates the target fixture tables and data in a scratch schema so the data team can load it once.
- `dvt`: the app image, depends on `app-db`.

Provide `fixtures/checks/source_checks.sql` and `target_checks.sql` matching the seeded data (see `examples/` in this spec package as a starting point).

### 13.3 AWS (ECS) — documented in `docs/deploy-aws.md`
- **ECR** repo `dvt`; push image tagged with git SHA.
- **ECS Fargate** service, 1 task (0.5 vCPU / 1 GB to start; 1 vCPU / 2 GB if large checks), behind an **ALB** (HTTPS listener with ACM cert; target group health check `/api/health`).
- **RDS PostgreSQL** (db.t4g.small is enough) for the DVT app DB, private subnets.
- **Secrets Manager** → injected as env: `DATABASE_URL`, `DVT_ENCRYPTION_KEY`, `DVT_AUTH_PASSWORD`.
- **Networking:** task in private subnets; its security group must be allowed outbound to the source/target DB ports or SSH bastions, and to HTTPS 443 for Snowflake; the DB-side security groups/firewalls must allow inbound from the DVT task SG (or NAT IP for external DBs). For Snowflake, add the NAT gateway's public IP to the account's network policy if one is active (or use PrivateLink).
- **Logs:** awslogs driver → CloudWatch log group `/ecs/dvt`.
- Include a sample `infra/ecs-task-definition.json` with placeholders (`<ACCOUNT_ID>`, `<REGION>`, ARNs).
- Single task recommended for MVP; if scaled, set `DVT_WORKER_ENABLED=false` on web tasks and run one worker task.

### 13.4 Environment variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATABASE_URL` | yes | — | DVT app Postgres connection string. |
| `DVT_ENCRYPTION_KEY` | yes | — | 32-byte key, base64 (`openssl rand -base64 32`). |
| `DVT_AUTH_USER` / `DVT_AUTH_PASSWORD` | prod: yes* | — | Basic auth (*unless `DVT_AUTH_DISABLED=true`). |
| `DVT_AUTH_DISABLED` | no | `false` | Only when ALB/SSO handles auth. |
| `DVT_PUBLIC_URL` | no | — | Base URL for links in exports. |
| `DVT_DEFAULT_TIMEZONE` | no | `UTC` | Default project timezone. |
| `DVT_WORKER_ENABLED` | no | `true` | Start scheduler/worker in this process. |
| `DVT_SKIP_MIGRATIONS` | no | `false` | Skip `migrate deploy` on boot. |
| `DVT_ENABLE_ORACLE` | no | `true` | Show Oracle engine (D-103: on once implemented; `false` hides it). |
| `LOG_LEVEL` | no | `info` | pino level. |
| Limits from §8.4 | no | see §8.4 | |

Provide `.env.example`.

---

## 14. Non-functional requirements

- **Reliability:** a failing check never aborts the run; a failing run never crashes the worker. All connectors/tunnels closed in `finally`.
- **Performance target:** compare 500k × 10-column rows per side in < 60 s and < 1.5 GB RAM in the container.
- **Observability:** structured logs with `projectId`, `runId`, `checkName`, durations; log run start/finish at `info`, per-check at `debug`.
- **Accessibility:** forms labeled, keyboard-navigable, status not conveyed by color alone (text in badges).
- **Code quality:** TypeScript strict, ESLint + Prettier, no `any` in `lib/compare` and `lib/connectors`.

---

## 15. Testing

**Unit (Vitest) — required before UI work is considered done**
- `sql-parser`: directives, multiple checks, missing header, duplicate names, multiple statements, blocked keywords (incl. keywords inside string literals/comments must **not** trigger), `SELECT … INTO` blocked, `WITH` allowed, pairing logic + same-file reuse.
- `compare`: keyed match; missing in target; missing in source; value mismatch; tolerance; decimals `10.50` vs `10.5`; null vs null; null vs empty string (mismatch); duplicate keys; column case/order differences (incl. Snowflake UPPERCASE vs Postgres lowercase, and `@key`/`@ignore` matched case-insensitively); schema mismatch; ignore columns; keyless multiset with duplicates; aggregate single-row with tolerance; trim/case-insensitive flags; defect cap; timestamp formats from each engine (incl. Snowflake NTZ/LTZ/TZ session formats) normalize to the same value.
- `connectors/snowflake` (mocked driver): builds the right auth options for `KEY_PAIR` and `PAT`; runs the session setup; uses `fetchAsString`; stops and cancels at `maxRows + 1`; secrets never appear in thrown errors.
- `crypto`: round-trip; tampered ciphertext fails; wrong key fails.
- `schedule`: each UI option → cron; next-run preview with timezone (incl. America/Guatemala).

**Integration (docker-compose fixtures)**
- Source PG vs target PG: expected defect counts per check match a committed `fixtures/expected.json`.
- Source PG vs target MySQL: same expectations (normalization works across engines).
- SSH tunnel path via `fixture-ssh`.
- Source PG vs target **Snowflake** (only when `SNOWFLAKE_TEST_*` env is set): same expectations as PG↔PG.
- Read-only: a crafted check that tries `UPDATE` is rejected by the parser; a function with side effects inside a SELECT fails due to read-only transaction (Postgres).

**Smoke (manual, before handing over)**
1. Create a project via UI with the fixtures, test both connections, upload both files.
2. Run now → report shows expected defects; CSV downloads.
3. Set "Every 1 hour" → schedule visible, next run correct; temporarily set custom cron `*/2 * * * *` → two runs appear without overlap.
4. `docker build` + `docker run` with env → `/api/health` OK.

---

## 16. Acceptance criteria (MVP "done")

1. A user can create a project with two databases (direct or SSH), upload a `.sql` file per database, set a recurrence, and save — all from one form.
2. Credentials are stored encrypted and never returned to the browser.
3. Both database cards on the project page can be clicked and edited after creation.
4. "Test connection" works for Postgres, MySQL and SQL Server (direct and via SSH) and for Snowflake (key pair and programmatic access token).
5. Scheduled runs fire at the configured times in the project timezone, with no overlapping runs per project, and survive container restarts.
6. Every run (manual or scheduled) produces a report listing every defect type in §8.3, with CSV and JSON export.
7. Only SELECT/WITH queries can be executed.
8. The Docker image builds, runs migrations on start, passes the `/api/health` check, and runs on ECS Fargate with config only from env/Secrets Manager.
9. All unit tests and the PG↔PG and PG↔MySQL integration tests pass; the PG↔Snowflake test passes when run with a Snowflake dev account.
