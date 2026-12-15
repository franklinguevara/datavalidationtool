-- AlterTable
ALTER TABLE "AnalystDecision" ALTER COLUMN "monitorId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Defect" ADD COLUMN     "rawTier" "Tier";

-- AlterTable
ALTER TABLE "RuleSuggestion" ADD COLUMN     "acceptedRuleSetId" TEXT,
ADD COLUMN     "acceptedVersion" INTEGER,
ADD COLUMN     "dismissedEvidence" INTEGER,
ADD COLUMN     "resolvedAt" TIMESTAMP(3),
ADD COLUMN     "resolvedById" TEXT,
ADD COLUMN     "tolerance" JSONB;

-- CreateIndex
CREATE INDEX "RuleSuggestion_projectId_status_idx" ON "RuleSuggestion"("projectId", "status");

