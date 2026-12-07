import 'server-only';
import { NextResponse } from 'next/server';
import type { z } from 'zod';

/** Route handler failure body (CLAUDE.md conventions, SPEC §12): `{ error: { code, message, details? } }`. */
export function apiError(status: number, code: string, message: string, details?: unknown) {
  return NextResponse.json(
    { error: { code, message, ...(details === undefined ? {} : { details }) } },
    { status },
  );
}

/** zod issues → `[{ path, message }]` (never the submitted values, which may be secrets). */
export function validationError(error: z.ZodError) {
  const details = error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  return apiError(400, 'VALIDATION_ERROR', 'The request is invalid', details);
}

export async function readJson(
  req: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; response: NextResponse }> {
  try {
    return { ok: true, body: await req.json() };
  } catch {
    return { ok: false, response: apiError(400, 'INVALID_JSON', 'The request body must be valid JSON') };
  }
}
