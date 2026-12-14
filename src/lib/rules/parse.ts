import type { ParseResult } from './types';

/** STUB (lead): replaced by the rules-engine agent. */
export function parseRuleSet(yaml: string): ParseResult {
  void yaml;
  return { ok: false, errors: [{ severity: 'error', message: 'Rules engine not implemented yet' }], warnings: [] };
}
