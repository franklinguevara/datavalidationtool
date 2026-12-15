-- Flow health fixture (SPEC_FLOW_HEALTH §12): an Ascend-like system and a SmartDrops-like bridge.
-- SYNTHETIC: table and column names are invented for the test and are NOT the real Ascend or SmartDrops
-- schemas (see docs/flow-health-schema-notes.md for those). Scenarios: fixtures/flows/README.md.
-- Times are hours after 2026-12-01 00:00 (UTC wall clock); the test runs the monitor at fake clock hours.
CREATE FUNCTION public.flow_h(n numeric) RETURNS timestamp LANGUAGE sql IMMUTABLE AS $$ SELECT TIMESTAMP '2026-12-01 00:00:00' + n * INTERVAL '1 hour' $$;

CREATE SCHEMA flow_ascend;
CREATE TABLE flow_ascend.orders (ascend_order_no text PRIMARY KEY, created_at timestamp NOT NULL, customer_number text, driver_id text);
CREATE TABLE flow_ascend.dispatch_assignments (ascend_order_no text, assigned_at timestamp);
CREATE TABLE flow_ascend.deliveries (ascend_order_no text, delivery_ticket text, delivered_at timestamp, net_gallons numeric(12,2));
CREATE TABLE flow_ascend.completions (ascend_order_no text, completed_at timestamp);
CREATE TABLE flow_ascend.cancellations (ascend_order_no text, cancelled_at timestamp);
CREATE TABLE flow_ascend.corrections (ascend_order_no text, corrected_at timestamp);

INSERT INTO flow_ascend.orders VALUES
  ('A1', flow_h(0), 'C1', 'DRV-7'), ('A2', flow_h(0), 'C2', 'DRV-2'), ('A3', flow_h(1), 'C3', 'DRV-3'),
  ('A4', flow_h(2), 'C4', 'DRV-4'), ('A5', flow_h(2), 'C5', 'DRV-5'), ('A6', flow_h(2), 'C6', 'DRV-6'),
  ('A7', flow_h(2), 'C7', 'DRV-1'), ('A8', flow_h(3), 'C8', 'DRV-8'), ('A9', flow_h(4), 'C9', 'DRV-9');
INSERT INTO flow_ascend.dispatch_assignments VALUES
  ('A1', flow_h(2)), ('A3', flow_h(3)), ('A4', flow_h(3)), ('A5', flow_h(3)), ('A6', flow_h(3)), ('A6', flow_h(30)),
  ('A8', flow_h(4)), ('A9', flow_h(5));
INSERT INTO flow_ascend.deliveries VALUES
  ('A1', 'T1', flow_h(10), 1000), ('A4', 'T41', flow_h(20), 600), ('A4', 'T42', flow_h(22), 400),
  ('A5', 'T51', flow_h(20), 600), ('A5', 'T52', flow_h(21), 400), ('A6', 'T61', flow_h(53), 500), ('A8', 'T81', flow_h(10), 800);
INSERT INTO flow_ascend.completions VALUES
  ('A1', flow_h(11)), ('A4', flow_h(23)), ('A5', flow_h(23)), ('A6', flow_h(53.5)), ('A8', flow_h(11));
INSERT INTO flow_ascend.cancellations VALUES ('A7', flow_h(5));

CREATE SCHEMA flow_smartdrops;
CREATE TABLE flow_smartdrops.orders (smartdrops_order_id text PRIMARY KEY, ascend_order_no text, ve_order_id text, ve_assigned_at timestamp, created_at timestamp, worked_in_vertrax boolean, region text);
CREATE TABLE flow_smartdrops.id_translation (map_name text, ascend_value text, ve_value text);
INSERT INTO flow_smartdrops.orders VALUES
  ('K1', 'A1', 'V1', flow_h(10/60.0), flow_h(0), false, 'Alaska'), ('K2', 'A2', NULL, NULL, flow_h(0), false, 'Alaska'),
  ('K3', 'A3', 'V3', flow_h(1 + 5/60.0), flow_h(1), false, 'Puerto Rico'), ('K4', 'A4', 'V4', flow_h(2 + 5/60.0), flow_h(2), false, 'West Coast'),
  ('K5', 'A5', 'V5', flow_h(2 + 5/60.0), flow_h(2), false, 'West Coast'), ('K6', 'A6', 'V6', flow_h(2 + 5/60.0), flow_h(2), false, 'Puerto Rico'),
  ('K7', 'A7', 'V7', flow_h(2 + 5/60.0), flow_h(2), false, 'Alaska'), ('K8', 'A8', 'V8', flow_h(3 + 5/60.0), flow_h(3), false, 'West Coast'),
  ('K9', 'A9', 'V9', flow_h(4 + 5/60.0), flow_h(4), false, 'Puerto Rico');
