-- AlterEnum
ALTER TYPE "RunStatus" ADD VALUE 'NOT_READY';

-- AlterEnum
ALTER TYPE "RunTrigger" ADD VALUE 'CHAINED';

-- AlterTable
ALTER TABLE "Monitor" ADD COLUMN     "syncFromProject" BOOLEAN NOT NULL DEFAULT false;


-- Until now monitors were created only by scripts/migrate-to-monitors (MR1): they follow the project form (D-119).
UPDATE "Monitor" SET "syncFromProject" = true;
