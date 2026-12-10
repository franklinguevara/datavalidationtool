# DVT Phase 1: cross-engine test report and improvement requests

**Date:** 2026-12-10 · **DVT project tested:** `clients-test` · **Engines:** MySQL 8.4 (source) → PostgreSQL 18 (target)

## How to use this document (for Claude Code working in the DVT repo)

This is the outcome of a hands-on test of DVT's comparison engine and run report. It was
written by Claude Code on the tester's laptop, which runs the two test databases. That
session had **no access to the DVT source code**. Everything below comes from DVT's
behaviour as seen in two exported run reports (PDF), DVT's design document
("Data Validation Tool (DVT) — Solution Overview", Comparison engine section), and an
independent diff of the same query results.

Please:

1. Read sections 1–5 for context: what was tested, how, and what DVT got right. The
   things in section 5 already work, so **don't break them**.
2. Work through section 6 (findings F1–F12). Each finding has an ID, priority, the
   evidence observed, the expected behaviour, and acceptance criteria. Locate the
   relevant code yourself (comparator, report renderer, print CSS, export).
   Where a cause is **inferred** rather than observed, the finding says so: confirm it
   in the code before changing anything.
3. Turn the fixture in section 4 and Appendix A into automated tests. The design doc
   says core logic is built test-first, with fixtures with known differences. This test
   is exactly such a fixture, with a verified answer key.
4. Section 7 lists what this test did **not** cover. Use it to plan further fixtures.

Priorities: **P1** affects the numbers or determinism of results. **P2** affects whether
users read the report correctly. **P3** covers polish and the evidence trail.

---

## 1. Summary

- DVT connected to MySQL and PostgreSQL over TLS with read-only users, paired checks by
  name across different table names (`clients` → `customers`), and ran both checks.
- **Run 1, identical data:** 2/2 checks passed, 0 defects, no false positives across
  engines.
- **Run 2, 13 deliberate defects in the target:** DVT detected **all 13**, plus one
  consequential value mismatch that an independent diff also produced. No false
  positives, no misses.
- The main issues: duplicate-key handling is likely non-deterministic (F1), the
  keyed-check row-count defect inflates totals (F2), and the defect table is ambiguous
  for NULLs, whitespace and missing rows (F3–F6). The PDF also prints a scrollbar and
  truncates a row (F7).

## 2. Test environment

| Item | Source (legacy) | Target (new system) |
|---|---|---|
| Engine | MySQL 8.4.13 (Ubuntu 26.04 package) | PostgreSQL 18.7 (Ubuntu 26.04 package) |
| Host | Distrobox container `mysql-db` on a Fedora 45 laptop, rootless Podman, host network | Distrobox container `pg-db`, same laptop |
| Address | `192.168.68.109:3306` | `192.168.68.109:5433` (5432 was taken by another service) |
| Database | `validation` | `validation` |
| DVT user | `validator`: `SELECT, SHOW VIEW` on `*.*`, nothing else | `validator`: member of `pg_read_all_data`, no write or DDL rights |
| Admin user (data loading only) | `dbadmin` | `dbadmin` (owner of `validation`) |
| TLS | Server self-signed cert; DVT SSL mode **Require**, giving TLSv1.3 | Self-signed (snakeoil); DVT SSL mode **Require** |
| Auth | `caching_sha2_password` | `scram-sha-256` |
| Server settings | `time_zone=+00:00`, `character_set_server=utf8mb4`, `collation_server=utf8mb4_0900_ai_ci` | `TimeZone=UTC`, `server_encoding=UTF8`, collation `C.UTF-8` |
| Network ACL | MySQL accounts limited to `192.168.68.0/22`; `root` is socket-only | `pg_hba`: `scram-sha-256` from `192.168.68.0/22`; `postgres` rejected from the network |

**DVT connection settings used** (Step 2 of 4 in the wizard), both "Test connection" OK:

| Field | Source | Target |
|---|---|---|
| Engine | MySQL | PostgreSQL |
| Label | `Legacy Mysql` | `target postgrsql` (sic) |
| Connection | Direct | Direct |
| Host / Port | `192.168.68.109` / `3306` | `192.168.68.109` / `5433` |
| Database / Username | `validation` / `validator` | `validation` / `validator` |
| SSL mode | Require | Require |

