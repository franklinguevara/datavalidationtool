# Cross-engine customers fixture

From the hands-on test in `docs/Test_reports/DVT-test-feedback_1650.md` (sections 4–5,
appendices A–B): MySQL 8.4 `clients` (source) vs PostgreSQL `customers` (target), 25 customers,
13 injected defects, checked with the tester's unchanged checks files.

| File | What |
|------|------|
| `checks/legacy_mysql_checks.sql`, `checks/target_postgres_checks.sql` | Section 3, verbatim |
| `sql/appendix-a-postgres.sql` | Appendix A, verbatim (baseline) |
| `sql/appendix-b-postgres-defects.sql` | Appendix B, verbatim (defects, target only) |
| `expected.json` | Answer key (section 4.2), with F1 and F2 applied |
| `model.ts` | Baseline parsed from Appendix A, Appendix B modelled in TypeScript |

`docker compose up -d` loads them through `fixtures/target-mysql/02_cross_engine_customers.sql`
(database `dvt_xe_source`) and `fixtures/target/02_cross_engine_customers.sql` (databases
`dvt_xe_baseline` for Run 1 and `dvt_xe_defects` for Run 2). Containers created before these files
existed need `docker compose up -d --force-recreate --renew-anon-volumes fixture-target-pg fixture-target-mysql`.

Tests: `src/lib/compare/cross-engine-customers.test.ts` (pure, both row orders) and
`test/integration/cross-engine-customers.test.ts` (real drivers; also checks the databases match `model.ts`).

## Answer key, Run 2

| Check | Defects | Why |
|-------|---------|-----|
| customers_row_count | 1 VALUE_MISMATCH | 25 vs 24 (single-row aggregate; MySQL `COUNT(*)` vs PostgreSQL bigint `count(*)`). |
| customers_full_compare | 3 MISSING_IN_TARGET, 1 MISSING_IN_SOURCE, 1 DUPLICATE_KEY, 8 VALUE_MISMATCH | 7, 19, 21 dropped; 26 extra; 10 loaded twice (1 vs 2, excluded from value comparison); D6–D13 (3 email, 5 phone, 12 trailing space, 16 accent, 20 case, 22 NULL, 24 city and state). Row counts 25 vs 24 are figures, not a defect. |

Total 14 defects. Without trim or case-insensitive options, D8 and D10 are real differences.

## Section 7 of the test report: where each suggested fixture is tested

`test/integration/cross-engine-variants.test.ts` re-runs this fixture on the real engines with each
option, stated as a change to the Run 2 answer key above. `checks/types/` and the `sample_customers`
tables (`fixtures/target-mysql/03_…` in `dvt_xe_source`, `fixtures/target/03_…` in `dvt_xe_types`,
whose default time zone is America/New_York) cover the type rows.

| Section 7 row | Expected | Test |
|---|---|---|
| `@trim` | Only D8 disappears | cross-engine-variants |
| `@case_insensitive` | Only D10 disappears | cross-engine-variants |
| `@ignore: email` | D6 and D10 disappear; duplicate key 10 still reported | cross-engine-variants |
| `@tolerance` and decimals | `10.50` = `10.5`; `100.004` vs `100.00` passes at 0.01, fails at 0.001 | cross-engine-variants (types) |
| Dates and time zones | DATETIME = TIMESTAMP; MySQL TIMESTAMP = TIMESTAMPTZ for instants written in New York time; DATE = DATE | cross-engine-variants (types) |
| Booleans | `TINYINT(1)` 1/0 vs `boolean` true/false **is** a difference (SPEC §8.3: never auto-converted); cast in SQL and it passes | cross-engine-variants (types) |
| NULL vs empty string | `''` vs NULL is a difference | cross-engine-variants (types); `compare.test.ts` |
| Column name case and order | Same defects as Run 2 | cross-engine-variants |
| Keyless mode | 10 rows only in source, 9 only in target, each ×1, plus row count 25 vs 24 | cross-engine-variants |
| Couldn't run | Missing table (target) and syntax error (source): that check is an error on the right side, the other check still compares | cross-engine-variants; `runs.test.ts` |
| Upload validation | DML/DDL rejected; keywords in comments, strings and identifiers like `updated_at` accepted | `src/lib/sql-parser/parser.test.ts` (blocked keywords) |
| Read-only transactions | A side-effecting function inside a SELECT fails | `connectors.test.ts` (read-only) |
| Limits | Row cap flags truncation; stored defects capped with the total kept; print shows the first N | `connectors.test.ts` (limits), `compare.test.ts`, `e2e/verify.spec.ts` (10k defects) |
| Duplicate keys on the source side | Sides swapped: every defect mirrors, duplicate 10 is 2 vs 1 | cross-engine-variants |
| SSH tunnel, SQL Server, Snowflake | | `connectors.test.ts` (SSH tunnel, fixtures end to end), `snowflake.test.ts` (needs an account) |
| Scheduling | Overlap skipped; interrupted runs recovered | `runs.test.ts` |
