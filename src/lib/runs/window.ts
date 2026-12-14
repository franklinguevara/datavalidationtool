import { previousInterval, type ScheduleType, type TimeWindow } from '@/lib/windows';
import type { RunSnapshot } from './snapshot';

/**
 * The run window (SPEC_MONITORS_AND_RULES §2.4, A6): the previous interval of the project's schedule at
 * `at`, as stored in the run snapshot. null for a MANUAL project or a schedule that cannot be read.
 */
export function runWindow(
  project: { scheduleType: string; cronExpressions: string[]; timezone: string },
  at: Date,
): { start: string; end: string } | null {
  try {
    const w = previousInterval({ ...project, scheduleType: project.scheduleType as ScheduleType }, at);
    return w ? { start: w.start.toISOString(), end: w.end.toISOString() } : null;
  } catch {
    return null;
  }
}

/** The window a run binds: from its snapshot; runs created before windows compute it from their start. */
export function snapshotWindow(
  snapshot: Pick<RunSnapshot, 'window'>,
  project: { scheduleType: string; cronExpressions: string[]; timezone: string },
  startedAt: Date,
): TimeWindow | null {
  const w = snapshot.window === undefined ? runWindow(project, startedAt) : snapshot.window;
  return w ? { start: new Date(w.start), end: new Date(w.end) } : null;
}
