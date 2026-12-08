-- Phase 2 (SPEC_PHASE2.md §7). Hand-edited after `prisma migrate diff`: nullable-then-backfill for
-- the new required columns, the Default BU, and partial unique indexes Prisma cannot express.

-- CreateEnum
CREATE TYPE "AuthType" AS ENUM ('ENTRA', 'LOCAL');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('INVITED', 'ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "BuRole" AS ENUM ('OWNER', 'ADMIN', 'MAINTAINER', 'READER');

-- CreateEnum
CREATE TYPE "DefectStatus" AS ENUM ('OPEN', 'ACCEPTED');

-- CreateEnum
CREATE TYPE "ViewVisibility" AS ENUM ('PRIVATE', 'BU');

-- CreateEnum
CREATE TYPE "ActorType" AS ENUM ('USER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "AuditSeverity" AS ENUM ('INFO', 'HIGH');

-- AlterEnum
ALTER TYPE "CheckStatus" ADD VALUE 'ACCEPTED';

-- AlterEnum
ALTER TYPE "RunStatus" ADD VALUE 'PASSED_WITH_EXCEPTIONS';

-- DropIndex
DROP INDEX "Project_name_key";

-- AlterTable
ALTER TABLE "CheckResult" ADD COLUMN     "defectsAccepted" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "rawStatus" "CheckStatus";

-- AlterTable
ALTER TABLE "Defect" ADD COLUMN     "acceptanceReason" TEXT,
ADD COLUMN     "acceptedAt" TIMESTAMP(3),
ADD COLUMN     "acceptedById" TEXT,
ADD COLUMN     "acceptedByRuleId" TEXT,
ADD COLUMN     "status" "DefectStatus" NOT NULL DEFAULT 'OPEN';

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "buId" TEXT;

-- AlterTable
ALTER TABLE "Run" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedByUserId" TEXT,
ADD COLUMN     "rawStatus" "RunStatus",
ADD COLUMN     "triggeredByUserId" TEXT;

-- CreateTable
CREATE TABLE "user" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "twoFactorEnabled" BOOLEAN DEFAULT false,
    "username" TEXT,
    "displayUsername" TEXT,
    "authType" "AuthType" NOT NULL DEFAULT 'ENTRA',
    "entraOid" TEXT,
    "entraTenantId" TEXT,
    "status" "UserStatus" NOT NULL DEFAULT 'INVITED',
    "isSystemAdmin" BOOLEAN NOT NULL DEFAULT false,
    "jobTitle" TEXT,
    "department" TEXT,
    "lastSignInAt" TIMESTAMP(3),
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "breakGlassNoticeSeenAt" TIMESTAMP(3),

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session" (
    "id" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "token" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId" TEXT NOT NULL,

    CONSTRAINT "session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "scope" TEXT,
    "password" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verification" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "verification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "twoFactor" (
    "id" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "backupCodes" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "verified" BOOLEAN DEFAULT true,
    "failedVerificationCount" INTEGER DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),

    CONSTRAINT "twoFactor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BusinessUnit" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BusinessUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BuMembership" (
    "id" TEXT NOT NULL,
    "buId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "BuRole" NOT NULL,
    "addedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BuMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectAccess" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectAccess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DefectComment" (
    "id" TEXT NOT NULL,
    "defectId" TEXT,
    "checkResultId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "editedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "DefectComment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AcceptanceRule" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "checkName" TEXT NOT NULL,
    "defectType" TEXT NOT NULL,
    "key" JSONB,
    "column" TEXT,
    "reason" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcceptanceRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RunSignOff" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "signedById" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,

    CONSTRAINT "RunSignOff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavedView" (
    "id" TEXT NOT NULL,
    "buId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "definition" JSONB NOT NULL,
    "visibility" "ViewVisibility" NOT NULL DEFAULT 'BU',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SavedView_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorType" "ActorType" NOT NULL,
    "actorUserId" TEXT,
    "actorLabel" TEXT NOT NULL,
    "buId" TEXT,
    "action" TEXT NOT NULL,
    "severity" "AuditSeverity" NOT NULL DEFAULT 'INFO',
    "targetType" TEXT,
    "targetId" TEXT,
    "targetLabel" TEXT,
    "details" JSONB,
    "ip" TEXT,
    "userAgent" TEXT,
    "requestId" TEXT,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_email_key" ON "user"("email");

-- CreateIndex
CREATE UNIQUE INDEX "user_username_key" ON "user"("username");

-- CreateIndex
CREATE UNIQUE INDEX "user_entraOid_key" ON "user"("entraOid");

-- CreateIndex
CREATE UNIQUE INDEX "session_token_key" ON "session"("token");

-- CreateIndex
CREATE INDEX "session_userId_idx" ON "session"("userId");

-- CreateIndex
CREATE INDEX "account_userId_idx" ON "account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "account_providerId_accountId_key" ON "account"("providerId", "accountId");

-- CreateIndex
CREATE INDEX "verification_identifier_idx" ON "verification"("identifier");

-- CreateIndex
CREATE INDEX "twoFactor_secret_idx" ON "twoFactor"("secret");

-- CreateIndex
CREATE INDEX "twoFactor_userId_idx" ON "twoFactor"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BusinessUnit_name_key" ON "BusinessUnit"("name");

-- CreateIndex
CREATE UNIQUE INDEX "BusinessUnit_slug_key" ON "BusinessUnit"("slug");

-- CreateIndex
CREATE INDEX "BuMembership_userId_idx" ON "BuMembership"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BuMembership_buId_userId_key" ON "BuMembership"("buId", "userId");

-- CreateIndex
CREATE INDEX "ProjectAccess_userId_idx" ON "ProjectAccess"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectAccess_projectId_userId_key" ON "ProjectAccess"("projectId", "userId");

-- CreateIndex
CREATE INDEX "DefectComment_checkResultId_idx" ON "DefectComment"("checkResultId");

-- CreateIndex
CREATE INDEX "DefectComment_defectId_idx" ON "DefectComment"("defectId");

-- CreateIndex
CREATE INDEX "AcceptanceRule_projectId_checkName_idx" ON "AcceptanceRule"("projectId", "checkName");

-- CreateIndex
CREATE UNIQUE INDEX "RunSignOff_runId_key" ON "RunSignOff"("runId");

-- CreateIndex
CREATE UNIQUE INDEX "SavedView_buId_name_key" ON "SavedView"("buId", "name");

-- CreateIndex
CREATE INDEX "AuditEvent_buId_occurredAt_idx" ON "AuditEvent"("buId", "occurredAt");

-- CreateIndex
CREATE INDEX "AuditEvent_actorUserId_occurredAt_idx" ON "AuditEvent"("actorUserId", "occurredAt");

-- CreateIndex
CREATE INDEX "AuditEvent_action_occurredAt_idx" ON "AuditEvent"("action", "occurredAt");

-- CreateIndex
CREATE INDEX "AuditEvent_occurredAt_idx" ON "AuditEvent"("occurredAt");

-- CreateIndex
CREATE INDEX "Project_buId_idx" ON "Project"("buId");

-- CreateIndex
CREATE UNIQUE INDEX "Project_buId_name_key" ON "Project"("buId", "name");

-- CreateIndex
CREATE INDEX "Run_deletedAt_idx" ON "Run"("deletedAt");

-- AddForeignKey
ALTER TABLE "session" ADD CONSTRAINT "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account" ADD CONSTRAINT "account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "twoFactor" ADD CONSTRAINT "twoFactor_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BuMembership" ADD CONSTRAINT "BuMembership_buId_fkey" FOREIGN KEY ("buId") REFERENCES "BusinessUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BuMembership" ADD CONSTRAINT "BuMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectAccess" ADD CONSTRAINT "ProjectAccess_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectAccess" ADD CONSTRAINT "ProjectAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DefectComment" ADD CONSTRAINT "DefectComment_defectId_fkey" FOREIGN KEY ("defectId") REFERENCES "Defect"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DefectComment" ADD CONSTRAINT "DefectComment_checkResultId_fkey" FOREIGN KEY ("checkResultId") REFERENCES "CheckResult"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcceptanceRule" ADD CONSTRAINT "AcceptanceRule_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RunSignOff" ADD CONSTRAINT "RunSignOff_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedView" ADD CONSTRAINT "SavedView_buId_fkey" FOREIGN KEY ("buId") REFERENCES "BusinessUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_buId_fkey" FOREIGN KEY ("buId") REFERENCES "BusinessUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Phase 1 data → Default BU (P2 §2 "Migration from Phase 1", §7)
-- ---------------------------------------------------------------------------
INSERT INTO "BusinessUnit" ("id", "name", "slug", "description", "createdAt", "updatedAt")
VALUES ('bu_default', 'Default', 'default', 'Projects created before business units existed.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

UPDATE "Project" SET "buId" = 'bu_default' WHERE "buId" IS NULL;
UPDATE "Run" SET "rawStatus" = "status" WHERE "rawStatus" IS NULL;
UPDATE "CheckResult" SET "rawStatus" = "status" WHERE "rawStatus" IS NULL;

ALTER TABLE "Project" ALTER COLUMN "buId" SET NOT NULL;
ALTER TABLE "Run" ALTER COLUMN "rawStatus" SET NOT NULL;
ALTER TABLE "CheckResult" ALTER COLUMN "rawStatus" SET NOT NULL;

-- ---------------------------------------------------------------------------
-- Constraints Prisma cannot express (P2 §7). Not in schema.prisma: keep them when editing
-- later migrations (docs/decisions.md D-046).
-- ---------------------------------------------------------------------------
-- At most one System Admin per auth type → one LOCAL (break-glass) + one ENTRA (C6)
CREATE UNIQUE INDEX "user_one_sysadmin_per_authtype" ON "user" ("authType") WHERE "isSystemAdmin" = true;
-- Only one local (break-glass) account can ever exist (P2 §3.2)
CREATE UNIQUE INDEX "user_one_local_account" ON "user" ("authType") WHERE "authType" = 'LOCAL';
-- At most one Owner per BU ("at least one" is enforced in app logic, except the migrated Default BU)
CREATE UNIQUE INDEX "BuMembership_one_owner_per_bu" ON "BuMembership" ("buId") WHERE "role" = 'OWNER';
