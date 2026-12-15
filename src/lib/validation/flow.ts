import { z } from 'zod';
import { timezoneSchema } from './project';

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
/** Triage filters (FH §6.1): open = Open, Investigating or Fix in progress. */
export const TRIAGE_VIEWS = ['open', 'overdue', 'unassigned', 'closed', 'any'] as const;
export const TRIAGE_STATUSES = ['OPEN', 'INVESTIGATING', 'FIX_IN_PROGRESS', 'RESOLVED', 'ACCEPTED'] as const;
export const OPEN_TRIAGE_STATUSES = ['OPEN', 'INVESTIGATING', 'FIX_IN_PROGRESS'] as const;
export const CAUSE_CATEGORIES = ['mapping', 'configuration', 'integration', 'reference-data timing', 'source data', 'other'] as const;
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
  triage: z.enum(TRIAGE_VIEWS).optional(),
  owner: text(64),
  cause: z.enum(CAUSE_CATEGORIES).optional(),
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

const reason = z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(1000);

/**
 * `PATCH /api/flow-instances/:id/triage` (FH §6.1). Every field optional; `reason` is required to accept.
 * Resolved needs a later run that shows the order Healthy, Completed or Cancelled (checked by the repo).
 */
export const triagePatchSchema = z
  .object({
    ownerUserId: id.nullable().optional(),
    status: z.enum(TRIAGE_STATUSES).optional(),
    causeCategory: z.enum(CAUSE_CATEGORIES).nullable().optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
    reason: reason.optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Nothing to change')
  .refine((b) => b.status !== 'ACCEPTED' || b.reason, { message: 'Give a reason to accept', path: ['reason'] });
export type TriagePatch = z.infer<typeof triagePatchSchema>;

/** `POST /api/flow-instances/bulk-triage`: the open triage items matching a board filter, at most 1,000. */
export const bulkTriageSchema = z
  .object({
    projectId: id,
    filter: z.record(z.string(), z.unknown()).default({}),
    set: z
      .object({ ownerUserId: id.nullable().optional(), status: z.enum(OPEN_TRIAGE_STATUSES).optional(), causeCategory: z.enum(CAUSE_CATEGORIES).nullable().optional() })
      .strict()
      .refine((b) => Object.keys(b).length > 0, 'Nothing to change'),
    /** The count the person confirmed; refused when the filter now matches a different number. */
    expected: z.number().int().min(1).max(1000),
  })
  .strict();
export const BULK_TRIAGE_MAX = 1000;

/** `PUT /api/projects/:id/business-calendar` (FH §5): business days for triage due dates, and the Delayed switch. */
export const businessCalendarSchema = z
  .object({
    workdays: z.array(z.number().int().min(1).max(7)).min(1, 'Choose at least one workday').max(7).transform((d) => [...new Set(d)].sort()),
    holidays: z
      .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Holidays are dates like 2026-12-25'))
      .max(366)
      .transform((d) => [...new Set(d)].sort()),
    timezone: timezoneSchema,
    triageDelayed: z.boolean().optional(),
  })
  .strict();

export const MAX_READINESS_YAML_BYTES = 32 * 1024;
/** `PUT /api/projects/:id/readiness`: the criteria YAML; null restores the default. */
export const readinessPutSchema = z.object({ yaml: z.string().max(MAX_READINESS_YAML_BYTES).nullable() }).strict();
