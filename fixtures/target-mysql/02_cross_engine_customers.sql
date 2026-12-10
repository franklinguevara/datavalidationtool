-- DVT fixture: cross-engine customers test, SOURCE side (MySQL `clients`).
-- Appendix A of docs/Test_reports/DVT-test-feedback_1650.md, MySQL variant: same data as
-- fixtures/cross-engine-customers/sql/appendix-a-postgres.sql, table `clients`, preamble SET NAMES.
-- Loaded into its own database so the fixture tables in dvt_target are untouched.
SET NAMES utf8mb4;
CREATE DATABASE dvt_xe_source CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE dvt_xe_source;
DROP TABLE IF EXISTS clients;
CREATE TABLE clients (
  id              INT           NOT NULL PRIMARY KEY,
  first_name      VARCHAR(50)   NOT NULL,
  last_name       VARCHAR(50)   NOT NULL,
  email           VARCHAR(255)  NOT NULL UNIQUE,
  phone           VARCHAR(25)   NOT NULL,
  street_address  VARCHAR(120)  NOT NULL,
  city            VARCHAR(60)   NOT NULL,
  state           CHAR(2)       NOT NULL,
  postal_code     VARCHAR(10)   NOT NULL,
  country         CHAR(2)       NOT NULL
);
INSERT INTO clients (id, first_name, last_name, email, phone, street_address, city, state, postal_code, country) VALUES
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

GRANT SELECT ON dvt_xe_source.* TO 'dvt_reader'@'%';
