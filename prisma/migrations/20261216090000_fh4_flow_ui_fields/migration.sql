-- AlterTable
ALTER TABLE "FlowInstance" ADD COLUMN     "problems" JSONB;

-- AlterTable
ALTER TABLE "FlowStageEvent" ADD COLUMN     "dueAt" TIMESTAMP(3),
ADD COLUMN     "outOfOrder" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "overdue" BOOLEAN NOT NULL DEFAULT false;

