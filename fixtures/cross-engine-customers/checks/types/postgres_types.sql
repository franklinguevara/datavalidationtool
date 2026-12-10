-- Test report 1650 §7: dates, booleans, decimals and NULL vs '' (target: PostgreSQL).

-- @check: types_as_stored
-- @description: Every column as stored; only is_active (1/0 vs true/false) and middle_name ('' vs NULL) differ
-- @key: id
SELECT id, name, middle_name, is_active, birth_date, created_at, updated_at, balance
FROM sample_customers
ORDER BY id;

-- @check: booleans_cast
-- @description: Booleans cast to the same representation in SQL compare equal
-- @key: id
SELECT id, is_active::int AS is_active
FROM sample_customers;

-- @check: credit_within_cent
-- @key: id
-- @tolerance: 0.01
SELECT id, credit FROM sample_customers;

-- @check: credit_within_tenth_cent
-- @key: id
-- @tolerance: 0.001
SELECT id, credit FROM sample_customers;
