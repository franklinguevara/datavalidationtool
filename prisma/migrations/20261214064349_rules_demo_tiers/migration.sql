-- CreateEnum
CREATE TYPE "Tier" AS ENUM ('MATCH', 'EXPECTED', 'REVIEW', 'EXTREME');

-- CreateEnum
CREATE TYPE "TierRunStatus" AS ENUM ('PASSED', 'PASSED_WITH_EXCEPTIONS', 'NEEDS_REVIEW', 'FAILED');

-- AlterTable
ALTER TABLE "CheckResult" ADD COLUMN     "tierCounts" JSONB;

-- AlterTable
ALTER TABLE "Defect" ADD COLUMN     "ruleName" TEXT,
ADD COLUMN     "tier" "Tier";

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "ruleSetUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "ruleSetUpdatedById" TEXT,
ADD COLUMN     "ruleSetYaml" TEXT;

-- AlterTable
ALTER TABLE "Run" ADD COLUMN     "ruleSetName" TEXT,
ADD COLUMN     "tierStatus" "TierRunStatus";
