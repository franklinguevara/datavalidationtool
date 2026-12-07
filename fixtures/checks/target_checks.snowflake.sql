-- DVT fixture checks — TARGET (Snowflake). Load data first with fixtures/snowflake/setup.sql.
-- Unquoted identifiers come back UPPERCASE; DVT compares column names case-insensitively.

-- @check: customers_row_count
SELECT COUNT(*) AS total FROM clients;

-- @check: customers_full_compare
SELECT client_id AS customer_id, first_name, last_name, email, balance, updated_at
FROM clients;

-- @check: customer_contacts
SELECT client_id AS customer_id, phone_number FROM clients WHERE client_id <= 2;

-- @check: orders_by_month
SELECT TO_CHAR(DATE_TRUNC('month', created_at), 'YYYY-MM') AS order_month,
       COUNT(*)          AS orders,
       SUM(amount_total) AS revenue
FROM orders
GROUP BY 1;

-- @check: order_status_distribution
SELECT status, COUNT(*) AS n
FROM orders
GROUP BY status;

-- @check: revenue_total
SELECT SUM(amount_total) AS revenue FROM orders;

-- @check: products_by_sku
SELECT sku, name, price, description, created_at FROM products;

-- @check: legacy_disabled_check
SELECT 1 AS one;
