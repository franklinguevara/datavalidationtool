-- DVT fixture: time-window checks — SOURCE (PostgreSQL). SPEC_MONITORS_AND_RULES §2.4, A6.
-- {{window_start}} / {{window_end}} are the previous interval of the project's schedule, bound as
-- parameters. With a DAILY 00:30 schedule (UTC) the window is the previous calendar day:
--   run at 2026-02-19 00:45 → 2026-02-18: order 6 (125.75 source / 125.755 target, within 0.01) → PASS
--   run at 2026-03-29 00:45 → 2026-03-28: order 12 (33.33) is missing in the target            → FAIL

-- @check: orders_in_window
-- @description: Orders created in the run window
-- @tolerance: 0.01
SELECT COUNT(*) AS orders, COALESCE(SUM(total_amount), 0) AS revenue
FROM orders
WHERE created_at >= {{window_start}} AND created_at < {{window_end}};

-- @check: customers_row_count
-- @description: No placeholders: runs as before, with or without a window
SELECT COUNT(*) AS total FROM customers;
