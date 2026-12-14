-- DVT fixture: time-window checks — TARGET (PostgreSQL). See source_window_checks.sql.

-- @check: orders_in_window
SELECT COUNT(*) AS orders, COALESCE(SUM(amount_total), 0) AS revenue
FROM orders
WHERE created_at >= {{window_start}} AND created_at < {{window_end}};

-- @check: customers_row_count
SELECT COUNT(*) AS total FROM clients;
