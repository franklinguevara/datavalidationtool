-- CreateEnum
CREATE TYPE "WindowMode" AS ENUM ('NONE', 'PREVIOUS_INTERVAL', 'ROLLING');

-- CreateEnum
CREATE TYPE "ChainCondition" AS ENUM ('ON_SUCCESS', 'ON_COMPLETION');

-- CreateEnum
CREATE TYPE "SuggestionStatus" AS ENUM ('OPEN', 'ACCEPTED', 'DISMISSED', 'SNOOZED');

-- AlterTable
ALTER TABLE "Check" ADD COLUMN     "querySetId" TEXT;

-- AlterTable
ALTER TABLE "CheckResult" ADD COLUMN     "columnStats" JSONB,
ADD COLUMN     "matchedKeysRef" TEXT,
ADD COLUMN     "rowsCompared" INTEGER,
ADD COLUMN     "rowsIdentical" INTEGER;

-- AlterTable
ALTER TABLE "Connection" ADD COLUMN     "maxConcurrentQueries" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "name" TEXT;

-- AlterTable
ALTER TABLE "Defect" ADD COLUMN     "patterns" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "rowKey" TEXT,
ADD COLUMN     "ruleSetVersion" INTEGER;

-- AlterTable
ALTER TABLE "Run" ADD COLUMN     "freshnessAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "monitorId" TEXT,
ADD COLUMN     "querySetVersion" INTEGER,
ADD COLUMN     "ruleSetVersion" INTEGER,
ADD COLUMN     "upstreamRunId" TEXT,
ADD COLUMN     "windowEnd" TIMESTAMP(3),
ADD COLUMN     "windowStart" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "QuerySet" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "sourceFileName" TEXT NOT NULL,
    "sourceFile" TEXT NOT NULL,
    "targetFileName" TEXT,
    "targetFile" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "firstUsedEngines" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuerySet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuerySetVersion" (
    "id" TEXT NOT NULL,
    "querySetId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "sourceFile" TEXT NOT NULL,
    "targetFile" TEXT,
    "parsedChecks" JSONB NOT NULL,
    "authorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuerySetVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuleSet" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "yaml" TEXT NOT NULL,
    "parsed" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RuleSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuleSetVersion" (
    "id" TEXT NOT NULL,
    "ruleSetId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "yaml" TEXT NOT NULL,
    "changeNote" TEXT,
    "authorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuleSetVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Monitor" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "sourceConnectionId" TEXT NOT NULL,
    "targetConnectionId" TEXT NOT NULL,
    "querySetId" TEXT NOT NULL,
    "checkSelection" JSONB NOT NULL,
    "ruleSetId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "scheduleType" "ScheduleType" NOT NULL DEFAULT 'MANUAL',
    "scheduleConfig" JSONB,
    "cronExpressions" TEXT[],
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "windowMode" "WindowMode" NOT NULL DEFAULT 'NONE',
    "windowConfig" JSONB,
    "freshnessConfig" JSONB,
    "keepMatchedKeys" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Monitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonitorLink" (
    "id" TEXT NOT NULL,
    "upstreamId" TEXT NOT NULL,
    "downstreamId" TEXT NOT NULL,
    "condition" "ChainCondition" NOT NULL DEFAULT 'ON_SUCCESS',

    CONSTRAINT "MonitorLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectionSlotLease" (
    "connectionId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "runId" TEXT,
    "checkName" TEXT,
    "leasedAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "ConnectionSlotLease_pkey" PRIMARY KEY ("connectionId","slot")
);

