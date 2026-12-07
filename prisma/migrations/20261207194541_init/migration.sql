-- CreateEnum
CREATE TYPE "DbRole" AS ENUM ('SOURCE', 'TARGET');

-- CreateEnum
CREATE TYPE "DbEngine" AS ENUM ('POSTGRES', 'MYSQL', 'MSSQL', 'SNOWFLAKE', 'ORACLE');

-- CreateEnum
CREATE TYPE "ConnectionType" AS ENUM ('DIRECT', 'SSH_TUNNEL');

-- CreateEnum
CREATE TYPE "DbAuthMethod" AS ENUM ('PASSWORD', 'KEY_PAIR', 'PAT');

-- CreateEnum
CREATE TYPE "SslMode" AS ENUM ('DISABLE', 'REQUIRE', 'VERIFY_FULL');

-- CreateEnum
CREATE TYPE "SshAuthMethod" AS ENUM ('PASSWORD', 'PRIVATE_KEY');

-- CreateEnum
CREATE TYPE "ScheduleType" AS ENUM ('MANUAL', 'DAILY', 'TWICE_DAILY', 'EVERY_N_HOURS', 'CUSTOM');

-- CreateEnum
CREATE TYPE "RunTrigger" AS ENUM ('MANUAL', 'SCHEDULED');

-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('RUNNING', 'PASSED', 'FAILED', 'ERROR', 'SKIPPED');

-- CreateEnum
CREATE TYPE "CheckStatus" AS ENUM ('PASS', 'FAIL', 'ERROR');

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "scheduleType" "ScheduleType" NOT NULL DEFAULT 'MANUAL',
    "scheduleConfig" JSONB,
    "cronExpressions" TEXT[],
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Connection" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "role" "DbRole" NOT NULL,
    "label" TEXT NOT NULL,
    "engine" "DbEngine" NOT NULL,
    "connectionType" "ConnectionType" NOT NULL DEFAULT 'DIRECT',
    "host" TEXT,
    "port" INTEGER,
    "database" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "authMethod" "DbAuthMethod" NOT NULL DEFAULT 'PASSWORD',
    "passwordEnc" TEXT,
    "privateKeyEnc" TEXT,
    "privateKeyPassphraseEnc" TEXT,
    "tokenEnc" TEXT,
    "sfAccount" TEXT,
    "sfWarehouse" TEXT,
    "sfSchema" TEXT,
    "sfRole" TEXT,
    "sslMode" "SslMode" NOT NULL DEFAULT 'REQUIRE',
    "caCertEnc" TEXT,
    "options" JSONB,
    "queryTimeoutSec" INTEGER NOT NULL DEFAULT 300,
    "sshHost" TEXT,
    "sshPort" INTEGER DEFAULT 22,
    "sshUsername" TEXT,
    "sshAuthMethod" "SshAuthMethod",
    "sshPasswordEnc" TEXT,
    "sshPrivateKeyEnc" TEXT,
    "sshPassphraseEnc" TEXT,
    "sqlFileName" TEXT,
    "sqlFileContent" TEXT,
    "sqlUploadedAt" TIMESTAMP(3),
    "lastTestedAt" TIMESTAMP(3),
    "lastTestOk" BOOLEAN,
    "lastTestMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Connection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Check" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "sourceSql" TEXT NOT NULL,
    "targetSql" TEXT NOT NULL,
    "keyColumns" TEXT[],
    "ignoreColumns" TEXT[],
    "tolerance" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "caseInsensitive" BOOLEAN NOT NULL DEFAULT false,
    "trim" BOOLEAN NOT NULL DEFAULT false,
    "disabled" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "Check_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Run" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "trigger" "RunTrigger" NOT NULL,
    "status" "RunStatus" NOT NULL,
    "statusReason" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "checksTotal" INTEGER NOT NULL DEFAULT 0,
    "checksPassed" INTEGER NOT NULL DEFAULT 0,
    "checksFailed" INTEGER NOT NULL DEFAULT 0,
    "checksErrored" INTEGER NOT NULL DEFAULT 0,
    "defectsTotal" INTEGER NOT NULL DEFAULT 0,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "Run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CheckResult" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "checkName" TEXT NOT NULL,
    "status" "CheckStatus" NOT NULL,
    "errorSide" "DbRole",
    "errorMessage" TEXT,
    "sourceRowCount" INTEGER,
    "targetRowCount" INTEGER,
    "sourceDurationMs" INTEGER,
    "targetDurationMs" INTEGER,
    "defectCount" INTEGER NOT NULL DEFAULT 0,
    "defectsStored" INTEGER NOT NULL DEFAULT 0,
    "defectSummary" JSONB,

    CONSTRAINT "CheckResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Defect" (
    "id" TEXT NOT NULL,
    "checkResultId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "key" JSONB,
    "column" TEXT,
    "sourceValue" TEXT,
    "targetValue" TEXT,
    "count" INTEGER NOT NULL DEFAULT 1,
    "row" JSONB,

    CONSTRAINT "Defect_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Project_name_key" ON "Project"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Connection_projectId_role_key" ON "Connection"("projectId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "Check_projectId_name_key" ON "Check"("projectId", "name");

-- CreateIndex
CREATE INDEX "Run_projectId_startedAt_idx" ON "Run"("projectId", "startedAt");

-- CreateIndex
CREATE INDEX "CheckResult_runId_idx" ON "CheckResult"("runId");

-- CreateIndex
CREATE INDEX "Defect_checkResultId_type_idx" ON "Defect"("checkResultId", "type");

-- AddForeignKey
ALTER TABLE "Connection" ADD CONSTRAINT "Connection_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Check" ADD CONSTRAINT "Check_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Run" ADD CONSTRAINT "Run_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckResult" ADD CONSTRAINT "CheckResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_checkResultId_fkey" FOREIGN KEY ("checkResultId") REFERENCES "CheckResult"("id") ON DELETE CASCADE ON UPDATE CASCADE;
