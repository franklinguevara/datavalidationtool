import { describe, expect, it } from 'vitest';
import { parseRuleSet } from './parse';
import { detectPatterns } from './patterns';
import { buildSuggestions, insertRule, parseRuleSnippet, proposedPosition, ruleCatches, type DecisionEvidence } from './suggestions';
import type { RuleTier } from './tiers';

const NOW = new Date('2026-12-15T12:00:00Z');
let n = 0;

function decision(over: Partial<DecisionEvidence> & { s?: string | null; t?: string | null } = {}): DecisionEvidence {
  const s = over.s === undefined ? '1-305-555-0100' : over.s;
  const t = over.t === undefined ? '3055550100' : over.t;
  const type = over.defectType ?? 'VALUE_MISMATCH';
  const column = over.column === undefined ? 'phone' : over.column;
  n++;
  return {
    id: `d${String(n).padStart(3, '0')}`,
    runId: 'r1',
    monitorId: 'm1',
    checkName: 'transactions',
    column,
    defectType: type,
    toTier: 'EXPECTED',
    patterns: detectPatterns({ type, column, sourceValue: s, targetValue: t }),
    reason: 'Country code dropped by the target',
    bulkGroupId: null,
    createdAt: new Date(NOW.getTime() - 86_400_000),
    sourceValue: s,
    targetValue: t,
    authorName: 'Ana',
    ...over,
  };
}

const cfg = { minEvidence: 5, minRuns: 2, now: NOW };
const fiveOverTwoRuns = (over: Partial<DecisionEvidence> = {}) => [
  ...[1, 2, 3].map(() => decision({ runId: 'r1', ...over })),
  ...[1, 2].map(() => decision({ runId: 'r2', ...over })),
];

describe('buildSuggestions — thresholds (§9.3, A4)', () => {
  it('5 consistent decisions over 2 runs → one suggestion', () => {
    const { suggestions, conflicts } = buildSuggestions(fiveOverTwoRuns(), cfg);
    expect(conflicts).toEqual([]);
    expect(suggestions).toHaveLength(1);
    const s = suggestions[0]!;
    expect(s).toMatchObject({ checkName: 'transactions', column: 'phone', pattern: 'eq:digits_only+strip_leading:1', tier: 'EXPECTED', evidence: 5, runs: 2 });
    expect(s.decisionIds).toHaveLength(5);
    expect(s.monitorIds).toEqual(['m1']);
  });

  it('4 decisions, or 5 from one run, are not enough', () => {
    expect(buildSuggestions(fiveOverTwoRuns().slice(0, 4), cfg).suggestions).toEqual([]);
    expect(buildSuggestions([1, 2, 3, 4, 5].map(() => decision({ runId: 'r1' })), cfg).suggestions).toEqual([]);
  });

  it('the thresholds come from the config', () => {
    expect(buildSuggestions(fiveOverTwoRuns().slice(2, 5), { ...cfg, minEvidence: 3 }).suggestions).toHaveLength(1);
    expect(buildSuggestions(fiveOverTwoRuns(), { ...cfg, minRuns: 3 }).suggestions).toEqual([]);
  });

  it('a bulk action counts once per run', () => {
    const bulk = [1, 2, 3, 4, 5, 6].map(() => decision({ runId: 'r1', bulkGroupId: 'b1' }));
    const single = decision({ runId: 'r2' });
    expect(buildSuggestions([...bulk, single], cfg).suggestions).toEqual([]);
    const more = [1, 2, 3].map(() => decision({ runId: 'r2' }));
    const s = buildSuggestions([...bulk, single, ...more], cfg).suggestions;
    expect(s).toHaveLength(1);
    expect(s[0]!.evidence).toBe(5); // 1 (bulk) + 4 singles
  });

  it('groups by check, column, most specific pattern and tier', () => {
    const other = fiveOverTwoRuns({ column: 'fax' });
    const { suggestions } = buildSuggestions([...fiveOverTwoRuns(), ...other], cfg);
    expect(suggestions.map((s) => s.column).sort()).toEqual(['fax', 'phone']);
  });

  it('unexplained differences make no suggestion', () => {
    const unexplained = fiveOverTwoRuns({ s: 'Miami', t: 'Tampa' } as Partial<DecisionEvidence>);
    expect(buildSuggestions(unexplained, cfg).suggestions).toEqual([]);
  });

  it('a consistent time shift becomes a time_shift_hours rule that catches its examples', () => {
    const shifted = fiveOverTwoRuns({ s: '2026-12-01 23:00:00', t: '2026-12-02 04:00:00' } as Partial<DecisionEvidence>);
    const [s] = buildSuggestions(shifted, cfg).suggestions;
    expect(s).toMatchObject({ pattern: 'eq:time_shift:5' });
    expect(s!.yaml).toContain('time_shift_hours: 5');
    const parsed = parseRuleSnippet(s!.yaml);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    for (const d of shifted) expect(ruleCatches(parsed.rule, d.checkName, { type: d.defectType, column: d.column, sourceValue: d.sourceValue, targetValue: d.targetValue })).toBe(true);
  });
});

