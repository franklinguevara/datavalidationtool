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

const yamlText = z
  .string()
  .min(1, 'The rule set is empty')
  .refine((s) => Buffer.byteLength(s, 'utf8') <= MAX_RULE_SET_BYTES, `The rule set must be at most ${MAX_RULE_SET_BYTES / 1024} KB`);
const changeNote = z.string().trim().max(500).optional();

/** `POST /api/projects/:id/rule-sets` (MR §4.2). */
export const ruleSetCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(1000).nullish(),
    yaml: yamlText,
    changeNote,
  })
  .strict();
export type RuleSetCreateInput = z.infer<typeof ruleSetCreateSchema>;

/** `PUT /api/rule-sets/:id`: a new YAML writes a new version. */
export const ruleSetUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(1000).nullish(),
    yaml: yamlText.optional(),
    changeNote,
  })
  .strict();
export type RuleSetUpdateInput = z.infer<typeof ruleSetUpdateSchema>;

/** `POST /api/rule-sets/validate`: optional rule set for the §6.6 context warnings. */
export const ruleSetValidateSchema = z.object({ yaml: yamlText, ruleSetId: z.string().min(1).optional() }).strict();

/** `POST /api/rule-sets/:id/dry-run` (§6.7): unsaved YAML against a run's stored differences. */
export const ruleSetDryRunSchema = z.object({ yaml: yamlText, runId: z.string().min(1) }).strict();

/** `POST /api/runs/:id/reclassify`: apply the monitor's current rule set version; `dryRun` only reports. */
export const reclassifySchema = z.object({ dryRun: z.boolean().default(false) }).strict();
