-- DVT checks file: SOURCE = Ascend (SPEC_FLOW_HEALTH §10, reference data sync).
-- Pair with smartdrops_checks.sql (TARGET = the SmartDrops translation table). Same check names on both sides.
--
-- NOT READY TO RUN. Only ARStandardAcct (StandardAcctID, StandardAcctNo) and ARShipTo (StandardAcctID) are
-- documented (docs/flow-health-schema-notes.md). Every "TODO_…" identifier is an open question:
--   Q-A0  engine (this file is written for SQL Server: DATEADD); Q-A2  ARStandardAcct or ARStandardAccount;
--   Q-R1  creation date/time column of each entity, and its time zone (Q-X1);
--   Q-R2  ship-to ID column on ARShipTo;   Q-R3  equipment (tank/truck) table, ID and creation columns;
--   Q-R4  which Ascend ID the translation table stores for each entity (StandardAcctID or StandardAcctNo?).
--
-- How it works: the monitor runs every hour. Each check lists the Ascend entities that existed at the window
-- end, keyed by the Ascend ID; the target side lists what SmartDrops has translated to a VE ID (= Vertrax has
-- processed it). A row only in Ascend is MISSING_IN_TARGET. sync_age tells the rule set whether it is still
-- inside the 60-minute sync window (C9: reference data syncs every 15–30 minutes) → Expected, or older → Extreme.
-- sync_age is not compared (@ignore); it stays on the missing row for the rules (docs/rules.md, D-142).

-- @check: customer_accounts
-- @description: Every Ascend customer account is in Vertrax within 60 minutes
-- @key: ascend_id
-- @ignore: sync_age
-- @trim
SELECT CAST(a.StandardAcctNo AS varchar(50)) AS ascend_id,   -- Q-R4: or StandardAcctID
       CASE WHEN a."TODO_Q-R1_created_at" >= DATEADD(minute, -60, {{window_end}})
            THEN 'within_60m' ELSE 'overdue' END AS sync_age
FROM ARStandardAcct a                                       -- Q-A2
WHERE a."TODO_Q-R1_created_at" < {{window_end}};

-- @check: ship_to_locations
-- @description: Every Ascend ship-to (delivery location) is in Vertrax within 60 minutes
-- @key: ascend_id
-- @ignore: sync_age
-- @trim
SELECT CAST(s."TODO_Q-R2_ship_to_id" AS varchar(50)) AS ascend_id,
       CASE WHEN s."TODO_Q-R1_created_at" >= DATEADD(minute, -60, {{window_end}})
            THEN 'within_60m' ELSE 'overdue' END AS sync_age
FROM ARShipTo s
WHERE s."TODO_Q-R1_created_at" < {{window_end}};

-- @check: equipment
-- @description: Every Ascend tank/truck is in Vertrax within 60 minutes
-- @key: ascend_id
-- @ignore: sync_age
-- @trim
SELECT CAST(e."TODO_Q-R3_equipment_id" AS varchar(50)) AS ascend_id,
       CASE WHEN e."TODO_Q-R1_created_at" >= DATEADD(minute, -60, {{window_end}})
            THEN 'within_60m' ELSE 'overdue' END AS sync_age
FROM "TODO_Q-R3_equipment_table" e
WHERE e."TODO_Q-R1_created_at" < {{window_end}};
