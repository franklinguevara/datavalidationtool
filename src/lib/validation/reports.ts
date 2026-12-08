import { z } from 'zod';
import { DEFECT_TYPES } from '@/lib/compare/types';

const id = z.string().trim().min(1).max(64);
const reason = z.string().trim().min(10, 'Give a reason of at least 10 characters').max(2000);
const futureDate = z.coerce.date().refine((d) => d.getTime() > Date.now(), 'Choose a date in the future');

/** Which defects: explicit IDs, or "all defects of this type in this check" (P2 §5.2 bulk accept). */
const selection = z.union([
  z.object({ defectIds: z.array(id).min(1).max(1000) }),
  z.object({ checkResultId: id, type: z.enum(DEFECT_TYPES) }),
]);

export const acceptSchema = z.intersection(
  selection,
  z.object({ reason, createRule: z.boolean().default(false), ruleExpiresAt: futureDate.nullish() }),
);
export const unacceptSchema = selection;

export const ruleCreateSchema = z.object({
  checkName: z.string().trim().min(1).max(200),
  defectType: z.enum(DEFECT_TYPES),
  key: z.record(z.string(), z.unknown()).nullish(),
  column: z.string().trim().min(1).max(200).nullish(),
  reason,
  expiresAt: futureDate.nullish(),
});
export const rulePatchSchema = z
  .object({ enabled: z.boolean().optional(), reason: reason.optional(), expiresAt: futureDate.nullish() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export const COMMENT_MAX = 4000;
export const COMMENT_EDIT_MINUTES = 15;
export const commentCreateSchema = z.object({ body: z.string().trim().min(1).max(COMMENT_MAX), defectId: id.nullish() });
export const commentPatchSchema = z.object({ body: z.string().trim().min(1).max(COMMENT_MAX) });

export const signOffSchema = z.object({ note: z.string().trim().min(3).max(2000), confirmOpenDefects: z.boolean().default(false) });

export const bulkDeleteSchema = z.object({ runIds: z.array(id).min(1).max(200) });
