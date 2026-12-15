-- FH5 (additive): triage acceptance and opening time, readiness criteria, Delayed triage switch.
-- AlterTable
ALTER TABLE "FlowTriage" ADD COLUMN     "acceptedProblems" JSONB,
ADD COLUMN     "acceptedReason" TEXT,
ADD COLUMN     "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "readinessYaml" TEXT,
ADD COLUMN     "triageDelayed" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "FlowTriage_status_dueAt_idx" ON "FlowTriage"("status", "dueAt");

