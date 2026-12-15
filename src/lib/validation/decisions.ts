import { z } from 'zod';

const id = z.string().trim().min(1).max(64);
const reason = z.string().trim().min(10, 'Give a reason of at least 10 characters').max(2000);
const toTier = z.enum(['EXPECTED', 'REVIEW', 'EXTREME']);

/**
 * `POST /api/runs/:id/decisions` (MR §8, §13): set the tier of chosen differences, or of every difference in
 * the same check and column with the same pattern as one of them. Match is computed, never assigned (A2).
 */
export const decisionSchema = z.union([
  z.object({ defectIds: z.array(id).min(1).max(10_000), toTier, reason }).strict(),
  z.object({ samePatternOf: id, toTier, reason }).strict(),
]);
export type DecisionInput = z.infer<typeof decisionSchema>;

/** §9.4 review actions. Accept may edit the YAML and choose the rule set and position (0-based index in `rules`). */
export const suggestionAcceptSchema = z
  .object({
    ruleSetId: id,
    yaml: z.string().min(1).max(20_000).optional(),
    position: z.number().int().min(0).max(10_000).optional(),
    changeNote: z.string().trim().max(500).optional(),
  })
  .strict();
export const suggestionDismissSchema = z.object({ reason }).strict();
export const suggestionSnoozeSchema = z.object({ days: z.number().int().min(1).max(90).default(30) }).strict();
