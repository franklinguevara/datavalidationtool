import { getAuth } from '@/lib/auth/server';

export const dynamic = 'force-dynamic';

/** Better Auth endpoints (P2 §3). Only the allowlisted paths answer (src/lib/auth/paths.ts). */
export function GET(req: Request): Promise<Response> {
  return getAuth().handler(req);
}

export function POST(req: Request): Promise<Response> {
  return getAuth().handler(req);
}
