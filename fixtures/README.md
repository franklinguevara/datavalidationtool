# Fixtures

`docker compose up -d` seeds the source and target databases from these folders.
`fixtures/checks/source_checks.sql` is paired with the target checks file for the engine under test.
Every target engine must produce `fixtures/expected.json`.

## How the expected defects arise

| Check | Defects | Why |
|-------|---------|-----|
| customers_row_count | 1 VALUE_MISMATCH | 10 vs 9 customers (single-row aggregate). |
| customers_full_compare | 2 MISSING_IN_TARGET, 1 MISSING_IN_SOURCE, 2 VALUE_MISMATCH | Customers 7, 8 missing; 11 extra; 3 email changed; 5 balance 250.00→255.00; 9 `'  Ana  '` equals `'Ana'` thanks to `@trim`; `updated_at` ignored. |
| customer_contacts | 2 SCHEMA_MISMATCH | `phone` missing in target, unexpected `phone_number` in target. |
| orders_by_month | 2 VALUE_MISMATCH | 2026-03: order 12 missing → orders 5→4 and revenue 663.72→630.39. 2026-02 differs by 0.005 (order 6 = 125.755) which is within `@tolerance: 0.01`. |
| order_status_distribution | 3 MISSING_IN_TARGET, 3 MISSING_IN_SOURCE | Source (shipped 7, pending 3, cancelled 2) vs target (shipped 6, pending 2, cancelled 3): no row matches. |
| revenue_total | 1 VALUE_MISMATCH | 1775.32 vs 1741.995. |
| products_by_sku | 1 DUPLICATE_KEY, 1 VALUE_MISMATCH | P-003 duplicated in target (1 vs 2, not value-compared); P-005 description NULL vs `''`. Prices `10.50` vs `10.5000` are equal; ms timestamps equal; P-004 NULL vs NULL equal. |
| legacy_disabled_check | — | `@disabled`: not executed. |

Total: 7 checks run, all FAIL, 19 defects. Run status `FAILED`.
Keyed checks report different row counts as figures, not as a `ROW_COUNT_MISMATCH` defect (D-096).

The cross-engine test from `docs/Test_reports/DVT-test-feedback_1650.md` has its own fixture: `cross-engine-customers/`.
