-- DVT checks file: TARGET = SmartDrops translation table (SPEC_FLOW_HEALTH §10, C9, A1).
-- A translation row (Ascend ID → VE ID) exists once Vertrax has processed the entity, so "in Ascend, not here"
-- means "not in Vertrax yet". Same check names as ascend_checks.sql.
--
-- NOT READY TO RUN. The translation table is open question Q-S7 (name, columns, entity types); Q-S0 is the
-- engine. Every "TODO_…" identifier is a placeholder. If Vertrax itself stores the Ascend ID on these records
-- (Q-V2), point this file at Vertrax instead and keep the check names.

-- @check: customer_accounts
-- @key: ascend_id
-- @trim
SELECT CAST(x."TODO_Q-S7_ascend_id" AS varchar(50)) AS ascend_id
FROM "TODO_Q-S7_translation_table" x
WHERE x."TODO_Q-S7_entity_type" = 'TODO_Q-S7_customer'
  AND x."TODO_Q-S7_ve_id" IS NOT NULL;

-- @check: ship_to_locations
-- @key: ascend_id
-- @trim
SELECT CAST(x."TODO_Q-S7_ascend_id" AS varchar(50)) AS ascend_id
FROM "TODO_Q-S7_translation_table" x
WHERE x."TODO_Q-S7_entity_type" = 'TODO_Q-S7_location'
  AND x."TODO_Q-S7_ve_id" IS NOT NULL;

-- @check: equipment
-- @key: ascend_id
-- @trim
SELECT CAST(x."TODO_Q-S7_ascend_id" AS varchar(50)) AS ascend_id
FROM "TODO_Q-S7_translation_table" x
WHERE x."TODO_Q-S7_entity_type" IN ('TODO_Q-S7_tank', 'TODO_Q-S7_truck')
  AND x."TODO_Q-S7_ve_id" IS NOT NULL;
