import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareResults } from '../compare';
import { parseChecksFile } from '../sql-parser';
import { classify } from './evaluate';
import { parseRuleSet } from './parse';

/**
 * examples/reference-data-sync (SPEC_FLOW_HEALTH §10): both checks files parse with the same check names, the
 * rule set parses, and a comparison classifies "in Ascend, not yet in Vertrax" by age (D-142).
 */
const root = path.resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(path.join(root, 'examples/reference-data-sync', p), 'utf8');

describe('reference data sync example', () => {
  const source = parseChecksFile(read('ascend_checks.sql'));
  const target = parseChecksFile(read('smartdrops_checks.sql'));
  const rules = parseRuleSet(read('rules.yaml'));

  it('parses: same checks on both sides, windowed source, valid rule set', () => {
    expect(source.errors).toEqual([]);
    expect(target.errors).toEqual([]);
    expect(source.checks.map((c) => c.name)).toEqual(['customer_accounts', 'ship_to_locations', 'equipment']);
    expect(target.checks.map((c) => c.name)).toEqual(source.checks.map((c) => c.name));
    for (const c of source.checks) {
      expect(c.keyColumns).toEqual(['ascend_id']);
      expect(c.ignoreColumns).toEqual(['sync_age']);
      expect(c.sql).toContain('{{window_end}}');
    }
    expect(rules.ok, JSON.stringify(rules)).toBe(true);
  });

  it('missing for under 60 minutes is Expected, older is Extreme, an orphan translation is Review', () => {
    if (!rules.ok) throw new Error('rule set');
    const check = source.checks[0];
    const out = compareResults(
      {
        columns: [{ name: 'ascend_id' }, { name: 'sync_age' }],
        rows: [
          ['C1', 'overdue'], // synced
          ['C2', 'within_60m'], // synced already
          ['C3', 'within_60m'], // not yet: inside the window
          ['C4', 'overdue'], // not after 60 minutes
        ],
      },
      { columns: [{ name: 'ascend_id' }], rows: [['C1'], ['C2'], ['C9']] },
      { keyColumns: check.keyColumns, ignoreColumns: check.ignoreColumns, tolerance: '0', caseInsensitive: false, trim: check.trim, maxDefects: 100 },
    );
    if (out.status === 'ERROR') throw new Error(out.errorMessage);
    const tiers = classify(rules.ruleSet, check.name, out.defects).map((d) => [d.type, d.key?.ascend_id, d.tier, d.ruleName]);
    expect(tiers).toEqual(
      expect.arrayContaining([
        ['MISSING_IN_TARGET', 'C3', 'EXPECTED', 'Still inside the sync window'],
        ['MISSING_IN_TARGET', 'C4', 'EXTREME', 'Not in Vertrax after 60 minutes'],
        ['MISSING_IN_SOURCE', 'C9', 'REVIEW', 'Translated but not in Ascend'],
      ]),
    );
    expect(tiers).toHaveLength(3); // no schema difference for the ignored sync_age
  });
});
