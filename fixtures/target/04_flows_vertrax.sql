-- Flow health fixture (SPEC_FLOW_HEALTH §12): a Vertrax-like system. SYNTHETIC names, not the real
-- Vertrax schema. Scenarios: fixtures/flows/README.md. Times are hours after 2026-12-01 00:00 (UTC).
CREATE FUNCTION public.flow_h(n numeric) RETURNS timestamp LANGUAGE sql IMMUTABLE AS $$ SELECT TIMESTAMP '2026-12-01 00:00:00' + n * INTERVAL '1 hour' $$;

CREATE SCHEMA flow_vertrax;
CREATE TABLE flow_vertrax.orders (ve_order_id text PRIMARY KEY, created_at timestamp NOT NULL, customer_number text, driver_id text);
CREATE TABLE flow_vertrax.dispatch_assignments (ve_order_id text, assigned_at timestamp);
CREATE TABLE flow_vertrax.deliveries (ve_order_id text, delivery_ticket text, delivered_at timestamp, net_gallons numeric(12,2));
CREATE TABLE flow_vertrax.completions (ve_order_id text, completed_at timestamp);
CREATE TABLE flow_vertrax.cancellations (ve_order_id text, cancelled_at timestamp);
CREATE TABLE flow_vertrax.corrections (ve_order_id text, corrected_at timestamp);

INSERT INTO flow_vertrax.orders VALUES
  ('V1', flow_h(10/60.0), 'C1', 'D0007'), ('V3', flow_h(1 + 5/60.0), 'C3', 'DRV-3'), ('V4', flow_h(2 + 5/60.0), 'C4', 'DRV-4'),
  ('V5', flow_h(2 + 5/60.0), 'C5', 'DRV-5'), ('V6', flow_h(2 + 5/60.0), 'C6', 'DRV-6'), ('V7', flow_h(2 + 5/60.0), 'C7', 'DRV-1'),
  ('V8', flow_h(3 + 5/60.0), 'C8', 'DRV-8'), ('V9', flow_h(4 + 5/60.0), 'C9', 'UNKNOWN');
INSERT INTO flow_vertrax.dispatch_assignments VALUES
  ('V1', flow_h(2)), ('V4', flow_h(3)), ('V5', flow_h(3)), ('V6', flow_h(3)), ('V6', flow_h(30)), ('V8', flow_h(4)), ('V9', flow_h(5));
INSERT INTO flow_vertrax.deliveries VALUES
  ('V1', 'T1', flow_h(10), 1000), ('V4', 'T41', flow_h(20), 600), ('V4', 'T42', flow_h(22), 400), ('V5', 'T51', flow_h(20), 600),
  ('V6', 'T61', flow_h(53), 500), ('V8', 'T81', flow_h(10), 800), ('V8', 'T81-R', flow_h(30), -50),
  ('V-ORPHAN', 'T99', flow_h(5), 100);
INSERT INTO flow_vertrax.completions VALUES ('V1', flow_h(11)), ('V4', flow_h(23)), ('V5', flow_h(23)), ('V6', flow_h(53.5)), ('V8', flow_h(11));
INSERT INTO flow_vertrax.corrections VALUES ('V8', flow_h(30));

-- K17: on time in Vertrax; SmartDrops only learns the VE id at 53.5h (fixtures/flows/README.md).
INSERT INTO flow_vertrax.orders VALUES ('V17', flow_h(40 + 5/60.0), 'C17', 'DRV-17');
INSERT INTO flow_vertrax.dispatch_assignments VALUES ('V17', flow_h(42));
INSERT INTO flow_vertrax.deliveries VALUES ('V17', 'T171', flow_h(60), 800);
INSERT INTO flow_vertrax.completions VALUES ('V17', flow_h(61));

-- Clean orders (K10–K16): the same values and stage times as Ascend; created 5 minutes later (fixtures/flows/README.md).
INSERT INTO flow_vertrax.orders VALUES
  ('V10', flow_h(30 + 5/60.0), 'C10', 'DRV-10'), ('V11', flow_h(40 + 5/60.0), 'C11', 'DRV-11'), ('V12', flow_h(50 + 5/60.0), 'C12', 'DRV-12'),
  ('V13', flow_h(53 + 5/60.0), 'C13', 'DRV-13'), ('V14', flow_h(20 + 5/60.0), 'C14', 'DRV-14'), ('V15', flow_h(25 + 5/60.0), 'C15', 'DRV-15'),
  ('V16', flow_h(45 + 5/60.0), 'C16', 'DRV-16');
INSERT INTO flow_vertrax.dispatch_assignments VALUES
  ('V10', flow_h(31)), ('V11', flow_h(42)), ('V12', flow_h(51)), ('V13', flow_h(60)), ('V14', flow_h(21)), ('V15', flow_h(26)), ('V16', flow_h(46));
INSERT INTO flow_vertrax.deliveries VALUES
  ('V10', 'T101', flow_h(40), 1200), ('V11', 'T111', flow_h(53), 900), ('V13', 'T131', flow_h(75), 650),
  ('V14', 'T141', flow_h(30), 500), ('V14', 'T142', flow_h(31), 300), ('V15', 'T151', flow_h(39), 450), ('V16', 'T161', flow_h(50), 700);
INSERT INTO flow_vertrax.completions VALUES
  ('V10', flow_h(41)), ('V11', flow_h(54.8)), ('V13', flow_h(76)), ('V14', flow_h(32)), ('V15', flow_h(40)), ('V16', flow_h(51));

GRANT USAGE ON SCHEMA flow_vertrax TO dvt_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA flow_vertrax TO dvt_reader;
