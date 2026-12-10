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
