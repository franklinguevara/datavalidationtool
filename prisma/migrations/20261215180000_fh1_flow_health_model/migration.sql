-- FH1 (SPEC_FLOW_HEALTH §5): project type, flow monitor fields and the flow health tables. Additive.
-- CreateEnum
CREATE TYPE "ProjectType" AS ENUM ('MIGRATION_VALIDATION', 'PARALLEL_ENVIRONMENT');

-- CreateEnum
CREATE TYPE "FlowStatus" AS ENUM ('HEALTHY', 'DELAYED', 'DIVERGED', 'BROKEN', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "StageState" AS ENUM ('DONE', 'PENDING', 'MISSING', 'WAITING', 'NA');

-- CreateEnum
CREATE TYPE "TriageStatus" AS ENUM ('OPEN', 'INVESTIGATING', 'FIX_IN_PROGRESS', 'RESOLVED', 'ACCEPTED');

-- AlterTable
ALTER TABLE "Monitor" ADD COLUMN     "bridgeConnectionId" TEXT,
ADD COLUMN     "flowDefinitionId" TEXT;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "type" "ProjectType" NOT NULL DEFAULT 'MIGRATION_VALIDATION';

-- CreateTable
CREATE TABLE "FlowDefinition" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "yaml" TEXT NOT NULL,
    "parsed" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FlowDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlowDefinitionVersion" (
    "id" TEXT NOT NULL,
    "flowDefinitionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "yaml" TEXT NOT NULL,
    "changeNote" TEXT,
    "authorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlowDefinitionVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlowInstance" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "flowName" TEXT NOT NULL,
    "flowVersion" INTEGER NOT NULL,
    "flowKey" TEXT NOT NULL,
    "sourceId" TEXT,
    "targetId" TEXT,
    "attributes" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "status" "FlowStatus" NOT NULL DEFAULT 'HEALTHY',
    "tier" "Tier" NOT NULL DEFAULT 'MATCH',
    "endingSource" TEXT,
    "endingTarget" TEXT,
    "closedAt" TIMESTAMP(3),
    "reopenedAt" TIMESTAMP(3),
    "lastEvaluatedRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FlowInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlowStageEvent" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "system" TEXT NOT NULL,
    "state" "StageState" NOT NULL,
    "firstAt" TIMESTAMP(3),
    "latestAt" TIMESTAMP(3),
    "occurrences" INTEGER NOT NULL DEFAULT 0,
    "totals" JSONB,
    "valuesFingerprint" TEXT,
    "worstValueTier" "Tier",
    "problems" JSONB,
    "updatedRunId" TEXT NOT NULL,

    CONSTRAINT "FlowStageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlowTransition" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "runId" TEXT,
    "fromStatus" "FlowStatus",
    "toStatus" "FlowStatus" NOT NULL,
    "fromTier" "Tier",
    "toTier" "Tier" NOT NULL,
    "reason" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FlowTransition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlowTriage" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "ownerUserId" TEXT,
    "status" "TriageStatus" NOT NULL DEFAULT 'OPEN',
    "causeCategory" TEXT,
    "notes" TEXT,
    "dueAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FlowTriage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlowRunStat" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "flowName" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "system" TEXT NOT NULL,
    "done" INTEGER NOT NULL,
    "pending" INTEGER NOT NULL,
    "missing" INTEGER NOT NULL,
    "waiting" INTEGER NOT NULL DEFAULT 0,
    "na" INTEGER NOT NULL,

    CONSTRAINT "FlowRunStat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BusinessCalendar" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "holidays" JSONB NOT NULL,
    "workdays" JSONB NOT NULL,
    "timezone" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BusinessCalendar_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FlowDefinition_projectId_name_key" ON "FlowDefinition"("projectId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "FlowDefinitionVersion_flowDefinitionId_version_key" ON "FlowDefinitionVersion"("flowDefinitionId", "version");

-- CreateIndex
CREATE INDEX "FlowInstance_projectId_status_startedAt_idx" ON "FlowInstance"("projectId", "status", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FlowInstance_monitorId_flowName_flowKey_key" ON "FlowInstance"("monitorId", "flowName", "flowKey");

-- CreateIndex
CREATE UNIQUE INDEX "FlowStageEvent_instanceId_stageId_system_key" ON "FlowStageEvent"("instanceId", "stageId", "system");

-- CreateIndex
CREATE INDEX "FlowTransition_instanceId_at_idx" ON "FlowTransition"("instanceId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "FlowTriage_instanceId_key" ON "FlowTriage"("instanceId");

-- CreateIndex
CREATE UNIQUE INDEX "FlowRunStat_runId_flowName_stageId_system_key" ON "FlowRunStat"("runId", "flowName", "stageId", "system");

-- CreateIndex
CREATE UNIQUE INDEX "BusinessCalendar_projectId_key" ON "BusinessCalendar"("projectId");

-- AddForeignKey
ALTER TABLE "Monitor" ADD CONSTRAINT "Monitor_bridgeConnectionId_fkey" FOREIGN KEY ("bridgeConnectionId") REFERENCES "Connection"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Monitor" ADD CONSTRAINT "Monitor_flowDefinitionId_fkey" FOREIGN KEY ("flowDefinitionId") REFERENCES "FlowDefinition"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowDefinition" ADD CONSTRAINT "FlowDefinition_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowDefinitionVersion" ADD CONSTRAINT "FlowDefinitionVersion_flowDefinitionId_fkey" FOREIGN KEY ("flowDefinitionId") REFERENCES "FlowDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowInstance" ADD CONSTRAINT "FlowInstance_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowInstance" ADD CONSTRAINT "FlowInstance_monitorId_fkey" FOREIGN KEY ("monitorId") REFERENCES "Monitor"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowStageEvent" ADD CONSTRAINT "FlowStageEvent_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "FlowInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowTransition" ADD CONSTRAINT "FlowTransition_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "FlowInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowTriage" ADD CONSTRAINT "FlowTriage_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "FlowInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowRunStat" ADD CONSTRAINT "FlowRunStat_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusinessCalendar" ADD CONSTRAINT "BusinessCalendar_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

