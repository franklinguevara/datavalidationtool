import 'server-only';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@/generated/prisma/client';
import { env } from './env';

const globalForPrisma = globalThis as unknown as { __dvtPrismaClients?: Map<typeof PrismaClient, PrismaClient> };

/**
 * One client per generated PrismaClient class. After `prisma generate` the dev server hot-reloads a new
 * class, and a client cached from the old one rejects new fields ("Unknown field … for select"), so the new
 * class gets its own client. In production there is one class, so one client per process.
 */
function client(): PrismaClient {
  const clients = (globalForPrisma.__dvtPrismaClients ??= new Map());
  let c = clients.get(PrismaClient);
  if (!c) {
    c = new PrismaClient({ adapter: new PrismaPg({ connectionString: env().DATABASE_URL }) });
    clients.set(PrismaClient, c);
  }
  return c;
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
