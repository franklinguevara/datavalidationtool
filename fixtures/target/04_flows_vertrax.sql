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

GRANT USAGE ON SCHEMA flow_vertrax TO dvt_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA flow_vertrax TO dvt_reader;
