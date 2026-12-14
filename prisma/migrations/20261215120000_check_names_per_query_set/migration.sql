-- MR §4.1: checks belong to a query set; two query sets of a project may share check names.
DROP INDEX IF EXISTS "Check_projectId_name_key";
CREATE INDEX IF NOT EXISTS "Check_projectId_idx" ON "Check"("projectId");
