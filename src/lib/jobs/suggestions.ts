import 'server-only';
import { logger } from '@/lib/logger';
import { refreshSuggestionsSafely } from '@/lib/repos/suggestions';
import { getBoss, SUGGESTION_QUEUE } from './boss';

export interface SuggestionJobData {
  projectId: string;
}

/**
 * Asks the worker to rebuild the project's rule suggestions (MR §9.3: after each run and each decision).
 * One job is queued per project at a time (`stately`, keyed by project), so a burst of decisions refreshes
 * once. Best effort: if the job cannot be queued the next run or decision tries again.
 */
export async function requestSuggestionRefresh(projectId: string): Promise<void> {
  try {
    const boss = await getBoss();
    const data: SuggestionJobData = { projectId };
    await boss.send(SUGGESTION_QUEUE, data, { singletonKey: projectId });
  } catch (err) {
    logger.warn({ projectId, err: err instanceof Error ? err.message : String(err) }, 'could not queue a rule suggestion refresh');
  }
}

export async function handleSuggestionJob(data: unknown): Promise<void> {
  const projectId = (data as Partial<SuggestionJobData> | null)?.projectId;
  if (typeof projectId === 'string' && projectId) await refreshSuggestionsSafely(projectId);
}
