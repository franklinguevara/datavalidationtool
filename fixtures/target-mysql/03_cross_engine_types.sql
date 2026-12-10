-- DVT fixture: cross-engine types (test report 1650 §7: dates and time zones, booleans, decimals and
-- tolerance, NULL vs empty string). SOURCE side, MySQL. The PostgreSQL side is
-- fixtures/target/03_cross_engine_types.sql; the answer key is in
-- test/integration/cross-engine-variants.test.ts.
--   created_at  DATETIME: wall clock, no zone (read as UTC).
--   updated_at  TIMESTAMP: an instant, written here in a non-UTC session time zone.
--   is_active   TINYINT(1): MySQL's "boolean" (1/0), never auto-converted (SPEC §8.3).
--   balance     10.50 here, 10.5 on PostgreSQL: equal as decimals.
--   credit      100.004 here, 100.00 on PostgreSQL: equal within 0.01, not within 0.001.
--   middle_name '' here, NULL on PostgreSQL: always a difference.
SET NAMES utf8mb4;
USE dvt_xe_source;
DROP TABLE IF EXISTS sample_customers;
CREATE TABLE sample_customers (
  id           INT           NOT NULL PRIMARY KEY,
  name         VARCHAR(50)   NOT NULL,
  middle_name  VARCHAR(50)   NULL,
  is_active    TINYINT(1)    NULL,
  birth_date   DATE          NULL,
  created_at   DATETIME      NULL,
  updated_at   TIMESTAMP     NULL,
  balance      DECIMAL(10,2) NULL,
  credit       DECIMAL(10,3) NULL
);
-- Instants written as New York local time: EST (-05:00) in winter, EDT (-04:00) in summer.
SET time_zone = '-05:00';
INSERT INTO sample_customers VALUES
  (1, 'Ana',      '',    1,    '1990-05-01', '2024-01-15 09:30:00', '2024-03-10 01:30:00', 10.50, 100.004),
  (3, 'Chloé',    NULL,  NULL, NULL,         NULL,                  NULL,                  NULL,  NULL);
SET time_zone = '-04:00';
INSERT INTO sample_customers VALUES
  (2, 'Benjamin', 'Lee', 0,    '1985-12-31', '2024-07-04 23:59:59', '2024-07-04 12:00:00', 0.00,  5.000);
SET time_zone = '+00:00';

GRANT SELECT ON dvt_xe_source.* TO 'dvt_reader'@'%';
