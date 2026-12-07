-- DVT checks file — TARGET database (Snowflake example)
-- Same check names as the source file. Comparison options (@key, @ignore, @tolerance, flags)
-- are taken from the SOURCE file; repeating them here is optional.
-- Note the schema changes after migration: table "CLIENTS", column "CLIENT_ID", "AMOUNT_TOTAL".
-- Snowflake returns column names in UPPERCASE; DVT compares column names case-insensitively.

-- @check: customers_row_count
SELECT COUNT(*) AS total FROM analytics.core.clients;

-- @check: customers_full_compare
SELECT client_id   AS customer_id,
       first_name,
       last_name,
       email,
       balance,
       updated_at
FROM analytics.core.clients;

-- @check: orders_by_month
SELECT TO_CHAR(DATE_TRUNC('month', created_at), 'YYYY-MM') AS order_month,
       COUNT(*)                                            AS orders,
       SUM(amount_total)                                   AS revenue
FROM analytics.core.orders
GROUP BY 1;

-- @check: order_status_distribution
SELECT status, COUNT(*) AS n
FROM analytics.core.orders
GROUP BY status;

-- @check: revenue_total
SELECT SUM(amount_total) AS revenue FROM analytics.core.orders;
