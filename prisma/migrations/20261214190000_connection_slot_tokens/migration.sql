-- AlterTable
ALTER TABLE "ConnectionSlotLease" ADD COLUMN     "holderLabel" TEXT,
ADD COLUMN     "token" TEXT;

-- AlterTable
ALTER TABLE "ConnectionSlotWait" ADD COLUMN     "heartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "holderLabel" TEXT,
ALTER COLUMN "runId" DROP NOT NULL;

