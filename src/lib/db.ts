import 'server-only';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@/generated/prisma/client';
import { env } from './env';

const globalForPrisma = globalThis as unknown as { __dvtPrisma?: PrismaClient };

function createClient(): PrismaClient {
  const adapter = new PrismaPg({ connectionString: env().DATABASE_URL });
  return new PrismaClient({ adapter });
}

/** Shared Prisma client (one per process; survives dev hot reloads). */
export const prisma: PrismaClient = globalForPrisma.__dvtPrisma ?? createClient();
if (process.env.NODE_ENV !== 'production') globalForPrisma.__dvtPrisma = prisma;
