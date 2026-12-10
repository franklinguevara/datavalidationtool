-- DVT fixture: Oracle (23ai Free, FREEPDB1). Generated from fixtures/cross-engine-customers/sql/
-- appendix-a-postgres.sql with Appendix B applied: the test report 1650 target, in Oracle, so
-- MySQL -> Oracle can be checked against fixtures/cross-engine-customers/expected.json (Run 2).
-- Plus sample_customers for Oracle type conversions. Owner DVT_OWNER; DVT_READER may only SELECT.
-- Runs once, as SYSDBA, when the container is first created (docker compose --profile oracle up -d).
ALTER SESSION SET CONTAINER = FREEPDB1;
CREATE USER dvt_owner IDENTIFIED BY "Owner-Ora-pw-2026" QUOTA UNLIMITED ON USERS;
GRANT CREATE SESSION, CREATE TABLE, CREATE PROCEDURE TO dvt_owner;
CREATE USER dvt_reader IDENTIFIED BY "Reader-Ora-pw-2026";
GRANT CREATE SESSION TO dvt_reader;

-- The defects table has no primary key: customer 10 is loaded twice (D5).
CREATE TABLE dvt_owner.customers (
  id              NUMBER(10)     NOT NULL,
  first_name      VARCHAR2(50)   NOT NULL,
  last_name       VARCHAR2(50)   NOT NULL,
  email           VARCHAR2(255)  NOT NULL,
  phone           VARCHAR2(25)   NOT NULL,
  street_address  VARCHAR2(120)  NOT NULL,
  city            VARCHAR2(60)   NOT NULL,
  state           CHAR(2)        NOT NULL,
  postal_code     VARCHAR2(10),
  country         CHAR(2)        NOT NULL
);
INSERT INTO dvt_owner.customers (id, first_name, last_name, email, phone, street_address, city, state, postal_code, country) VALUES
  (1, 'Ana', 'García', 'ana.garcia@example.com', '+1-212-555-0101', '742 Maple Avenue, Apt 3B', 'New York', 'NY', '10027', 'US'),
  (2, 'Benjamin', 'Carter', 'ben.carter@example.com', '+1-312-555-0102', '1180 Lakeshore Drive', 'Chicago', 'IL', '60611', 'US'),
  (3, 'Chloé', 'Dubois', 'chloe.dubois@example.org', '+1-415-555-0103', '58 Russian Hill Lane', 'San Francisco', 'CA', '94109', 'US'),
  (4, 'Daniel', 'O''Connor', 'daniel.oconnor@example.com', '+1-617-555-0104', '22 Beacon Street, Unit 7', 'Boston', 'MA', '02108', 'US'),
  (5, 'Emily', 'Nguyen', 'emily.nguyen@example.net', '+1-713-555-0105', '9034 Westheimer Road', 'Houston', 'TX', '77063', 'US'),
  (6, 'Fernando', 'Ramírez', 'fernando.ramirez@example.com', '+1-305-555-0106', '3400 Coral Way', 'Miami', 'FL', '33145', 'US'),
  (7, 'Grace', 'Kim', 'grace.kim@example.com', '+1-206-555-0107', '1515 Pine Street, Suite 400', 'Seattle', 'WA', '98101', 'US'),
  (8, 'Hassan', 'Ali', 'hassan.ali@example.org', '+1-313-555-0108', '455 Woodward Avenue', 'Detroit', 'MI', '48226', 'US'),
  (9, 'Isabella', 'Rossi', 'isabella.rossi@example.com', '+1-215-555-0109', '210 Chestnut Street', 'Philadelphia', 'PA', '19106', 'US'),
  (10, 'James', 'Thompson', 'james.thompson@example.net', '+1-404-555-0110', '77 Peachtree Center Ave', 'Atlanta', 'GA', '30303', 'US'),
  (11, 'Katarzyna', 'Nowak', 'kasia.nowak@example.com', '+1-773-555-0111', '2650 N Milwaukee Ave', 'Chicago', 'IL', '60647', 'US'),
  (12, 'Liam', 'Murphy', 'liam.murphy@example.com', '+1-503-555-0112', '815 SW Alder Street', 'Portland', 'OR', '97205', 'US'),
  (13, 'María José', 'Hernández', 'mariajose.hernandez@example.org', '+1-602-555-0113', '4120 E Camelback Road', 'Phoenix', 'AZ', '85018', 'US'),
  (14, 'Noah', 'Williams', 'noah.williams@example.com', '+1-615-555-0114', '300 Broadway, Floor 2', 'Nashville', 'TN', '37201', 'US'),
  (15, 'Olivia', 'Brown', 'olivia.brown@example.net', '+1-303-555-0115', '1600 Glenarm Place', 'Denver', 'CO', '80202', 'US'),
  (16, 'Pierre', 'Lefèvre', 'pierre.lefevre@example.com', '+1-504-555-0116', '925 Royal Street', 'New Orleans', 'LA', '70116', 'US'),
  (17, 'Quinn', 'Anderson', 'quinn.anderson@example.org', '+1-612-555-0117', '50 S 6th Street, Apt 1203', 'Minneapolis', 'MN', '55402', 'US'),
  (18, 'Rahul', 'Sharma', 'rahul.sharma@example.com', '+1-408-555-0118', '2001 Gateway Place', 'San Jose', 'CA', '95110', 'US'),
  (19, 'Sofia', 'Martins', 'sofia.martins@example.com', '+1-702-555-0119', '3770 S Las Vegas Blvd', 'Las Vegas', 'NV', '89109', 'US'),
  (20, 'Thomas', 'Müller', 'thomas.mueller@example.net', '+1-512-555-0120', '600 Congress Avenue', 'Austin', 'TX', '78701', 'US'),
  (21, 'Uma', 'Patel', 'uma.patel@example.com', '+1-919-555-0121', '421 Fayetteville Street', 'Raleigh', 'NC', '27601', 'US'),
  (22, 'Victor', 'Chen', 'victor.chen@example.org', '+1-858-555-0122', '8910 University Center Ln', 'San Diego', 'CA', '92122', 'US'),
  (23, 'Wendy', 'Jackson', 'wendy.jackson@example.com', '+1-816-555-0123', '1100 Main Street', 'Kansas City', 'MO', '64105', 'US'),
  (24, 'Xavier', 'Dupont', 'xavier.dupont@example.com', '+1-801-555-0124', '175 S Main Street, Suite 900', 'Salt Lake City', 'UT', '84111', 'US'),
  (25, 'Zoë', 'Fischer', 'zoe.fischer@example.net', '+1-907-555-0125', '3201 C Street', 'Anchorage', 'AK', '99503', 'US');

