-- DVT fixture: cross-engine types, TARGET side (PostgreSQL); see fixtures/target-mysql/03_….
-- The database's default time zone is deliberately not UTC: DVT must read instants the same way.
CREATE DATABASE dvt_xe_types;
ALTER DATABASE dvt_xe_types SET timezone TO 'America/New_York';

\connect dvt_xe_types
SET TIME ZONE 'America/New_York';
CREATE TABLE sample_customers (
  id           integer      PRIMARY KEY,
  name         varchar(50)  NOT NULL,
  middle_name  varchar(50),
  is_active    boolean,
  birth_date   date,
  created_at   timestamp,
  updated_at   timestamptz,
  balance      numeric,
  credit       numeric(10,2)
);
-- updated_at: the same New York wall-clock times as the MySQL side, so the same instants.
INSERT INTO sample_customers VALUES
  (1, 'Ana',      NULL,  true,  '1990-05-01', '2024-01-15 09:30:00', '2024-03-10 01:30:00', 10.5, 100.00),
  (2, 'Benjamin', 'Lee', false, '1985-12-31', '2024-07-04 23:59:59', '2024-07-04 12:00:00', 0,    5),
  (3, 'Chloé',    NULL,  NULL,  NULL,         NULL,                  NULL,                  NULL, NULL);
GRANT USAGE ON SCHEMA public TO dvt_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO dvt_reader;
