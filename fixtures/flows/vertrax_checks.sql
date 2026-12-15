-- Flow health fixture checks (Vertrax-like target). SYNTHETIC names: see fixtures/flows/README.md.

-- @check: order_key_map
-- @description: Key map (SPEC_FLOW_HEALTH §2.3). Runs on the bridge connection; the source file's SQL is the one used.
SELECT smartdrops_order_id AS flow_key, ascend_order_no,
       CASE WHEN ve_assigned_at < {{window_end}} THEN ve_order_id END AS ve_order_id,
       created_at, worked_in_vertrax, region
FROM flow_smartdrops.orders
WHERE created_at >= {{window_start}} AND created_at < {{window_end}};

-- @check: id_translation
-- @description: Translation table for the map transform (FH §3), on the bridge.
SELECT map_name AS map, ascend_value AS source_value, ve_value AS target_value FROM flow_smartdrops.id_translation;

-- @check: orders
SELECT ve_order_id, created_at, customer_number, driver_id FROM flow_vertrax.orders
WHERE created_at >= {{window_start}} AND created_at < {{window_end}};

-- @check: dispatch_assignments
SELECT ve_order_id, assigned_at FROM flow_vertrax.dispatch_assignments
WHERE assigned_at >= {{window_start}} AND assigned_at < {{window_end}};

-- @check: deliveries
SELECT ve_order_id, delivery_ticket, delivered_at, net_gallons FROM flow_vertrax.deliveries
WHERE delivered_at >= {{window_start}} AND delivered_at < {{window_end}};

-- @check: completions
SELECT ve_order_id, completed_at FROM flow_vertrax.completions
WHERE completed_at >= {{window_start}} AND completed_at < {{window_end}};

-- @check: cancellations
SELECT ve_order_id, cancelled_at FROM flow_vertrax.cancellations
WHERE cancelled_at >= {{window_start}} AND cancelled_at < {{window_end}};

-- @check: corrections
SELECT ve_order_id, corrected_at FROM flow_vertrax.corrections
WHERE corrected_at >= {{window_start}} AND corrected_at < {{window_end}};
