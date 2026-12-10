-- Defect set v1: applied to the TARGET only (PostgreSQL, table customers).
-- The legacy MySQL `clients` table stays clean, so every difference below is a known,
-- intended defect that DVT should report. See section 4.2 for the answer key.
--
-- Apply as the table owner after loading Appendix A. Restore by reloading Appendix A.
SET client_encoding = 'UTF8';
BEGIN;

-- Allow duplicate keys and NULLs, as a sloppy migration load might.
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_pkey;
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_email_key;
ALTER TABLE customers ALTER COLUMN postal_code DROP NOT NULL;

-- D1-D3  Missing in target: rows dropped by the migration
DELETE FROM customers WHERE id IN (7, 19, 21);

-- D4     Extra in target: a row that never existed in legacy
INSERT INTO customers (id, first_name, last_name, email, phone, street_address, city, state, postal_code, country)
VALUES (26, 'Yuki', 'Tanaka', 'yuki.tanaka@example.com', '+1-808-555-0126', '1450 Ala Moana Blvd', 'Honolulu', 'HI', '96814', 'US');

-- D5     Duplicate key: customer 10 loaded twice
INSERT INTO customers (id, first_name, last_name, email, phone, street_address, city, state, postal_code, country)
VALUES (10, 'James', 'Thompson', 'james.thompson2@example.net', '+1-404-555-0110', '77 Peachtree Center Ave', 'Atlanta', 'GA', '30303', 'US');

-- D6-D13 Changed values
UPDATE customers SET email = 'chloe.dubios@example.org'      WHERE id = 3;   -- D6  typo in email
UPDATE customers SET phone = '(713) 555-0105'                WHERE id = 5;   -- D7  phone reformatted
UPDATE customers SET city = 'Portland '                      WHERE id = 12;  -- D8  trailing space (passes with trim)
UPDATE customers SET last_name = 'Lefevre'                   WHERE id = 16;  -- D9  accent lost (è -> e)
UPDATE customers SET email = 'Thomas.Mueller@example.net'    WHERE id = 20;  -- D10 case changed (passes case-insensitive)
UPDATE customers SET postal_code = NULL                      WHERE id = 22;  -- D11 value became NULL
UPDATE customers SET city = 'Las Vegas', state = 'NV'        WHERE id = 24;  -- D12-D13 two columns in one row

COMMIT;
