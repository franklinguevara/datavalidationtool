import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireActor } from '@/lib/auth/actor';
import { listBusForActor } from '@/lib/repos/bus';

export const dynamic = 'force-dynamic';

/** `GET /api/bus` (P2 §9, `bu:read`): the actor's BUs; every BU for System Admins. */
export async function GET(req: Request) {
  return handle(async () => {
    const { actor } = await requireActor(req);
    return NextResponse.json({ bus: await listBusForActor(actor) });
  });
}
