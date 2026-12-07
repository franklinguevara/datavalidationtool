export type RunOutcome = 'PASSED' | 'FAILED' | 'ERROR';

/** SPEC §8.1: ERROR if any check errored, else FAILED if any failed, else PASSED. No checks → ERROR. */
export function runStatusFrom(counts: { passed: number; failed: number; errored: number }): RunOutcome {
  if (counts.errored > 0) return 'ERROR';
  if (counts.failed > 0) return 'FAILED';
  if (counts.passed === 0) return 'ERROR';
  return 'PASSED';
}