-- Appendix B, unchanged apart from the schema name.
DELETE FROM dvt_owner.customers WHERE id IN (7, 19, 21);
INSERT INTO dvt_owner.customers (id, first_name, last_name, email, phone, street_address, city, state, postal_code, country)
VALUES (26, 'Yuki', 'Tanaka', 'yuki.tanaka@example.com', '+1-808-555-0126', '1450 Ala Moana Blvd', 'Honolulu', 'HI', '96814', 'US');
INSERT INTO dvt_owner.customers (id, first_name, last_name, email, phone, street_address, city, state, postal_code, country)
VALUES (10, 'James', 'Thompson', 'james.thompson2@example.net', '+1-404-555-0110', '77 Peachtree Center Ave', 'Atlanta', 'GA', '30303', 'US');
UPDATE dvt_owner.customers SET email = 'chloe.dubios@example.org'      WHERE id = 3;
UPDATE dvt_owner.customers SET phone = '(713) 555-0105'                WHERE id = 5;
UPDATE dvt_owner.customers SET city = 'Portland '                      WHERE id = 12;
UPDATE dvt_owner.customers SET last_name = 'Lefevre'                   WHERE id = 16;
UPDATE dvt_owner.customers SET email = 'Thomas.Mueller@example.net'    WHERE id = 20;
UPDATE dvt_owner.customers SET postal_code = NULL                      WHERE id = 22;
UPDATE dvt_owner.customers SET city = 'Las Vegas', state = 'NV'        WHERE id = 24;

-- Types: DATE always carries a time; TIMESTAMP is wall clock; TIMESTAMP WITH TIME ZONE an instant;
-- Oracle stores '' as NULL; BOOLEAN is new in 23ai; NUMBER keeps the scale it is given.
CREATE TABLE dvt_owner.sample_customers (
  id          NUMBER(10) PRIMARY KEY,
  name        VARCHAR2(50) NOT NULL,
  middle_name VARCHAR2(50),
  is_active   BOOLEAN,
  birth_date  DATE,
  created_at  TIMESTAMP,
  updated_at  TIMESTAMP WITH TIME ZONE,
  balance     NUMBER,
  credit      NUMBER(10,2),
  ratio       BINARY_DOUBLE,
  notes       CLOB,
  raw_bytes   RAW(4)
);
INSERT INTO dvt_owner.sample_customers VALUES
  (1, 'Ana', '', TRUE, DATE '1990-05-01', TIMESTAMP '2024-01-15 09:30:00', TIMESTAMP '2024-03-10 01:30:00 America/New_York', 10.5, 100.00, 0.1, 'long text', HEXTORAW('DEADBEEF')),
  (2, 'Benjamin', 'Lee', FALSE, TO_DATE('1985-12-31 18:45:00', 'YYYY-MM-DD HH24:MI:SS'), TIMESTAMP '2024-07-04 23:59:59.123', TIMESTAMP '2024-07-04 12:00:00 America/New_York', 0, 5, -2.5, NULL, NULL),
  (3, 'Chloé', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
COMMIT;

GRANT SELECT ON dvt_owner.customers TO dvt_reader;
GRANT SELECT ON dvt_owner.sample_customers TO dvt_reader;

-- For the read-only test: a function that writes, callable from a SELECT by anyone.
CREATE TABLE dvt_owner.audit_trail (note VARCHAR2(100));
CREATE OR REPLACE FUNCTION dvt_owner.write_note RETURN NUMBER AS
  PRAGMA AUTONOMOUS_TRANSACTION;
BEGIN
  INSERT INTO dvt_owner.audit_trail VALUES ('written through DVT');
  COMMIT;
  RETURN 1;
END;
/
CREATE OR REPLACE FUNCTION dvt_owner.write_note_in_tx RETURN NUMBER AS
BEGIN
  INSERT INTO dvt_owner.audit_trail VALUES ('written in the transaction');
  RETURN 1;
END;
/
GRANT EXECUTE ON dvt_owner.write_note_in_tx TO dvt_reader;
GRANT SELECT ON dvt_owner.audit_trail TO dvt_reader;
