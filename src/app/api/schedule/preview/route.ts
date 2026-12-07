import { NextResponse } from 'next/server';
import { apiError, handle, readJson, validationError } from '@/lib/api';
import { describeSchedule, isHighFrequency, nextRunTimes, toCronExpressions } from '@/lib/schedule';
import { schedulePreviewSchema } from '@/lib/validation/project';

export const dynamic = 'force-dynamic';

/** Next-runs preview for the schedule form (SPEC §11): computed server-side with the same code the worker uses. */
export async function POST(req: Request) {
  return handle(async () => {
    const json = await readJson(req);
    if (!json.ok) return json.response;
    const parsed = schedulePreviewSchema.safeParse(json.body);
    if (!parsed.success) return validationError(parsed.error);
    const { schedule, timezone } = parsed.data;
    let crons: string[];
    try {
      crons = toCronExpressions(schedule);
    } catch (e) {
      return apiError(400, 'INVALID_SCHEDULE', e instanceof Error ? e.message : 'Invalid schedule');
    }
    return NextResponse.json({
      summary: describeSchedule(schedule, timezone),
      cronExpressions: crons,
      nextRuns: crons.length ? nextRunTimes(crons, timezone, 5).map((d) => d.toISOString()) : [],
      highFrequency: isHighFrequency(schedule),
    });
  });
}
