import 'server-only';
import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { logger } from '@/lib/logger';
import { ForbiddenError, NotFoundError, UnauthenticatedError } from '@/lib/authz/errors';
import { ServiceError } from '@/lib/projects/errors';
import { DirectoryError } from '@/lib/directory/graph';
import { RateLimitError } from '@/lib/rate-limit';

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

/**
 * Largest accepted JSON body: two 2 MB queries files plus keys/certs, with room for JSON escaping.
 * Field-level limits (SPEC §9.3) are enforced by the zod schemas.
 */
export const MAX_JSON_BODY_BYTES = 10 * 1024 * 1024;

/** Reads at most `limit` bytes; never buffers an oversized body. */
async function readCapped(req: Request, limit: number): Promise<string | null> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function readJson(
  req: Request,
  limit = MAX_JSON_BODY_BYTES,
  /** `allowEmpty`: an empty body is `undefined` instead of INVALID_JSON (optional bodies such as Run now). */
  opts: { allowEmpty?: boolean } = {},
): Promise<{ ok: true; body: unknown } | { ok: false; response: NextResponse }> {
  const text = req.body === null && opts.allowEmpty ? '' : await readCapped(req, limit).catch(() => ''); // a broken stream → INVALID_JSON below
  if (text === null) {
    return { ok: false, response: apiError(413, 'PAYLOAD_TOO_LARGE', `The request body must be at most ${Math.round(limit / 1024 / 1024)} MB`) };
  }
  if (opts.allowEmpty && text.trim() === '') return { ok: true, body: undefined };
  try {
    return { ok: true, body: JSON.parse(text) };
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
    if (e instanceof DirectoryError) return apiError(e.status, 'DIRECTORY_UNAVAILABLE', e.message);
    if (e instanceof RateLimitError) {
      const res = apiError(e.status, e.code, e.message);
      res.headers.set('Retry-After', String(e.retryAfterSeconds));
      return res;
    }
    if (e instanceof NotFoundError || e instanceof ForbiddenError || e instanceof UnauthenticatedError) {
      return apiError(e.status, e.code, e.message);
    }
    logger.error({ err: e instanceof Error ? e.message : String(e) }, 'unhandled API error');
    return apiError(500, 'INTERNAL_ERROR', 'Something went wrong');
  }
}