DVT ran on another computer on the same LAN. Independently of DVT, the setup was
verified for read-only enforcement (`CREATE TABLE` and `INSERT` refused for `validator`
on both engines), TLS, and reachability from a second machine.

## 3. Checks files used (uploaded to DVT unchanged for both runs)

**Source (`legacy_mysql_checks.sql`):**

```sql
-- @check: customers_row_count
-- @description: Legacy and new system hold the same number of customer records
SELECT COUNT(*) AS row_count
FROM clients;

-- @check: customers_full_compare
-- @description: Every customer row must match on all business columns
-- @key: customer_id
SELECT
  id             AS customer_id,
  first_name,
  last_name,
  email,
  phone,
  street_address,
  city,
  state,
  postal_code,
  country
FROM clients
ORDER BY id;
```

**Target (`target_postgres_checks.sql`):** identical, except `FROM customers` in both checks.

- No `@ignore` or `@tolerance` was used.
- Trimming and case-insensitive comparison were **off**. No per-check options were set
  in the UI, as far as the tester recalls. F9 asks for the report to state this.

## 4. Test data and the injected defects

### 4.1 Baseline (Run 1)

- 25 fictional customers, **identical** on both sides. The table is `clients` (MySQL)
  and `customers` (PostgreSQL).
- Both tables have the same columns: `id INT PK, first_name, last_name, email UNIQUE,
  phone, street_address, city, state CHAR(2), postal_code, country CHAR(2)`, all
  `NOT NULL`.
