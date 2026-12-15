import { z } from 'zod';
import { scheduleConfigSchema } from './schedule';
import { timezoneSchema } from './project';

const id = z.string().min(1).max(64);
const minutes = (max: number) => z.number().int().min(1).max(max);

export const checkSelectionSchema = z.union([z.literal('ALL'), z.array(z.string().trim().min(1).max(200)).min(1, 'Select at least one check').max(500)]);

export const windowSchema = z
  .discriminatedUnion('mode', [
    z.object({ mode: z.literal('NONE') }),
    z.object({ mode: z.literal('PREVIOUS_INTERVAL'), lagMinutes: z.number().int().min(0).max(7 * 24 * 60).default(0) }),
    z.object({ mode: z.literal('ROLLING'), rollingMinutes: minutes(366 * 24 * 60), lagMinutes: z.number().int().min(0).max(7 * 24 * 60).default(0) }),
  ])
  .default({ mode: 'NONE' });

export const freshnessSchema = z
  .object({
    sourceSql: z.string().trim().max(20_000).nullish(),
    targetSql: z.string().trim().max(20_000).nullish(),
    retryEveryMinutes: minutes(24 * 60).default(15),
    maxWaitMinutes: minutes(7 * 24 * 60).default(120),
  })
  .refine((f) => Boolean(f.sourceSql || f.targetSql), { message: 'Write a freshness query for the source, the target or both', path: ['sourceSql'] });
export type FreshnessConfig = z.infer<typeof freshnessSchema>;

export const upstreamLinkSchema = z.object({ monitorId: id, condition: z.enum(['ON_SUCCESS', 'ON_COMPLETION']).default('ON_SUCCESS') });

export const monitorInputSchema = z.object({
  name: z.string().trim().min(1, 'Monitor name is required').max(120),
  description: z.string().trim().max(2000).nullish(),
  sourceConnectionId: id,
  targetConnectionId: id,
  querySetId: id,
  checkSelection: checkSelectionSchema.default('ALL'),
  ruleSetId: id.nullish(),
  enabled: z.boolean().default(true),
  schedule: scheduleConfigSchema.default({ type: 'MANUAL' }),
  timezone: timezoneSchema,
  window: windowSchema,
  freshness: freshnessSchema.nullish(),
  keepMatchedKeys: z.boolean().default(false),
  upstream: z.array(upstreamLinkSchema).max(20).default([]),
  /** FH §1: a flow monitor's third connection (SmartDrops) and its flow definition. */
  bridgeConnectionId: id.nullish(),
  flowDefinitionId: id.nullish(),
});
export type MonitorInput = z.infer<typeof monitorInputSchema>;

/** POST /api/monitors/:id/runs (MR §13). */
export const monitorRunNowSchema = z
  .object({
    checks: z.array(z.string().trim().min(1).max(200)).min(1).max(500).optional(),
    window: z.object({ start: z.coerce.date(), end: z.coerce.date() }).optional(),
  })
  .strict();
export type MonitorRunNowInput = z.infer<typeof monitorRunNowSchema>;
