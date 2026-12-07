import 'server-only';
import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { logger } from '@/lib/logger';
import { ServiceError } from '@/lib/projects/errors';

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

/**
 * Runs a route body; a `ServiceError` becomes its `{ error }` response, anything else a generic 500
 * (the message is logged, never returned: it could carry driver details).
 */
export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ServiceError) return apiError(e.status, e.code, e.message, e.details);
    logger.error({ err: e instanceof Error ? e.message : String(e) }, 'unhandled API error');
    return apiError(500, 'INTERNAL_ERROR', 'Something went wrong');
  }
}
