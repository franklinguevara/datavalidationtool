import { z } from 'zod';
import { DEFECT_TYPES } from '@/lib/compare/types';
import { byteLength, connectionInputSchema, DB_ROLES } from './connection';
import { scheduleConfigSchema } from './schedule';

/** SPEC §9.3: `.sql` files only, max 2 MB. */
export const MAX_SQL_FILE_BYTES = 2 * 1024 * 1024;

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const timezoneSchema = z.string().min(1).refine(isValidTimezone, 'Unknown timezone (use an IANA name, e.g. America/Guatemala)');

export const sqlFileSchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine((n) => n.toLowerCase().endsWith('.sql'), 'Only .sql files are accepted'),
  content: z.string().refine((c) => byteLength(c) <= MAX_SQL_FILE_BYTES, 'The .sql file must be at most 2 MB'),
});
export type SqlFileInput = z.infer<typeof sqlFileSchema>;

/** Result of the "Test connection" button, saved with the connection (D-023). */
export const lastTestSchema = z.object({
  ok: z.boolean(),
  message: z.string().max(500),
});

export const connectionWithFileSchema = z.object({
  connection: connectionInputSchema,
  /** null on the target = "Use the same queries file as source". */
  sqlFile: sqlFileSchema.nullable(),
  lastTest: lastTestSchema.nullish(),
});

export const projectNameSchema = z.string().trim().min(1, 'Project name is required').max(120);

export const projectCreateSchema = z
  .object({
    /** Target BU; verified against the actor's memberships (P2 §9). */
    buId: z.string().min(1).max(64),
    name: projectNameSchema,
    description: z.string().trim().max(2000).nullish(),
    timezone: timezoneSchema,
    schedule: scheduleConfigSchema,
    source: connectionWithFileSchema,
    target: connectionWithFileSchema,
  })
  .superRefine((p, ctx) => {
    if (!p.source.sqlFile) {
      ctx.addIssue({ code: 'custom', path: ['source', 'sqlFile'], message: 'Upload the source queries file' });
    }
  });
export type ProjectCreateInput = z.infer<typeof projectCreateSchema>;

export const projectPatchSchema = z
  .object({
    name: projectNameSchema.optional(),
    description: z.string().trim().max(2000).nullish(),
    enabled: z.boolean().optional(),
    timezone: timezoneSchema.optional(),
    schedule: scheduleConfigSchema.optional(),
  })
  .refine((p) => Object.keys(p).length > 0, 'Nothing to update');
export type ProjectPatchInput = z.infer<typeof projectPatchSchema>;

export const connectionUpdateSchema = z.object({
  connection: connectionInputSchema,
  lastTest: lastTestSchema.nullish(),
});

export const sqlUploadSchema = z.object({
  /** null clears the target file (= reuse the source file). */
  sqlFile: sqlFileSchema.nullable(),
});

export const sqlParseRequestSchema = z.union([
  z.object({ content: z.string().max(MAX_SQL_FILE_BYTES) }),
  z.object({ source: z.string().max(MAX_SQL_FILE_BYTES), target: z.string().max(MAX_SQL_FILE_BYTES).nullable() }),
]);

export const checkPatchSchema = z.object({ disabled: z.boolean() });

export const schedulePreviewSchema = z.object({ schedule: scheduleConfigSchema, timezone: timezoneSchema });

export const roleParamSchema = z.enum(DB_ROLES);

/** `?page=` → a positive integer (bad values fall back to page 1). */
export function pageParam(raw: string | null | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

export const DEFECT_TIER_FILTERS = ['EXPECTED', 'REVIEW', 'EXTREME'] as const;
export type DefectTierFilter = (typeof DEFECT_TIER_FILTERS)[number];

export const defectQuerySchema = z.object({
  type: z.enum(DEFECT_TYPES).optional(),
  column: z.string().trim().max(200).optional(),
  status: z.enum(['OPEN', 'ACCEPTED']).optional(),
  /** Effective tier(s), comma-separated (`EXPECTED,REVIEW`); ACCEPTED defects count as EXPECTED. */
  tier: z
    .string()
    .optional()
    .transform((v) => (v ? [...new Set(v.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean))] : undefined))
    .pipe(z.array(z.enum(DEFECT_TIER_FILTERS)).optional()),
  page: z.string().optional().transform(pageParam),
});

/** Query string → defectQuerySchema input; a repeated `tier` joins into one comma list. */
export function defectQueryInput(sp: URLSearchParams): Record<string, string> {
  const o = Object.fromEntries(sp);
  const tiers = sp.getAll('tier');
  if (tiers.length) o.tier = tiers.join(',');
  return o;
}

/** `POST /api/projects/:id/query-sets` (MR §4.1). No target file = the source file on both sides (SPEC §5.3). */
export const querySetCreateSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(100),
    description: z.string().trim().max(2000).nullish(),
    sourceFile: sqlFileSchema,
    targetFile: sqlFileSchema.nullish(),
  })
  .strict();
export type QuerySetCreateInput = z.infer<typeof querySetCreateSchema>;

/** `PUT /api/query-sets/:id`: omitted fields are kept; `targetFile: null` = reuse the source file. */
export const querySetUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(2000).nullish(),
    sourceFile: sqlFileSchema.optional(),
    targetFile: sqlFileSchema.nullable().optional(),
  })
  .strict();
export type QuerySetUpdateInput = z.infer<typeof querySetUpdateSchema>;
