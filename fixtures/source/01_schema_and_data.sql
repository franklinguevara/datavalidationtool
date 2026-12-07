-- DVT fixture: SOURCE database (PostgreSQL). Seeded on first start of fixture-source-pg.
CREATE TABLE customers (
  customer_id  INTEGER PRIMARY KEY,
  first_name   TEXT NOT NULL,
  last_name    TEXT NOT NULL,
  email        TEXT NOT NULL,
  phone        TEXT,
  balance      NUMERIC(12,2) NOT NULL,
  updated_at   TIMESTAMP NOT NULL
);

INSERT INTO customers VALUES
 (1,  'Alice',  'Smith',    'alice@example.com',  '555-0101', 1200.00, '2026-01-01 10:00:00'),
 (2,  'Bob',    'Jones',    'bob@example.com',    '555-0102',  350.50, '2026-01-01 10:00:00'),
 (3,  'Carla',  'Diaz',     'carla@example.com',  '555-0103',    0.00, '2026-01-01 10:00:00'),
 (4,  'Dan',    'Brown',    'dan@example.com',    '555-0104',   99.99, '2026-01-01 10:00:00'),
 (5,  'Eve',    'Taylor',   'eve@example.com',    '555-0105',  250.00, '2026-01-01 10:00:00'),
 (6,  'Frank',  'Miller',   'frank@example.com',  '555-0106',   10.10, '2026-01-01 10:00:00'),
 (7,  'Gina',   'Wilson',   'gina@example.com',   '555-0107',  500.00, '2026-01-01 10:00:00'),
 (8,  'Hugo',   'Moore',    'hugo@example.com',   '555-0108',   75.25, '2026-01-01 10:00:00'),
 (9,  'Ana',    'Lopez',    'ana@example.com',    '555-0109',  880.80, '2026-01-01 10:00:00'),
 (10, 'Jon',    'Clark',    'jon@example.com',    '555-0110',   42.00, '2026-01-01 10:00:00');

CREATE TABLE orders (
  order_id      INTEGER PRIMARY KEY,
  customer_id   INTEGER NOT NULL,
  status        TEXT NOT NULL,
  total_amount  NUMERIC(12,2) NOT NULL,
  created_at    TIMESTAMP NOT NULL
);

INSERT INTO orders VALUES
 (1,  1, 'shipped',   100.00, '2026-01-05 10:00:00'),
 (2,  2, 'shipped',   250.50, '2026-01-12 11:30:00'),
 (3,  3, 'pending',    75.25, '2026-01-20 09:15:00'),
 (4,  4, 'shipped',   300.00, '2026-02-02 14:00:00'),
 (5,  5, 'cancelled',  50.00, '2026-02-10 16:45:00'),
 (6,  6, 'shipped',   125.75, '2026-02-18 08:00:00'),
 (7,  1, 'pending',   210.10, '2026-02-25 12:00:00'),
 (8,  2, 'shipped',    99.99, '2026-03-03 10:10:00'),
 (9,  3, 'shipped',   450.00, '2026-03-09 13:20:00'),
 (10, 4, 'cancelled',  20.00, '2026-03-15 17:00:00'),
 (11, 5, 'shipped',    60.40, '2026-03-21 18:30:00'),
 (12, 6, 'pending',    33.33, '2026-03-28 19:45:00');

CREATE TABLE products (
  sku          TEXT NOT NULL,
  name         TEXT NOT NULL,
  price        NUMERIC(10,2) NOT NULL,
  description  TEXT,
  created_at   TIMESTAMP(3) NOT NULL
);

INSERT INTO products VALUES
 ('P-001', 'Widget',    10.50, 'Basic widget', '2025-06-01 08:00:00.000'),
 ('P-002', 'Gadget',    20.00, 'Gadget',       '2025-06-02 09:30:00.123'),
 ('P-003', 'Gizmo',      5.25, 'Gizmo',        '2025-06-03 23:59:59.999'),
 ('P-004', 'Doohickey',  7.00, NULL,           '2025-06-04 00:00:00.000'),
 ('P-005', 'Thing',      1.10, NULL,           '2025-06-05 12:00:00.500');

-- Used by the read-only integration test: a SELECT that would write must fail
-- because DVT runs every query inside a READ ONLY transaction.
CREATE TABLE side_effects (id SERIAL PRIMARY KEY, at TIMESTAMP DEFAULT now());
CREATE FUNCTION dvt_side_effect() RETURNS INTEGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO side_effects DEFAULT VALUES;
  RETURN 1;
END $$;

-- Read-only user DVT connects as (SPEC §6.2: give DVT read-only DB users).
CREATE ROLE dvt_reader LOGIN PASSWORD 'src-Reader-pw-7f3a';
GRANT USAGE ON SCHEMA public TO dvt_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO dvt_reader;
GRANT EXECUTE ON FUNCTION dvt_side_effect() TO dvt_reader;
GRANT INSERT ON side_effects TO dvt_reader;
GRANT USAGE ON SEQUENCE side_effects_id_seq TO dvt_reader;