-- CreateTable
CREATE TABLE "ConnectionSlotWait" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConnectionSlotWait_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalystDecision" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "defectId" TEXT NOT NULL,
    "checkName" TEXT NOT NULL,
    "column" TEXT,
    "defectType" TEXT NOT NULL,
    "fromTier" "Tier" NOT NULL,
    "toTier" "Tier" NOT NULL,
    "reason" TEXT NOT NULL,
    "patterns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sourceValue" TEXT,
    "targetValue" TEXT,
    "bulkGroupId" TEXT,
    "authorUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalystDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuleSuggestion" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "checkName" TEXT NOT NULL,
    "column" TEXT,
    "pattern" TEXT NOT NULL,
    "proposedTier" "Tier" NOT NULL,
    "proposedYaml" TEXT NOT NULL,
    "evidenceCount" INTEGER NOT NULL,
    "runCount" INTEGER NOT NULL,
    "exampleDecisionIds" TEXT[],
    "impactPreview" JSONB NOT NULL,
    "status" "SuggestionStatus" NOT NULL DEFAULT 'OPEN',
    "targetRuleSetIds" TEXT[],
    "resolvedReason" TEXT,
    "snoozedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RuleSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "QuerySet_projectId_name_key" ON "QuerySet"("projectId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "QuerySetVersion_querySetId_version_key" ON "QuerySetVersion"("querySetId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "RuleSet_projectId_name_key" ON "RuleSet"("projectId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "RuleSetVersion_ruleSetId_version_key" ON "RuleSetVersion"("ruleSetId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Monitor_projectId_name_key" ON "Monitor"("projectId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "MonitorLink_upstreamId_downstreamId_key" ON "MonitorLink"("upstreamId", "downstreamId");

-- CreateIndex
CREATE INDEX "ConnectionSlotWait_connectionId_requestedAt_idx" ON "ConnectionSlotWait"("connectionId", "requestedAt");

-- CreateIndex
CREATE INDEX "AnalystDecision_projectId_checkName_column_idx" ON "AnalystDecision"("projectId", "checkName", "column");

-- CreateIndex
CREATE INDEX "AnalystDecision_defectId_idx" ON "AnalystDecision"("defectId");

-- CreateIndex
CREATE UNIQUE INDEX "RuleSuggestion_projectId_checkName_column_pattern_proposedT_key" ON "RuleSuggestion"("projectId", "checkName", "column", "pattern", "proposedTier");

-- CreateIndex
CREATE UNIQUE INDEX "Check_querySetId_name_key" ON "Check"("querySetId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Connection_projectId_name_key" ON "Connection"("projectId", "name");

-- CreateIndex
CREATE INDEX "Defect_checkResultId_tier_idx" ON "Defect"("checkResultId", "tier");

-- CreateIndex
CREATE INDEX "Run_monitorId_startedAt_idx" ON "Run"("monitorId", "startedAt");

-- AddForeignKey
ALTER TABLE "Check" ADD CONSTRAINT "Check_querySetId_fkey" FOREIGN KEY ("querySetId") REFERENCES "QuerySet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Run" ADD CONSTRAINT "Run_monitorId_fkey" FOREIGN KEY ("monitorId") REFERENCES "Monitor"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuerySet" ADD CONSTRAINT "QuerySet_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuerySetVersion" ADD CONSTRAINT "QuerySetVersion_querySetId_fkey" FOREIGN KEY ("querySetId") REFERENCES "QuerySet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleSet" ADD CONSTRAINT "RuleSet_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleSetVersion" ADD CONSTRAINT "RuleSetVersion_ruleSetId_fkey" FOREIGN KEY ("ruleSetId") REFERENCES "RuleSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Monitor" ADD CONSTRAINT "Monitor_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Monitor" ADD CONSTRAINT "Monitor_sourceConnectionId_fkey" FOREIGN KEY ("sourceConnectionId") REFERENCES "Connection"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Monitor" ADD CONSTRAINT "Monitor_targetConnectionId_fkey" FOREIGN KEY ("targetConnectionId") REFERENCES "Connection"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Monitor" ADD CONSTRAINT "Monitor_querySetId_fkey" FOREIGN KEY ("querySetId") REFERENCES "QuerySet"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Monitor" ADD CONSTRAINT "Monitor_ruleSetId_fkey" FOREIGN KEY ("ruleSetId") REFERENCES "RuleSet"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorLink" ADD CONSTRAINT "MonitorLink_upstreamId_fkey" FOREIGN KEY ("upstreamId") REFERENCES "Monitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MonitorLink" ADD CONSTRAINT "MonitorLink_downstreamId_fkey" FOREIGN KEY ("downstreamId") REFERENCES "Monitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConnectionSlotLease" ADD CONSTRAINT "ConnectionSlotLease_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConnectionSlotWait" ADD CONSTRAINT "ConnectionSlotWait_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalystDecision" ADD CONSTRAINT "AnalystDecision_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleSuggestion" ADD CONSTRAINT "RuleSuggestion_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

