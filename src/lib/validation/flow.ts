import { z } from 'zod';

/** Request bodies and query parameters of the flow routes (SPEC_FLOW_HEALTH §9). */

export const MAX_FLOW_YAML_BYTES = 256 * 1024;

const yaml = z.string().min(1, 'The flow YAML is empty').max(MAX_FLOW_YAML_BYTES, 'The flow YAML is larger than 256 KB');
const changeNote = z.string().trim().max(500).nullish();
const id = z.string().min(1).max(64);

export const flowCreateSchema = z.object({ yaml, changeNote }).strict();
export const flowUpdateSchema = z.object({ yaml, changeNote }).strict();
export const flowValidateSchema = z.object({ yaml, flowId: id.nullish() }).strict();

export const FLOW_STATUSES = ['HEALTHY', 'DELAYED', 'DIVERGED', 'BROKEN', 'COMPLETED', 'CANCELLED'] as const;
export const FLOW_TIERS = ['MATCH', 'EXPECTED', 'REVIEW', 'EXTREME'] as const;
export const STAGE_STATES = ['DONE', 'PENDING', 'MISSING', 'WAITING', 'NA'] as const;
export const BOARD_VIEWS = ['open', 'closed', 'all'] as const;
export const BOARD_PAGE_SIZE = 50;

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => s || undefined)
    .optional();
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-15')
  .optional()
  .or(z.literal('').transform(() => undefined));

/**
 * `GET /api/projects/:id/flow-board?…` (FH §7, §9). Attribute filters are `attr.<name>=<value>` (customer,
 * region… as the flow's key map names them); unknown parameters are ignored.
 */
export const boardQuerySchema = z.object({
  flow: text(63),
  view: z.enum(BOARD_VIEWS).default('open'),
  status: z.enum(FLOW_STATUSES).optional(),
  tier: z.enum(FLOW_TIERS).optional(),
  stage: text(63),
  system: z.enum(['source', 'target']).optional(),
  state: z.enum(STAGE_STATES).optional(),
  rule: text(200),
  q: text(200),
  from: day,
  to: day,
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  attrs: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/), z.string().trim().min(1).max(200)).default({}),
});
export type BoardQuery = z.infer<typeof boardQuerySchema>;

/** URLSearchParams → the board query object (`attr.region=AK` → `attrs.region`). Empty values are dropped. */
export function boardQueryInput(sp: URLSearchParams | Record<string, string | string[] | undefined>): Record<string, unknown> {
  const entries: [string, string][] =
    sp instanceof URLSearchParams ? [...sp.entries()] : Object.entries(sp).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v] as [string, string]] : Array.isArray(v) && v[0] !== undefined ? [[k, v[0]] as [string, string]] : []));
  const out: Record<string, unknown> = {};
  const attrs: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (!v.trim()) continue;
    if (k.startsWith('attr.')) attrs[k.slice(5)] = v;
    else out[k] = v;
  }
  out.attrs = attrs;
  return out;
}
