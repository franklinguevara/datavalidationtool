-- MR7 contract step (D-134): the pre-monitor model goes. There are no deployments that still need
-- dvt:migrate-monitors, so checks never moved into a query set (unmigrated projects) are deleted and
-- connections without a name get one from their label.
DELETE FROM "Check" WHERE "querySetId" IS NULL;
UPDATE "Connection" SET "name" = "label" || ' (' || "id" || ')' WHERE "name" IS NULL;

-- DropIndex
DROP INDEX "Connection_projectId_role_key";

-- AlterTable
ALTER TABLE "Check" ALTER COLUMN "querySetId" SET NOT NULL;

-- AlterTable
ALTER TABLE "Connection" DROP COLUMN "role",
DROP COLUMN "sqlFileContent",
DROP COLUMN "sqlFileName",
DROP COLUMN "sqlUploadedAt",
ALTER COLUMN "name" SET NOT NULL;

-- AlterTable
ALTER TABLE "Monitor" DROP COLUMN "syncFromProject";

-- AlterTable
ALTER TABLE "Project" DROP COLUMN "cronExpressions",
DROP COLUMN "enabled",
DROP COLUMN "ruleSetUpdatedAt",
DROP COLUMN "ruleSetUpdatedById",
DROP COLUMN "ruleSetYaml",
DROP COLUMN "scheduleConfig",
DROP COLUMN "scheduleType";