- The data includes accented names (García, Chloé Dubois, María José Hernández,
  Lefèvre, Zoë) and an apostrophe (O'Connor), so it exercises UTF-8 handling and
  quoting.
- The full DDL and data are in Appendix A. Before Run 1 the result sets were
  byte-identical on both sides (same MD5 of the tab-separated output, fetched as
  `validator` over the LAN).

### 4.2 Defects injected into the target only (Run 2)

The script is in Appendix B. The source was not modified.

| ID | Defect type | customer_id | Column | Source | Target | Purpose |
|---|---|---|---|---|---|---|
| D1–D3 | Missing in target | 7, 19, 21 | — | row exists | no row | rows dropped by migration |
| D4 | Extra in target | 26 | — | no row | Yuki Tanaka | row not in legacy |
| D5 | Duplicate key | 10 | — | 1 row | 2 rows (2nd: email `james.thompson2@example.net`) | double load (PK dropped) |
| D6 | Value | 3 | email | chloe.dubois@example.org | chloe.dubios@example.org | typo |
| D7 | Value | 5 | phone | +1-713-555-0105 | (713) 555-0105 | format change |
| D8 | Value | 12 | city | `Portland` | `Portland␠` (trailing space) | whitespace only |
| D9 | Value | 16 | last_name | Lefèvre | Lefevre | accent lost |
| D10 | Value | 20 | email | thomas.mueller@example.net | Thomas.Mueller@example.net | case only |
| D11 | Value | 22 | postal_code | 92122 | **NULL** (real SQL NULL, verified) | value became NULL |
| D12–D13 | Value | 24 | city, state | Salt Lake City, UT | Las Vegas, NV | two columns in one row |

Expected target row count: 25 − 3 + 1 + 1 = **24**.

The answer key was verified independently, not just from the script's intent. Both
checks files were run as `validator` against each engine over the LAN, and the results
were diffed by a script keyed on `customer_id`. The result: count 25 vs 24, missing
{7, 19, 21}, extra {26}, duplicate {10: 2}, and 9 changed column values. That is D6–D13,
plus id 10 / email when the diff takes the `james.thompson2` row of the duplicate key.

## 5. Results, and what works (regression-protect these)

### Run 1 (identical data), 2026-12-10 06:46 UTC, 660 ms, manual trigger

- Header: "Your source and target match. All 2 checks passed with no differences."
- `customers_full_compare`: Passed, 25/25 rows, 21 ms.
- `customers_row_count`: Passed, 1/1 rows, 19 ms.

### Run 2 (defects), 2026-12-10 06:52 UTC, 1.3 s, manual trigger

- Header: "2 of 2 checks found differences. 16 defects, 0 accepted."

| Check | Source rows | Target rows | Defects reported |
|---|---|---|---|
| customers_full_compare | 25 | 24 | Row count mismatch 1, Missing in target 3, Missing in source 1, Value mismatch 9, Duplicate key 1 |
| customers_row_count | 1 | 1 | Value mismatch 1 (`row_count` 25 vs 24, −1 (−4.0%)) |

Defect rows reported for `customers_full_compare`, as printed (`[NULL]` = NULL badge):

| Type | Key | Column | Source value | Target value | Difference | Count |
|---|---|---|---|---|---|---|
| Row count mismatch | — | — | 25 | 24 | −1 (−4.0%) | 1 |
| Duplicate key | customer_id=10 | — | [NULL] | 2 | | 2 |
| Value mismatch | customer_id=3 | email | chloe.dubois@example.org | chloe.dubios@example.org | | 1 |
| Value mismatch | customer_id=5 (truncated) | phone | +1-713-555-0105 | (713) 555-0105 | | 1 |
| Missing in target | customer_id=7 | — | [NULL] | [NULL] | | 1 |
| Value mismatch | customer_id=10 | email | james.thompson@example.net | james.thompson2@example.net | | 1 |
| Value mismatch | customer_id=12 | city | Portland | Portland | | 1 |
| Value mismatch | customer_id=16 | last_name | Lefèvre | Lefevre | | 1 |
| Missing in target | customer_id=19 | — | [NULL] | [NULL] | | 1 |
| Value mismatch | customer_id=20 | email | thomas.mueller@example.net | Thomas.Mueller@example.net | | 1 |
| Missing in target | customer_id=21 | — | [NULL] | [NULL] | | 1 |
| Value mismatch | customer_id=22 | postal_code | 92122 | [NULL] | | 1 |
| Value mismatch | customer_id=24 | city | Salt Lake City | Las Vegas | | 1 |
| Value mismatch | customer_id=24 | state | UT | NV | | 1 |
| Missing in source | customer_id=26 | — | [NULL] | [NULL] | | 1 |

**Verdict against the answer key: 13/13 injected defects detected, 0 false positives,
0 misses.**

Confirmed working (keep covered by tests):

- Pairing checks by `@check` name when table names differ across engines.
- Keyed comparison: missing in target, extra in target, duplicate key, and per-column
  value mismatch, including two columns in one row.
- Aggregate comparison of a one-row result, with difference and percentage.
- Cross-engine normalization for this data: integer keys, `VARCHAR`/`CHAR`, and
  MySQL `COUNT(*)` vs PostgreSQL `count(*)` (bigint). No false positives on identical
  data.
- UTF-8 survives both drivers: accents compare correctly and a lost accent is detected.
- Exact comparison by default: trailing whitespace and case differences are detected,
  as the design doc specifies ("optional trimming and case-insensitive").
- A real NULL vs a value is detected (D11).
- Numeric key ordering in the defect list (7 before 10).
- Read-only users and TLS "Require" work against self-signed certs on both engines.
- Connection identity (`host:port / database`) on the report.

## 6. Findings and requested changes

### F1 (P1): Duplicate keys make the value comparison order-dependent (inferred; confirm in code)

**Evidence:** id 10 appears twice in the target. DVT reported `Duplicate key` **and**
`Value mismatch customer_id=10 email james.thompson@ → james.thompson2@`. So the
comparator value-compared the source row against *one* of the two target rows, the one
it kept, probably the last or first seen in result order. With a different physical
row order (another engine, `VACUUM FULL`, a parallel scan, no `ORDER BY`), it could
pick the identical row and report no value mismatch. The same data would then give
different defect counts on different runs.

**Expected:** results must not depend on row order. Recommended rule: when a key is
duplicated on either side, report `Duplicate key` (with the count per side) and
**exclude that key from value comparison**. Alternatively, list every duplicate row
under the duplicate-key defect.

**Acceptance criteria:**
- Run the Appendix B fixture twice with the target query's row order reversed
  (`ORDER BY id DESC` vs `ASC`). The defect sets must be identical.
- A duplicated key produces exactly one `Duplicate key` defect that shows the source
  and target counts (here 1 vs 2), and no `Value mismatch` for that key, unless the
  team chooses to list each duplicate row.
- Add a unit test for the comparator with duplicates on the source side, the target
  side, and both.

### F2 (P1): "Row count mismatch" inside a keyed check is a derived number counted as a defect

**Evidence:** `customers_full_compare` reports `Row count mismatch 1` (25 vs 24,
−1 (−4.0%)) next to 3 missing, 1 extra and 1 duplicate. The −1 is the net of those
defects, so it hides the real picture and adds 1 to the run total (16). The separate
aggregate check `customers_row_count` reports the same count difference again.

**Expected:** in **keyed** checks, show source and target row counts as summary figures
(they're already in the Source rows / Target rows columns), not as a defect. Keep the
count-mismatch defect for aggregate checks, where it's the actual comparison. If the
team wants to keep it in keyed checks, exclude it from the defect total and label it
"net row difference".

**Acceptance criteria:** for the Appendix B fixture, `customers_full_compare` reports
3 missing + 1 extra + 1 duplicate + 8 or 9 value mismatches (8 if F1 is fixed by
exclusion). The run total no longer double-counts the row count.

### F3 (P2): The NULL badge is used for "not applicable"

**Evidence:**
- `Missing in target` rows (ids 7, 19, 21) show `[NULL]` as both source and target
  value.
- `Missing in source` (id 26) shows `[NULL]` on both sides.
- `Duplicate key` shows source value `[NULL]`, although the source has 1 row.
- D11 (id 22) shows a **real** NULL with the same badge.

A reader can't tell data NULLs from "no value applies". It also looks as if the missing
row existed with NULL values.

**Expected:**
- Reserve the NULL badge for actual SQL NULL values.
- Use "—" or "(no row)" for absent sides.
- For duplicate keys, show the row count per side ("1" / "2").
- Apply the same rules in the CSV/JSON exports. Use an empty or absent field, or a
  separate `row_present` flag, not the literal NULL used for data.

**Acceptance criteria:** in the fixture report and exports, only id 22 / postal_code
shows NULL. Missing and extra rows show an absence marker. The duplicate key shows 1 vs 2.

### F4 (P2): Whitespace differences are invisible, and "Difference" is empty for text

**Evidence:** D8 prints as `Portland` | `Portland`, which looks identical and reads like
a DVT bug. The Difference column is filled only for numbers (−1 (−4.0%)); it's empty
for all text mismatches.

**Expected:**
- Render leading and trailing whitespace visibly (e.g. `Portland␠`, or quoted values
  with `·` for spaces), and show other invisible characters too: tabs, NBSP, zero-width
  spaces.
- For text mismatches, fill Difference with a cheap rule-based classification:
  `whitespace only`, `case only`, `accents only` (equal after Unicode NFD and removing
  combining marks), `NULL vs value`, `format` (e.g. equal digits after removing
  non-digits; D7's phone), or otherwise `different`.

This is cheap now and lays groundwork for the Phase 4 pattern detection.

**Acceptance criteria:** for the fixture, D8 → `whitespace only` (visibly marked),
D10 → `case only`, D9 → `accents only`, D11 → `NULL vs value`, D7 → `format (digits equal)`
(if implemented), and D6/D12/D13 → `different`.

### F5 (P2): Terminology differs from the design doc ("Missing in source" vs "extra rows in target")

**Evidence:** the design doc's mode table says "Rows missing in target, extra rows in
target". The report prints `Missing in source` for id 26.

**Expected:** in a migration the source is the reference, so use **"Extra in target"**,
consistently in the UI, PDF, CSV/JSON (`type` values) and docs. If the export already
has consumers, keep a stable machine value and change only the label.

### F6 (P2): Missing and extra rows show only the key

**Evidence:** `Missing in target customer_id=21`, with no other information. A reviewer
must query the database to know which customer it is.

**Expected:** show a short row preview, the first 2–3 non-key columns (e.g.
`Uma Patel, uma.patel@example.com`), in the report. Include the full row in the
CSV/JSON export. Respect the business-view rule of "key values only" in the Phase 1b
business report: keep the preview to the technical report, or make it configurable.

### F7 (P2): The print/PDF layout renders a scrollbar and truncates a row

**Evidence:** on page 2 of the Run 2 PDF (printed from the browser with Microsoft Print to PDF), a horizontal scrollbar is printed inside the defect table. The row for id 5 is
clipped: its key shows only `customer` (no `_id=5`), and the row is cut at the scroll
container.

**Expected:** a print stylesheet (`@media print`) that removes the overflow/scroll
containers (`overflow: visible`), lets tables wrap, and avoids splitting a row across
pages (`break-inside: avoid` on `tr`).

**Acceptance criteria:** print the fixture report to PDF (Letter and A4). No
scrollbars, no clipped rows, every key fully visible.

### F8 (P3): The key column wraps awkwardly

**Evidence:** keys print as `customer` / `_id=10`, broken across two lines in a narrow
column.

**Expected:**
- Put the key name in the column header (`Key (customer_id)`) and print only the value
  (`10`).
- For composite keys, use `a=1, b=2` in a wider column, with `white-space: nowrap` per
  key part.

### F9 (P3): The report doesn't record the comparison settings or the check versions

**Evidence:**
- The report doesn't show `@key`, `@ignore`, `@tolerance`, or whether trimming or
  case-insensitive comparison was on.
- It doesn't show which version of the checks files ran.
- So someone reading the PDF later can't tell whether D8 would pass because the data
  matched or because trimming was enabled.

The design doc names a "consistent evidence trail" as a core goal.

**Expected:** per check, print:
- the effective directives and options;
- the source and target query text, collapsible in the UI and in an appendix in the PDF;
- a SHA-256 of each checks file (or of each check's SQL).

Store the same in the run record and the JSON export.

### F10 (P3): `@description` isn't shown in the report

**Evidence:** both checks have `@description` lines, but the report shows only the
check names.

**Expected:** show the description under each check name. It's free business context,
and Phase 1b's "business description instead of the check name" needs it anyway.

### F11 (P3): The connection user isn't shown in the report

**Evidence:** the Source/Target boxes show `host:port / database` only.

**Expected:** add the username (never the password), e.g.
`validator@192.168.68.109:3306 / validation`. This proves the run used the read-only
account, which supports the security model's "DVT should use read-only database users".

### F12 (P3): Small things

- **Labels:** connection labels are free text and print on every report ("target
  postgrsql" was a tester typo). No change needed, but consider letting users rename a
  connection without re-entering credentials.
- **Aggregate row counts:** "Source rows 1 / Target rows 1" on aggregate checks is
  correct but reads oddly next to keyed checks. Consider "1 (aggregate)", or show the
  compared values.
- **Ordering:** the defect list sorts Duplicate key first, then by key. Consider
  grouping by type: Missing, Extra, Duplicate, Value. Alternatively, sort by key with
  the type as a secondary sort, and keep the order stable across runs.

## 7. Not covered by this test (suggested next fixtures)

| Area | Suggested fixture |
|---|---|
| Trim and case-insensitive options | Rerun the Appendix B fixture with each option on: D8 and D10 should disappear and nothing else should change |
| `@ignore` | `-- @ignore: email`: D6, D10 and any id 10 email defect disappear |
| `@tolerance` and decimals | Numeric column with `10.50` vs `10.5` (equal), `100.004` vs `100.00` with tolerance 0.01 (pass) and 0.001 (fail) |
| Dates and time zones | `DATETIME` (MySQL) vs `TIMESTAMP` / `TIMESTAMPTZ` (PostgreSQL), including a non-UTC session time zone. The test DBs also contain a `sample_customers` table with `created_at` and booleans on both sides |
| Booleans | MySQL `TINYINT(1)` vs PostgreSQL `boolean` (`sample_customers.is_active`) |
| NULL vs empty string | `''` on one side and `NULL` on the other must be a defect (design doc rule) |
| Column name case and order | Reorder columns and change case in the target query: no defects expected |
| Keyless mode | Same data without `@key`: rows present on one side only, with counts |
| Couldn't run | Syntax error, timeout (300 s), or a missing table on one side: the check is marked "couldn't run" and the run continues |
| Upload validation | A checks file containing `UPDATE`/`DELETE`/DDL must be rejected at upload. Keywords inside comments and identifiers (e.g. `updated_at`) must not cause false rejections |
| Read-only transactions | Confirm that even a write-capable user can't write through DVT |
| Limits | 500,000-row cap per side; 10,000 stored defects per check, with the total still recorded; "first 100 per check" in the PDF vs the full CSV |
| Duplicate keys on the source side | Mirror of D5 (see F1) |
| SSH tunnel, SQL Server, Snowflake | Not tested |
| Scheduling | Overlap skip, restart survival |

## 8. Reproducing the environment

The test databases ran in two Distrobox containers on a Fedora laptop, managed by a
small CLI (`dbbox`). Engines: Ubuntu 26.04 packages, MySQL 8.4.13 and PostgreSQL 18.7.
For DVT's own automated tests, the simplest equivalent is a Docker Compose or
Testcontainers setup with `mysql:8.4` and `postgres:18`. Load Appendix A into both, run
DVT's comparator on the two checks files, then load Appendix B into PostgreSQL and run
again. The answer key in 4.2 and the expected report in section 5 are the assertions.

---

## Appendix A: Baseline data (identical on both engines)

PostgreSQL version shown. The MySQL version is identical, except the table is named
`clients` and the session preamble is `SET NAMES utf8mb4;`.

```sql
-- PostgreSQL: table customers (counterpart: MySQL `clients`, seed/mysql/010_clients.sql)
-- 25 fictional customers (example.com emails, 555-01xx phones). Same logical data as the
-- other engine's file, for migration-validation comparisons. Safe to re-load.
SET client_encoding = 'UTF8';
SET client_min_messages = warning;
DROP TABLE IF EXISTS customers;
CREATE TABLE customers (
  id              INT           NOT NULL PRIMARY KEY,
  first_name      VARCHAR(50)   NOT NULL,
  last_name       VARCHAR(50)   NOT NULL,
  email           VARCHAR(255)  NOT NULL UNIQUE,
  phone           VARCHAR(25)   NOT NULL,
  street_address  VARCHAR(120)  NOT NULL,
  city            VARCHAR(60)   NOT NULL,
  state           CHAR(2)       NOT NULL,
  postal_code     VARCHAR(10)   NOT NULL,
  country         CHAR(2)       NOT NULL
);
INSERT INTO customers (id, first_name, last_name, email, phone, street_address, city, state, postal_code, country) VALUES
  (1, 'Ana', 'García', 'ana.garcia@example.com', '+1-212-555-0101', '742 Maple Avenue, Apt 3B', 'New York', 'NY', '10027', 'US'),
  (2, 'Benjamin', 'Carter', 'ben.carter@example.com', '+1-312-555-0102', '1180 Lakeshore Drive', 'Chicago', 'IL', '60611', 'US'),
  (3, 'Chloé', 'Dubois', 'chloe.dubois@example.org', '+1-415-555-0103', '58 Russian Hill Lane', 'San Francisco', 'CA', '94109', 'US'),
  (4, 'Daniel', 'O''Connor', 'daniel.oconnor@example.com', '+1-617-555-0104', '22 Beacon Street, Unit 7', 'Boston', 'MA', '02108', 'US'),
  (5, 'Emily', 'Nguyen', 'emily.nguyen@example.net', '+1-713-555-0105', '9034 Westheimer Road', 'Houston', 'TX', '77063', 'US'),
  (6, 'Fernando', 'Ramírez', 'fernando.ramirez@example.com', '+1-305-555-0106', '3400 Coral Way', 'Miami', 'FL', '33145', 'US'),
  (7, 'Grace', 'Kim', 'grace.kim@example.com', '+1-206-555-0107', '1515 Pine Street, Suite 400', 'Seattle', 'WA', '98101', 'US'),
  (8, 'Hassan', 'Ali', 'hassan.ali@example.org', '+1-313-555-0108', '455 Woodward Avenue', 'Detroit', 'MI', '48226', 'US'),
  (9, 'Isabella', 'Rossi', 'isabella.rossi@example.com', '+1-215-555-0109', '210 Chestnut Street', 'Philadelphia', 'PA', '19106', 'US'),
  (10, 'James', 'Thompson', 'james.thompson@example.net', '+1-404-555-0110', '77 Peachtree Center Ave', 'Atlanta', 'GA', '30303', 'US'),
  (11, 'Katarzyna', 'Nowak', 'kasia.nowak@example.com', '+1-773-555-0111', '2650 N Milwaukee Ave', 'Chicago', 'IL', '60647', 'US'),
  (12, 'Liam', 'Murphy', 'liam.murphy@example.com', '+1-503-555-0112', '815 SW Alder Street', 'Portland', 'OR', '97205', 'US'),
  (13, 'María José', 'Hernández', 'mariajose.hernandez@example.org', '+1-602-555-0113', '4120 E Camelback Road', 'Phoenix', 'AZ', '85018', 'US'),
  (14, 'Noah', 'Williams', 'noah.williams@example.com', '+1-615-555-0114', '300 Broadway, Floor 2', 'Nashville', 'TN', '37201', 'US'),
  (15, 'Olivia', 'Brown', 'olivia.brown@example.net', '+1-303-555-0115', '1600 Glenarm Place', 'Denver', 'CO', '80202', 'US'),
  (16, 'Pierre', 'Lefèvre', 'pierre.lefevre@example.com', '+1-504-555-0116', '925 Royal Street', 'New Orleans', 'LA', '70116', 'US'),
  (17, 'Quinn', 'Anderson', 'quinn.anderson@example.org', '+1-612-555-0117', '50 S 6th Street, Apt 1203', 'Minneapolis', 'MN', '55402', 'US'),
  (18, 'Rahul', 'Sharma', 'rahul.sharma@example.com', '+1-408-555-0118', '2001 Gateway Place', 'San Jose', 'CA', '95110', 'US'),
  (19, 'Sofia', 'Martins', 'sofia.martins@example.com', '+1-702-555-0119', '3770 S Las Vegas Blvd', 'Las Vegas', 'NV', '89109', 'US'),
  (20, 'Thomas', 'Müller', 'thomas.mueller@example.net', '+1-512-555-0120', '600 Congress Avenue', 'Austin', 'TX', '78701', 'US'),
  (21, 'Uma', 'Patel', 'uma.patel@example.com', '+1-919-555-0121', '421 Fayetteville Street', 'Raleigh', 'NC', '27601', 'US'),
  (22, 'Victor', 'Chen', 'victor.chen@example.org', '+1-858-555-0122', '8910 University Center Ln', 'San Diego', 'CA', '92122', 'US'),
  (23, 'Wendy', 'Jackson', 'wendy.jackson@example.com', '+1-816-555-0123', '1100 Main Street', 'Kansas City', 'MO', '64105', 'US'),
  (24, 'Xavier', 'Dupont', 'xavier.dupont@example.com', '+1-801-555-0124', '175 S Main Street, Suite 900', 'Salt Lake City', 'UT', '84111', 'US'),
  (25, 'Zoë', 'Fischer', 'zoe.fischer@example.net', '+1-907-555-0125', '3201 C Street', 'Anchorage', 'AK', '99503', 'US');
```

## Appendix B: Defect injection (target / PostgreSQL only)

```sql
-- Defect set v1: applied to the TARGET only (PostgreSQL, table customers).
-- The legacy MySQL `clients` table stays clean, so every difference below is a known,
-- intended defect that DVT should report. See section 4.2 for the answer key.
--
-- Apply as the table owner after loading Appendix A. Restore by reloading Appendix A.
SET client_encoding = 'UTF8';
BEGIN;

-- Allow duplicate keys and NULLs, as a sloppy migration load might.
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_pkey;
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_email_key;
ALTER TABLE customers ALTER COLUMN postal_code DROP NOT NULL;

-- D1-D3  Missing in target: rows dropped by the migration
DELETE FROM customers WHERE id IN (7, 19, 21);

-- D4     Extra in target: a row that never existed in legacy
INSERT INTO customers (id, first_name, last_name, email, phone, street_address, city, state, postal_code, country)
VALUES (26, 'Yuki', 'Tanaka', 'yuki.tanaka@example.com', '+1-808-555-0126', '1450 Ala Moana Blvd', 'Honolulu', 'HI', '96814', 'US');

-- D5     Duplicate key: customer 10 loaded twice
INSERT INTO customers (id, first_name, last_name, email, phone, street_address, city, state, postal_code, country)
VALUES (10, 'James', 'Thompson', 'james.thompson2@example.net', '+1-404-555-0110', '77 Peachtree Center Ave', 'Atlanta', 'GA', '30303', 'US');

-- D6-D13 Changed values
UPDATE customers SET email = 'chloe.dubios@example.org'      WHERE id = 3;   -- D6  typo in email
UPDATE customers SET phone = '(713) 555-0105'                WHERE id = 5;   -- D7  phone reformatted
UPDATE customers SET city = 'Portland '                      WHERE id = 12;  -- D8  trailing space (passes with trim)
UPDATE customers SET last_name = 'Lefevre'                   WHERE id = 16;  -- D9  accent lost (è -> e)
UPDATE customers SET email = 'Thomas.Mueller@example.net'    WHERE id = 20;  -- D10 case changed (passes case-insensitive)
UPDATE customers SET postal_code = NULL                      WHERE id = 22;  -- D11 value became NULL
UPDATE customers SET city = 'Las Vegas', state = 'NV'        WHERE id = 24;  -- D12-D13 two columns in one row

COMMIT;
```
