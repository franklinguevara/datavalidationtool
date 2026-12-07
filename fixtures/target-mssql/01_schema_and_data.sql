-- DVT fixture: TARGET database (SQL Server) — same data as fixtures/target (cross-engine test).
IF DB_ID('dvt_target') IS NULL CREATE DATABASE dvt_target;
GO
USE dvt_target;
GO
CREATE TABLE clients (
  client_id    INT PRIMARY KEY,
  first_name   NVARCHAR(100) NOT NULL,
  last_name    NVARCHAR(100) NOT NULL,
  email        NVARCHAR(200) NOT NULL,
  phone_number NVARCHAR(50),
  balance      DECIMAL(14,2) NOT NULL,
  updated_at   DATETIME2(0) NOT NULL
);

INSERT INTO clients VALUES
 (1,  'Alice',   'Smith',  'alice@example.com',     '555-0101', 1200.00, '2026-02-01 00:00:00'),
 (2,  'Bob',     'Jones',  'bob@example.com',       '555-0102',  350.50, '2026-02-01 00:00:00'),
 (3,  'Carla',   'Diaz',   'carla.diaz@example.com','555-0103',    0.00, '2026-02-01 00:00:00'),
 (4,  'Dan',     'Brown',  'dan@example.com',       '555-0104',   99.99, '2026-02-01 00:00:00'),
 (5,  'Eve',     'Taylor', 'eve@example.com',       '555-0105',  255.00, '2026-02-01 00:00:00'),
 (6,  'Frank',   'Miller', 'frank@example.com',     '555-0106',   10.10, '2026-02-01 00:00:00'),
 (9,  '  Ana  ', 'Lopez',  'ana@example.com',       '555-0109',  880.80, '2026-02-01 00:00:00'),
 (10, 'Jon',     'Clark',  'jon@example.com',       '555-0110',   42.00, '2026-02-01 00:00:00'),
 (11, 'Kim',     'Lee',    'kim@example.com',       '555-0111',   13.00, '2026-02-01 00:00:00');

CREATE TABLE orders (
  order_id      INT PRIMARY KEY,
  client_id     INT NOT NULL,
  status        NVARCHAR(20) NOT NULL,
  amount_total  DECIMAL(14,3) NOT NULL,
  created_at    DATETIME2(0) NOT NULL
);

INSERT INTO orders VALUES
 (1,  1, 'shipped',   100.000, '2026-01-05 10:00:00'),
 (2,  2, 'shipped',   250.500, '2026-01-12 11:30:00'),
 (3,  3, 'pending',    75.250, '2026-01-20 09:15:00'),
 (4,  4, 'shipped',   300.000, '2026-02-02 14:00:00'),
 (5,  5, 'cancelled',  50.000, '2026-02-10 16:45:00'),
 (6,  6, 'shipped',   125.755, '2026-02-18 08:00:00'),
 (7,  1, 'pending',   210.100, '2026-02-25 12:00:00'),
 (8,  2, 'shipped',    99.990, '2026-03-03 10:10:00'),
 (9,  3, 'cancelled', 450.000, '2026-03-09 13:20:00'),
 (10, 4, 'cancelled',  20.000, '2026-03-15 17:00:00'),
 (11, 5, 'shipped',    60.400, '2026-03-21 18:30:00');

CREATE TABLE products (
  sku          NVARCHAR(20) NOT NULL,
  name         NVARCHAR(100) NOT NULL,
  price        DECIMAL(10,4) NOT NULL,
  description  NVARCHAR(200),
  created_at   DATETIME2(3) NOT NULL
);

INSERT INTO products VALUES
 ('P-001', 'Widget',    10.5000, 'Basic widget', '2025-06-01 08:00:00.000'),
 ('P-002', 'Gadget',    20.0000, 'Gadget',       '2025-06-02 09:30:00.123'),
 ('P-003', 'Gizmo',      5.2500, 'Gizmo',        '2025-06-03 23:59:59.999'),
 ('P-003', 'Gizmo',      5.2500, 'Gizmo',        '2025-06-03 23:59:59.999'),
 ('P-004', 'Doohickey',  7.0000, NULL,           '2025-06-04 00:00:00.000'),
 ('P-005', 'Thing',      1.1000, '',             '2025-06-05 12:00:00.500');

IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = 'dvt_reader')
  CREATE LOGIN dvt_reader WITH PASSWORD = 'Tgt-Mssql-pw-6d1f!', CHECK_POLICY = OFF;
GO
CREATE USER dvt_reader FOR LOGIN dvt_reader;
ALTER ROLE db_datareader ADD MEMBER dvt_reader;
GO
