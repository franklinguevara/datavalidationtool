-- @check: customers_row_count
-- @description: Legacy and new system hold the same number of customer records
SELECT COUNT(*) AS row_count
FROM customers;

-- @check: customers_full_compare
-- @description: Every customer row must match on all business columns
-- @key: customer_id
SELECT
  id             AS customer_id,
  first_name,
  last_name,
  email,
  phone,
  street_address,
  city,
  state,
  postal_code,
  country
FROM customers
ORDER BY id;
