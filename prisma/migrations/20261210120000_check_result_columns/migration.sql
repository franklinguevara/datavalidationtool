-- Result column order per check result (test report 1650, F6; D-098). Defect.row is jsonb, which
-- does not keep key order, so the row preview and the full-row panel need the query's order.
-- Existing rows get empty arrays and fall back to the stored key order.
ALTER TABLE "CheckResult" ADD COLUMN "sourceColumns" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "CheckResult" ADD COLUMN "targetColumns" TEXT[] DEFAULT ARRAY[]::TEXT[];
