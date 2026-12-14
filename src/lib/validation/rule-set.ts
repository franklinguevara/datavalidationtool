import { z } from 'zod';

/** Largest rule set accepted (SPEC_MONITORS_AND_RULES §6). */
export const MAX_RULE_SET_BYTES = 256 * 1024;

/** `PUT /api/projects/:id/rule-set`: the YAML text; empty or whitespace removes the rule set. */
export const ruleSetPutSchema = z.object({
  yaml: z
    .string()
    .refine((s) => Buffer.byteLength(s, 'utf8') <= MAX_RULE_SET_BYTES, `The rule set must be at most ${MAX_RULE_SET_BYTES / 1024} KB`),
});
export type RuleSetPutInput = z.infer<typeof ruleSetPutSchema>;
