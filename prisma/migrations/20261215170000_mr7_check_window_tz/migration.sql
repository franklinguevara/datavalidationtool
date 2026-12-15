-- MR §2.4: `-- @window_tz` per side of a check (D-135).
-- AlterTable
ALTER TABLE "Check" ADD COLUMN     "sourceWindowTz" TEXT,
ADD COLUMN     "targetWindowTz" TEXT;

