
-- AlterTable
ALTER TABLE "CheckResult" DROP COLUMN "matchedKeysRef";

-- CreateTable
CREATE TABLE "CheckMatchedKeys" (
    "checkResultId" TEXT NOT NULL,
    "keyColumns" TEXT[],
    "keys" JSONB NOT NULL,
    "truncated" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "CheckMatchedKeys_pkey" PRIMARY KEY ("checkResultId")
);

-- AddForeignKey
ALTER TABLE "CheckMatchedKeys" ADD CONSTRAINT "CheckMatchedKeys_checkResultId_fkey" FOREIGN KEY ("checkResultId") REFERENCES "CheckResult"("id") ON DELETE CASCADE ON UPDATE CASCADE;