describe('buildSuggestions — conflicts', () => {
  it('a recent decision for another tier blocks the group and is listed as a conflict', () => {
    const extreme = decision({ runId: 'r3', toTier: 'EXTREME' as RuleTier });
    const { suggestions, conflicts } = buildSuggestions([...fiveOverTwoRuns(), extreme], cfg);
    expect(suggestions).toEqual([]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ checkName: 'transactions', column: 'phone', pattern: 'eq:digits_only+strip_leading:1' });
    expect(conflicts[0]!.tiers.map((t) => [t.tier, t.decisions])).toEqual([
      ['EXPECTED', 5],
      ['EXTREME', 1],
    ]);
  });

  it('a conflicting decision older than 90 days no longer blocks', () => {
    const old = decision({ toTier: 'EXTREME' as RuleTier, createdAt: new Date(NOW.getTime() - 91 * 86_400_000) });
    const { suggestions, conflicts } = buildSuggestions([...fiveOverTwoRuns(), old], cfg);
    expect(suggestions).toHaveLength(1);
    expect(conflicts).toHaveLength(1); // still shown, the recent side is the one that counts
  });
});

describe('generated rule', () => {
  it('equal_after: YAML that validates, catches the evidence and names the authors', () => {
    const ds = fiveOverTwoRuns();
    ds[4] = { ...ds[4]!, authorName: 'Ben' };
    const s = buildSuggestions(ds, cfg).suggestions[0]!;
    expect(s.yaml).toBe(
      [
        '- name: "transactions · phone: Equal after digits_only then strip_leading \\"1\\" → expected"',
        '  when: { checks: ["transactions"], columns: ["phone"] }',
        '  equal_after: [digits_only, { strip_leading: "1" }]',
        '  tier: expected',
        '  note: "Suggested from 5 decisions by Ana, Ben"',
        '',
      ].join('\n'),
    );
    const parsed = parseRuleSnippet(s.yaml);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    for (const d of ds) expect(ruleCatches(parsed.rule, d.checkName, { type: d.defectType, column: d.column, sourceValue: d.sourceValue, targetValue: d.targetValue })).toBe(true);
    expect(ruleCatches(parsed.rule, 'transactions', { type: 'VALUE_MISMATCH', column: 'phone', sourceValue: '305', targetValue: '306' })).toBe(false);
  });

  it('single transforms are written bare; names and values with quotes stay valid YAML', () => {
    const ds = fiveOverTwoRuns({ s: 'ACME ', t: 'ACME', column: 'name "legal"' } as Partial<DecisionEvidence>);
    const s = buildSuggestions(ds, cfg).suggestions[0]!;
    expect(s.pattern).toBe('eq:trim');
    expect(s.yaml).toContain('equal_after: [trim]');
    expect(s.yaml).toContain('columns: ["name \\"legal\\""]');
    const parsed = parseRuleSnippet(s.yaml);
    expect(parsed.ok && parsed.rule.when.columns).toEqual(['name "legal"']);
  });

  it('numeric: tolerance = largest observed difference rounded up to a clean step', () => {
    const values: [string, string][] = [
      ['100.00', '100.02'],
      ['10.00', '10.03'],
      ['5.00', '5.01'],
      ['7.00', '7.04'],
      ['1.00', '1.05'],
    ];
    const ds = values.map(([s, t], i) => decision({ runId: i < 3 ? 'r1' : 'r2', column: 'amount', s, t, patterns: ['num:abs:0.05'] } as Partial<DecisionEvidence>));
    const s = buildSuggestions(ds, cfg).suggestions[0]!;
    expect(s.tolerance).toEqual({ measure: 'abs', value: '0.05', max: '0.05', observed: ['0.01', '0.02', '0.03', '0.04', '0.05'] });
    expect(s.yaml).toContain('numeric: { within_abs: 0.05 }');
    expect(s.ruleName).toContain('(≤ 0.05)');
    expect(parseRuleSnippet(s.yaml).ok).toBe(true);
  });

  it('structural: a rule on the defect type, without columns', () => {
    const ds = fiveOverTwoRuns({ defectType: 'MISSING_IN_TARGET', column: null, s: null, t: null, toTier: 'EXTREME' } as Partial<DecisionEvidence>);
    const s = buildSuggestions(ds, cfg).suggestions[0]!;
    expect(s.yaml).toContain('when: { checks: ["transactions"], defect_types: [MISSING_IN_TARGET] }');
    expect(s.yaml).toContain('tier: extreme');
    expect(s.yaml).not.toContain('equal_after');
    expect(parseRuleSnippet(s.yaml).ok).toBe(true);
  });
});

