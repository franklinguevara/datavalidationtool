import { z } from 'zod';
import { EVERY_N_HOURS_OPTIONS, validateCron, type ScheduleConfig } from '@/lib/schedule';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm (24-hour)');

export const scheduleConfigSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('MANUAL') }),
  z.object({ type: z.literal('DAILY'), time }),
  z.object({
    type: z.literal('TWICE_DAILY'),
    times: z.tuple([time, time]).refine(([a, b]) => a !== b, 'The two times must differ'),
  }),
  z.object({
    type: z.literal('EVERY_N_HOURS'),
    everyHours: z.literal(EVERY_N_HOURS_OPTIONS),
    minute: z.number().int().min(0).max(59),
  }),
  z.object({
    type: z.literal('CUSTOM'),
    cron: z.string().superRefine((cron, ctx) => {
      const r = validateCron(cron);
      if (!r.ok) ctx.addIssue({ code: 'custom', message: r.error });
    }),
  }),
]) satisfies z.ZodType<ScheduleConfig, unknown>;
