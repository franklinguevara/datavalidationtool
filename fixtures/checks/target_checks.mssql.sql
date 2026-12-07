-- DVT fixture checks — TARGET (SQL Server). Same check names and expectations as target_checks.sql.

-- @check: customers_row_count
SELECT COUNT(*) AS total FROM dbo.clients;

-- @check: customers_full_compare
SELECT client_id AS customer_id, first_name, last_name, email, balance, updated_at
FROM dbo.clients;

-- @check: customer_contacts
SELECT client_id AS customer_id, phone_number FROM dbo.clients WHERE client_id <= 2;

-- @check: orders_by_month
SELECT FORMAT(created_at, 'yyyy-MM') AS order_month,
       COUNT(*)          AS orders,
       SUM(amount_total) AS revenue
FROM dbo.orders
GROUP BY FORMAT(created_at, 'yyyy-MM');

-- @check: order_status_distribution
SELECT status, COUNT(*) AS n
FROM dbo.orders
GROUP BY status;

-- @check: revenue_total
SELECT SUM(amount_total) AS revenue FROM dbo.orders;

-- @check: products_by_sku
SELECT sku, name, price, description, created_at FROM dbo.products;

-- @check: legacy_disabled_check
SELECT 1 AS one;
