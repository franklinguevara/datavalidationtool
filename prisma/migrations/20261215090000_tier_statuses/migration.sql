-- MR4 (SPEC_MONITORS_AND_RULES §5, A3, §11.1 step 4; D-122): run and check statuses from tiers.
-- One transaction: both enums are rebuilt (ADD VALUE cannot be used in the transaction that adds it),
-- converting every stored value on the way.

-- 1. Every difference has a tier: unclassified defects (recorded before rules) are Review (A2).
UPDATE "Defect" SET "tier" = 'REVIEW' WHERE "tier" IS NULL;

-- 2. Tier counts for unclassified check results that ran: every difference Review as computed; the
--    current counts move the stored defects accepted in Phase 2 to Expected (D-105).
UPDATE "CheckResult"
   SET "tierCounts" = jsonb_build_object(
         'expected', "defectsAccepted",
         'review', GREATEST("defectCount" - "defectsAccepted", 0),
         'extreme', 0,
         'raw', jsonb_build_object('expected', 0, 'review', "defectCount", 'extreme', 0))
 WHERE "tierCounts" IS NULL AND "rawStatus" <> 'ERROR';

-- 3. CheckStatus: PASS FAIL ERROR ACCEPTED → PASS EXPECTED REVIEW EXTREME ERROR (worst tier).
ALTER TYPE "CheckStatus" RENAME TO "CheckStatus_old";
CREATE TYPE "CheckStatus" AS ENUM ('PASS', 'EXPECTED', 'REVIEW', 'EXTREME', 'ERROR');
ALTER TABLE "CheckResult"
  ALTER COLUMN "status" TYPE "CheckStatus" USING (
    CASE
      WHEN "status"::text = 'ERROR' OR "tierCounts" IS NULL THEN 'ERROR'
      WHEN ("tierCounts"->>'extreme')::int > 0 THEN 'EXTREME'
      WHEN ("tierCounts"->>'review')::int > 0 THEN 'REVIEW'
      WHEN ("tierCounts"->>'expected')::int > 0 THEN 'EXPECTED'
      ELSE 'PASS'
    END)::"CheckStatus",
  ALTER COLUMN "rawStatus" TYPE "CheckStatus" USING (
    CASE
      WHEN "rawStatus"::text = 'ERROR' OR "tierCounts" IS NULL THEN 'ERROR'
      WHEN ("tierCounts"->'raw'->>'extreme')::int > 0 THEN 'EXTREME'
      WHEN ("tierCounts"->'raw'->>'review')::int > 0 THEN 'REVIEW'
      WHEN ("tierCounts"->'raw'->>'expected')::int > 0 THEN 'EXPECTED'
      ELSE 'PASS'
    END)::"CheckStatus";
DROP TYPE "CheckStatus_old";

-- 4. RunStatus gains NEEDS_REVIEW. Finished runs that ran their checks are recomputed with A3 from
--    their checks; RUNNING, SKIPPED, NOT_READY and runs that failed as a whole keep their status.
ALTER TYPE "RunStatus" RENAME TO "RunStatus_old";
CREATE TYPE "RunStatus" AS ENUM ('RUNNING', 'PASSED', 'PASSED_WITH_EXCEPTIONS', 'NEEDS_REVIEW', 'FAILED', 'ERROR', 'SKIPPED', 'NOT_READY');
ALTER TABLE "Run"
  ALTER COLUMN "status" TYPE "RunStatus" USING ("status"::text::"RunStatus"),
  ALTER COLUMN "rawStatus" TYPE "RunStatus" USING ("rawStatus"::text::"RunStatus");
DROP TYPE "RunStatus_old";

WITH agg AS (
  SELECT "runId",
         bool_or("status" = 'ERROR') AS s_err, bool_or("status" = 'EXTREME') AS s_ext,
         bool_or("status" = 'REVIEW') AS s_rev, bool_or("status" = 'EXPECTED') AS s_exp,
         bool_or("rawStatus" = 'ERROR') AS r_err, bool_or("rawStatus" = 'EXTREME') AS r_ext,
         bool_or("rawStatus" = 'REVIEW') AS r_rev, bool_or("rawStatus" = 'EXPECTED') AS r_exp,
         count(*) FILTER (WHERE "rawStatus" IN ('PASS', 'EXPECTED')) AS passed,
         count(*) FILTER (WHERE "rawStatus" IN ('REVIEW', 'EXTREME')) AS failed,
         count(*) FILTER (WHERE "rawStatus" = 'ERROR') AS errored
    FROM "CheckResult" GROUP BY "runId"
)
UPDATE "Run" r
   SET "status" = (CASE WHEN a.s_err THEN 'ERROR' WHEN a.s_ext THEN 'FAILED' WHEN a.s_rev THEN 'NEEDS_REVIEW'
                        WHEN a.s_exp THEN 'PASSED_WITH_EXCEPTIONS' ELSE 'PASSED' END)::"RunStatus",
       "rawStatus" = (CASE WHEN a.r_err THEN 'ERROR' WHEN a.r_ext THEN 'FAILED' WHEN a.r_rev THEN 'NEEDS_REVIEW'
                           WHEN a.r_exp THEN 'PASSED_WITH_EXCEPTIONS' ELSE 'PASSED' END)::"RunStatus",
       "checksPassed" = a.passed, "checksFailed" = a.failed, "checksErrored" = a.errored
  FROM agg a
 WHERE a."runId" = r."id"
   AND r."status" IN ('PASSED', 'PASSED_WITH_EXCEPTIONS', 'FAILED', 'ERROR')
   AND r."statusReason" IS NULL;

-- 5. The demo's separate tier status is folded into status (D-110).
ALTER TABLE "Run" DROP COLUMN "tierStatus";
DROP TYPE "TierRunStatus";
