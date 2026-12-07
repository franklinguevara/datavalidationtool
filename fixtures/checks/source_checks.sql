-- DVT fixture checks — SOURCE (PostgreSQL). Comparison options live here (source is authoritative).

-- @check: customers_row_count
-- @description: Total number of customers must match
SELECT COUNT(*) AS total FROM customers;

-- @check: customers_full_compare
-- @description: Every customer row must match on all business columns
-- @key: customer_id
-- @ignore: updated_at
-- @trim
SELECT customer_id, first_name, last_name, email, balance, updated_at
FROM customers;

-- @check: customer_contacts
-- @description: Contact columns (phone was renamed during the migration)
-- @key: customer_id
SELECT customer_id, phone FROM customers WHERE customer_id <= 2;

-- @check: orders_by_month
-- @description: Order count and revenue per month
-- @key: order_month
-- @tolerance: 0.01
SELECT TO_CHAR(DATE_TRUNC('month', created_at), 'YYYY-MM') AS order_month,
       COUNT(*)          AS orders,
       SUM(total_amount) AS revenue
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

-- @check: products_by_sku
-- @description: Product catalog (decimals with different scale, timestamps with ms, NULL vs '')
-- @key: sku
SELECT sku, name, price, description, created_at FROM products;

-- @check: legacy_disabled_check
-- @description: Kept for reference; not executed
-- @disabled
SELECT 1 AS one;
