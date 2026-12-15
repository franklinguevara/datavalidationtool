/**
 * The shape of a flow definition YAML (SPEC_FLOW_HEALTH §2.2–2.5), as zod schemas over the parsed document.
 * Structure only (keys, types, enums); cross-references and durations are checked in validate.ts.
 * Pure: safe for client components (the flow editor validates as you type).
 */
import { z } from 'zod';

const name = z.string().trim().min(1);
const number = z.union([z.number(), z.string().trim().regex(/^\d+(\.\d+)?$/)]).transform((v) => String(v));
const tier = z.enum(['expected', 'review', 'extreme']);
const state = z.enum(['done', 'pending', 'missing', 'na']);
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const keyMapSchema = z.strictObject({
  connection: z.enum(['bridge', 'source', 'target']),
  check: name,
  key: name,
  source_id: name,
  target_id: name,
  started_at: name,
  attributes: z.array(name).optional(),
});

export const stageSchema = z.strictObject({
  id: z.string().trim().regex(/^[a-z][a-z0-9_]*$/, 'use lowercase letters, digits and _'),
  label: name,
  check: name.optional(),
  side: z.enum(['both', 'source_only', 'target_only']).optional(),
  from_key_map: name.optional(),
  time: name.optional(),
  after: name.optional(),
  within: z.string().optional(),
  cardinality: z.enum(['one', 'many']).optional(),
  line_key: name.optional(),
  totals: z.array(name).optional(),
  repeatable: z.boolean().optional(),
  applies_to: z.record(z.string(), scalar).optional(),
  compare: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

export const endingSchema = z.strictObject({
  when_stage_done: name.optional(),
  check: name.optional(),
  time: name.optional(),
  from_any_stage: z.boolean().optional(),
  /** Cancel-type endings: how long the other system may take to show the same ending (D-138; default 1h). */
  within: z.string().optional(),
});

export const correctionsSchema = z.strictObject({
  check: name,
  time: name,
  reopens_for: z.string(),
});

export const conditionSchema = z.strictObject({
  stage: name.optional(),
  source: state.optional(),
  target: state.optional(),
  overdue: z.boolean().optional(),
  out_of_order: z.boolean().optional(),
  ending_differs: z.boolean().optional(),
  count_differs: z.boolean().optional(),
  totals_differ: z.strictObject({ within_abs: number.optional(), within_pct: number.optional() }).optional(),
  target_lag_minutes_gte: z.number().int().min(0).optional(),
  source_lag_minutes_gte: z.number().int().min(0).optional(),
  unmapped: z.boolean().optional(),
});

export const healthRuleSchema = z.strictObject({
  name,
  when: conditionSchema.optional(),
  tier: tier.optional(),
  use_rule_set: z.boolean().optional(),
});

export const flowDocumentSchema = z.strictObject({
  version: z.literal(1),
  flow: z.string().trim().regex(/^[a-z][a-z0-9_]*$/, 'use lowercase letters, digits and _'),
  label: name,
  entity: name,
  track_for: z.string(),
  systems: z.strictObject({ source: name, target: name }),
  key_map: keyMapSchema,
  stages: z.array(stageSchema),
  endings: z.record(z.string(), endingSchema),
  corrections: correctionsSchema.optional(),
  health_rules: z.array(healthRuleSchema).optional(),
});

export type FlowDocument = z.infer<typeof flowDocumentSchema>;
