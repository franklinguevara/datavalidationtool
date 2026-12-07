import 'server-only';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@/generated/prisma/client';
import { env } from './env';

const globalForPrisma = globalThis as unknown as { __dvtPrisma?: PrismaClient };

function client(): PrismaClient {
  if (!globalForPrisma.__dvtPrisma) {
    const adapter = new PrismaPg({ connectionString: env().DATABASE_URL });
    globalForPrisma.__dvtPrisma = new PrismaClient({ adapter });
  }
  return globalForPrisma.__dvtPrisma;
}

/**
 * Shared Prisma client (one per process; survives dev hot reloads). Created on first use, not on
 * import, so `next build` (and the Docker image build) can load route modules without runtime env.
 */
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const c = client();
    const value = Reflect.get(c, prop, c);
    return typeof value === 'function' ? value.bind(c) : value;
  },
});