describe('position and insertion', () => {
  const ruleSetYaml = `version: 1
name: tx
# keep this comment
rules:
  - name: Missing rows
    when: { defect_types: [MISSING_IN_TARGET] }
    tier: extreme
  - name: Key fields
    when: { columns: [phone, customer] }
    tier: extreme
`;
  const example = { checkName: 'transactions', type: 'VALUE_MISMATCH', column: 'phone', sourceValue: '1-305-555-0100', targetValue: '3055550100' };

  it('proposes the position before the first rule that would catch the differences', () => {
    const rs = parseRuleSet(ruleSetYaml);
    if (!rs.ok) throw new Error('fixture');
    expect(proposedPosition(rs.ruleSet, [example])).toEqual({ index: 1, before: 'Key fields' });
    expect(proposedPosition(rs.ruleSet, [{ ...example, column: 'city' }])).toEqual({ index: 2, before: null });
  });

  it('inserts the rule, keeps comments, and the result validates and classifies the example as Expected', () => {
    const s = buildSuggestions(fiveOverTwoRuns(), cfg).suggestions[0]!;
    const out = insertRule(ruleSetYaml, s.yaml, 1);
    expect(out).toContain('# keep this comment');
    const rs = parseRuleSet(out);
    expect(rs.ok).toBe(true);
    if (!rs.ok) return;
    expect(rs.ruleSet.rules.map((r) => r.name)).toEqual(['Missing rows', s.ruleName, 'Key fields']);
  });

  it('inserts into an empty rules list', () => {
    const out = insertRule('version: 1\nname: empty\nrules:\n', '- name: x\n  when: {}\n  tier: expected\n', 0);
    const rs = parseRuleSet(out);
    expect(rs.ok && rs.ruleSet.rules.map((r) => r.name)).toEqual(['x']);
  });

  it('refuses a snippet that is not exactly one rule', () => {
    expect(() => insertRule(ruleSetYaml, '- name: a\n  when: {}\n  tier: expected\n- name: b\n  when: {}\n  tier: expected\n', 0)).toThrow(/exactly one rule/);
    expect(parseRuleSnippet('just text').ok).toBe(false);
  });
});
