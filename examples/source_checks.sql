-- DVT checks file — SOURCE database (PostgreSQL example)
-- Each check starts with "-- @check: <name>" and contains exactly one SELECT/WITH statement.
-- The TARGET file must contain the same check names (SQL may differ per engine/schema).

-- @check: customers_row_count
-- @description: Total number of customers must match
SELECT COUNT(*) AS total FROM customers;

-- @check: customers_full_compare
-- @description: Every customer row must match on all business columns
-- @key: customer_id
-- @ignore: updated_at
-- @trim
SELECT customer_id,
       first_name,
       last_name,
       email,
       balance,
       updated_at
FROM customers;

-- @check: orders_by_month
-- @description: Order count and revenue per month
-- @key: order_month
-- @tolerance: 0.01
SELECT TO_CHAR(DATE_TRUNC('month', created_at), 'YYYY-MM') AS order_month,
       COUNT(*)                                            AS orders,
       SUM(total_amount)                                   AS revenue
FROM orders
GROUP BY 1;

-- @check: order_status_distribution
-- @description: Count of orders per status (keyless multiset compare)
SELECT status, COUNT(*) AS n
FROM orders
GROUP BY status;

-- @check: revenue_total
-- @description: Grand total revenue (single-row aggregate, tolerance applies)
-- @tolerance: 0.01
SELECT SUM(total_amount) AS revenue FROM orders;
