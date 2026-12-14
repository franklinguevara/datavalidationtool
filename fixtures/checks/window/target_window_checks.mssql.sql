-- DVT fixture: time-window checks — TARGET (SQL Server). See source_window_checks.sql.

-- @check: orders_in_window
SELECT COUNT(*) AS orders, COALESCE(SUM(amount_total), 0) AS revenue
FROM dbo.orders
WHERE created_at >= {{window_start}} AND created_at < {{window_end}};

-- @check: customers_row_count
SELECT COUNT(*) AS total FROM dbo.clients;
