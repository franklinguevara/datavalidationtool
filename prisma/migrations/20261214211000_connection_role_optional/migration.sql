-- Connections added for monitors have no project-form role (D-121); PostgreSQL unique indexes allow many NULLs.
-- AlterTable
ALTER TABLE "Connection" ALTER COLUMN "role" DROP NOT NULL;