INSERT INTO flow_smartdrops.id_translation VALUES ('driver', 'DRV-7', 'D0007');

-- K17 (fixed after triage): SmartDrops records the Vertrax order ID only at 53.5h → Broken at 52h, Healthy at 54h.
INSERT INTO flow_ascend.orders VALUES ('A17', flow_h(40), 'C17', 'DRV-17');
INSERT INTO flow_ascend.dispatch_assignments VALUES ('A17', flow_h(42));
INSERT INTO flow_ascend.deliveries VALUES ('A17', 'T171', flow_h(60), 800);
INSERT INTO flow_ascend.completions VALUES ('A17', flow_h(61));
INSERT INTO flow_smartdrops.orders VALUES ('K17', 'A17', 'V17', flow_h(53.5), flow_h(40), false, 'Darwin');

-- Clean orders (K10–K16): both systems agree on every value and every stage is on time (fixtures/flows/README.md).
INSERT INTO flow_ascend.orders VALUES
  ('A10', flow_h(30), 'C10', 'DRV-10'), ('A11', flow_h(40), 'C11', 'DRV-11'), ('A12', flow_h(50), 'C12', 'DRV-12'),
  ('A13', flow_h(53), 'C13', 'DRV-13'), ('A14', flow_h(20), 'C14', 'DRV-14'), ('A15', flow_h(25), 'C15', 'DRV-15'),
  ('A16', flow_h(45), 'C16', 'DRV-16');
INSERT INTO flow_ascend.dispatch_assignments VALUES
  ('A10', flow_h(31)), ('A11', flow_h(42)), ('A12', flow_h(51)), ('A13', flow_h(60)), ('A14', flow_h(21)), ('A15', flow_h(26)), ('A16', flow_h(46));
INSERT INTO flow_ascend.deliveries VALUES
  ('A10', 'T101', flow_h(40), 1200), ('A11', 'T111', flow_h(53), 900), ('A13', 'T131', flow_h(75), 650),
  ('A14', 'T141', flow_h(30), 500), ('A14', 'T142', flow_h(31), 300), ('A15', 'T151', flow_h(39), 450), ('A16', 'T161', flow_h(50), 700);
INSERT INTO flow_ascend.completions VALUES
  ('A10', flow_h(41)), ('A11', flow_h(54.8)), ('A13', flow_h(76)), ('A14', flow_h(32)), ('A15', flow_h(40)), ('A16', flow_h(51));
INSERT INTO flow_smartdrops.orders VALUES
  ('K10', 'A10', 'V10', flow_h(30 + 5/60.0), flow_h(30), false, 'Darwin'), ('K11', 'A11', 'V11', flow_h(40 + 5/60.0), flow_h(40), false, 'West Coast'),
  ('K12', 'A12', 'V12', flow_h(50 + 5/60.0), flow_h(50), false, 'Alaska'), ('K13', 'A13', 'V13', flow_h(53 + 5/60.0), flow_h(53), false, 'Puerto Rico'),
  ('K14', 'A14', 'V14', flow_h(20 + 5/60.0), flow_h(20), false, 'Darwin'), ('K15', 'A15', 'V15', flow_h(25 + 5/60.0), flow_h(25), true, 'West Coast'),
  ('K16', 'A16', 'V16', flow_h(45 + 5/60.0), flow_h(45), false, 'Darwin');

GRANT USAGE ON SCHEMA flow_ascend, flow_smartdrops TO dvt_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA flow_ascend, flow_smartdrops TO dvt_reader;
