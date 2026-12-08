import 'server-only';
import { prisma } from '@/lib/db';

/** App DB reachability for /api/health. */
export async function pingDatabase(): Promise<void> {
  await prisma.$queryRaw`SELECT 1`;
}
