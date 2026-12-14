import { z } from 'zod';
import { DEFECT_TYPES } from '@/lib/compare/types';

/** P2 §5.4: a saved view stores a definition, never data. Validated on write and again on read. */

export const VIEW_RUN_STATUSES = ['RUNNING', 'PASSED', 'PASSED_WITH_EXCEPTIONS', 'NEEDS_REVIEW', 'FAILED', 'ERROR', 'SKIPPED', 'NOT_READY'] as const;
export const RELATIVE_RANGES = { '24h': 1, '7d': 7, '30d': 30 } as const;
export const MAX_RANGE_DAYS = 366;
export const WIDGETS = ['latestStatus', 'statusOverTime', 'defectsOverTime', 'topFailingChecks', 'runsList'] as const;
export type Widget = (typeof WIDGETS)[number];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const timeRangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('relative'), last: z.enum(Object.keys(RELATIVE_RANGES) as ['24h', '7d', '30d']) }),
  z
    .object({ kind: z.literal('absolute'), from: day, to: day })
    .refine((r) => r.from <= r.to, { message: '"From" must be on or before "to"', path: ['to'] })
    .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 < MAX_RANGE_DAYS, { message: `At most ${MAX_RANGE_DAYS} days`, path: ['to'] }),
]);
export type TimeRange = z.infer<typeof timeRangeSchema>;

export const viewDefinitionSchema = z
  .object({
    projectIds: z.union([z.literal('ALL'), z.array(z.string().trim().min(1).max(64)).min(1).max(200)]),
    timeRange: timeRangeSchema,
    filters: z
      .object({
        triggers: z.array(z.enum(['MANUAL', 'SCHEDULED'])).max(2).default([]),
        statuses: z.array(z.enum(VIEW_RUN_STATUSES)).max(VIEW_RUN_STATUSES.length).default([]),
        checkNames: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
        defectTypes: z.array(z.enum(DEFECT_TYPES)).max(DEFECT_TYPES.length).default([]),
        includeAccepted: z.boolean().default(true),
      })
      .strict()
      .default({ triggers: [], statuses: [], checkNames: [], defectTypes: [], includeAccepted: true }),
    layout: z
      .object(Object.fromEntries(WIDGETS.map((w) => [w, z.boolean().default(true)])) as Record<Widget, z.ZodDefault<z.ZodBoolean>>)
      .strict()
      .default(Object.fromEntries(WIDGETS.map((w) => [w, true])) as Record<Widget, boolean>),
  })
  .strict();
export type ViewDefinition = z.infer<typeof viewDefinitionSchema>;

export const viewCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).nullish(),
    visibility: z.enum(['PRIVATE', 'BU']).default('BU'),
    definition: viewDefinitionSchema,
  })
  .strict();

export const viewPatchSchema = viewCreateSchema.partial().strict();

export const viewExportQuerySchema = z.object({ widget: z.enum(['latestStatus', 'runsList']).default('runsList') });

/** Start (inclusive) and end (exclusive) of a range; absolute dates are whole UTC days (D-075). */
export function rangeBounds(r: TimeRange, now = new Date()): { from: Date; to: Date } {
  if (r.kind === 'relative') return { from: new Date(now.getTime() - RELATIVE_RANGES[r.last] * 86_400_000), to: now };
  return { from: new Date(`${r.from}T00:00:00Z`), to: new Date(Date.parse(`${r.to}T00:00:00Z`) + 86_400_000) };
}
