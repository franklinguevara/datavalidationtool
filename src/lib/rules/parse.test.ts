import { describe, expect, it } from 'vitest';
import { parseRuleSet } from './parse';
import { SPEC_EXAMPLE_YAML } from './spec-example.fixture';
import type { ParseResult, RuleIssue, RuleSet } from './types';

function ok(yaml: string): { ruleSet: RuleSet; warnings: RuleIssue[] } {
  const r = parseRuleSet(yaml);
  if (!r.ok) throw new Error(`expected ok, got errors: ${JSON.stringify(r.errors)}`);
  return r;
}
function errors(yaml: string): RuleIssue[] {
  const r: ParseResult = parseRuleSet(yaml);
  if (r.ok) throw new Error('expected errors');
  return r.errors;
}
function errorText(yaml: string): string {
  return errors(yaml)
    .map((e) => e.message)
    .join('\n');
}

const head = 'version: 1\nname: t\n';
/** A rule set with the given rules block (YAML list items, indented 2). */
const withRules = (rules: string, extra = '') => `${head}${extra}rules:\n${rules}`;

describe('parseRuleSet: the §6.1 example', () => {
  it('parses with no errors and no warnings', () => {
    const { ruleSet, warnings } = ok(SPEC_EXAMPLE_YAML);
    expect(warnings).toEqual([]);
    expect(ruleSet.name).toBe('transaction-rules');
    expect(ruleSet.description).toBe('Ascend vs Vertrax transaction-level rules');
    expect(ruleSet.unmatchedTier).toBe('REVIEW');
    expect(ruleSet.rules.map((r) => [r.name, r.tier])).toEqual([
      ['Missing transaction', 'EXTREME'],
      ['Product code spacing and case', 'EXPECTED'],
      ['Key fields must match', 'EXTREME'],
      ['Phone number format', 'EXPECTED'],
      ['Fuel price to 4 decimals', 'EXPECTED'],
      ['Fuel cost large gap', 'EXTREME'],
      ['Fuel cost within tolerance', 'EXPECTED'],
      ['Tax line missing or extra', 'EXTREME'],
    ]);
  });

  it('resolves named normalizers, inline chains and numeric thresholds as strings', () => {
    const { ruleSet } = ok(SPEC_EXAMPLE_YAML);
    const byName = Object.fromEntries(ruleSet.rules.map((r) => [r.name, r]));
    expect(byName['Product code spacing and case']!.equalAfter).toEqual([{ op: 'trim' }, { op: 'upper' }]);
    expect(byName['Phone number format']!.equalAfter).toEqual([{ op: 'digits_only' }, { op: 'strip_leading', arg: '1' }]);
    expect(byName['Phone number format']!.when.columns).toEqual(['phone', '*_phone']);
    expect(byName['Fuel price to 4 decimals']!.equalAfter).toEqual([{ op: 'round', arg: 4 }]);
    expect(byName['Fuel cost large gap']!.numeric).toEqual({ abs_diff_gte: '100', combine: 'and' });
    expect(byName['Fuel cost within tolerance']!.numeric).toEqual({ within_abs: '0.05', within_pct: '0.1', combine: 'or' });
    expect(byName['Tax line missing or extra']!.when).toEqual({ checks: ['tax_lines'], defect_types: ['MISSING_IN_TARGET', 'MISSING_IN_SOURCE'] });
    expect(ruleSet.normalizers?.us_phone).toHaveLength(2);
    expect(byName['Missing transaction']!.enabled).toBe(true);
    expect(byName['Missing transaction']!.line).toBe(11);
  });
});

describe('parseRuleSet: valid variations', () => {
  it('defaults: unmatched_tier review, enabled true; name optional', () => {
    const { ruleSet } = ok('version: 1\nrules:\n  - name: a\n    when: {}\n    tier: review\n');
    expect(ruleSet.name).toBe('');
    expect(ruleSet.unmatchedTier).toBe('REVIEW');
    expect(ruleSet.rules[0]!.enabled).toBe(true);
    expect(ruleSet.rules[0]!.when).toEqual({});
  });

  it('map names a translation table (FH §3)', () => {
    expect(ok(withRules('  - name: a\n    when: { columns: [driver_id] }\n    equal_after: [trim, { map: ascend_to_ve }]\n    tier: expected\n')).ruleSet.rules[0]!.equalAfter).toEqual([{ op: 'trim' }, { op: 'map', arg: 'ascend_to_ve' }]);
    expect(errors(withRules('  - name: a\n    when: {}\n    equal_after: [map]\n    tier: expected\n')).map((e) => e.message)[0]).toContain('needs a value');
    expect(errors(withRules('  - name: a\n    when: {}\n    equal_after: [{ map: "Not A Name" }]\n    tier: expected\n')).map((e) => e.message)[0]).toContain('Transform "map" needs a table name');
  });

  it('time_shift_hours as the last step, inline or in a normalizer (§6.5)', () => {
    const inline = ok(withRules('  - name: a\n    when: { columns: [posted_at] }\n    equal_after: [trim, { time_shift_hours: -6 }]\n    tier: expected\n'));
    expect(inline.ruleSet.rules[0]!.equalAfter).toEqual([{ op: 'trim' }, { op: 'time_shift_hours', arg: -6 }]);
    const named = ok(`${head}normalizers:\n  utc_to_cst: [{ time_shift_hours: -6 }]\nrules:\n  - name: a\n    when: {}\n    equal_after: utc_to_cst\n    tier: expected\n`);
    expect(named.ruleSet.rules[0]!.equalAfter).toEqual([{ op: 'time_shift_hours', arg: -6 }]);
  });

  it('unmatched_tier extreme, enabled false, note, empty rules', () => {
    expect(ok(`${head}unmatched_tier: extreme\nrules: []\n`).ruleSet.unmatchedTier).toBe('EXTREME');
    expect(ok(`${head}rules:\n`).ruleSet.rules).toEqual([]);
    const { ruleSet } = ok(withRules('  - name: a\n    when: {}\n    tier: expected\n    enabled: false\n    note: agreed 12 Dec\n'));
    expect(ruleSet.rules[0]).toMatchObject({ enabled: false, note: 'agreed 12 Dec', tier: 'EXPECTED' });
  });

  it('single names instead of lists; defect types case-insensitive; regexes', () => {
    const { ruleSet } = ok(
      withRules('  - name: a\n    when: { checks: tx, columns: amt, defect_types: value_mismatch, source_matches: "^\\\\d+$", target_matches: "x" }\n    tier: review\n'),
    );
    expect(ruleSet.rules[0]!.when).toEqual({ checks: ['tx'], columns: ['amt'], defect_types: ['VALUE_MISMATCH'], source_matches: '^\\d+$', target_matches: 'x' });
  });

  it('every supported transform parses', () => {
    const { ruleSet } = ok(
      withRules(
        '  - name: a\n    when: {}\n    equal_after: [trim, collapse_spaces, lower, upper, digits_only, alnum_only, strip_leading_zeros, date_only, null_equals_empty, { strip_leading: "1" }, { strip_trailing: x }, { remove_chars: "-() " }, { round: 2 }, { truncate: 0 }]\n    tier: expected\n',
      ),
    );
    expect(ruleSet.rules[0]!.equalAfter).toHaveLength(14);
    expect(ruleSet.rules[0]!.equalAfter![11]).toEqual({ op: 'remove_chars', arg: '-() ' });
  });

  it('replace parses (with: empty or omitted value means "")', () => {
    const r = ok(withRules('  - name: a\n    when: {}\n    equal_after: [{ replace: { pattern: "^(?<p>[A-Z]+)-", with: "" } }, { replace: { pattern: x, with: } }]\n    tier: expected\n')).ruleSet.rules[0]!;
    expect(r.equalAfter).toEqual([
      { op: 'replace', pattern: '^(?<p>[A-Z]+)-', with: '' },
      { op: 'replace', pattern: 'x', with: '' },
    ]);
  });

  it('equal_after: a bare transform name or a single mapping works too', () => {
    expect(ok(withRules('  - name: a\n    when: {}\n    equal_after: trim\n    tier: expected\n')).ruleSet.rules[0]!.equalAfter).toEqual([{ op: 'trim' }]);
    expect(ok(withRules('  - name: a\n    when: {}\n    equal_after: { round: 2 }\n    tier: expected\n')).ruleSet.rules[0]!.equalAfter).toEqual([{ op: 'round', arg: 2 }]);
  });

  it('numeric: every key, thresholds kept as written', () => {
    const r = ok(withRules('  - name: a\n    when: {}\n    numeric: { within_abs: 0.10, within_pct: "2.5" }\n    tier: expected\n')).ruleSet.rules[0]!;
    expect(r.numeric).toEqual({ within_abs: '0.10', within_pct: '2.5', combine: 'and' });
    const g = ok(withRules('  - name: a\n    when: {}\n    numeric: { pct_diff_gte: 5, or_within_abs: 1 }\n    tier: extreme\n')).ruleSet.rules[0]!;
    expect(g.numeric).toEqual({ pct_diff_gte: '5', within_abs: '1', combine: 'or' });
    const big = ok(withRules('  - name: a\n    when: {}\n    numeric: { within_abs: 0.123456789012345678901 }\n    tier: expected\n')).ruleSet.rules[0]!;
    expect(big.numeric!.within_abs).toBe('0.123456789012345678901');
  });
});

describe('parseRuleSet: when.keys (D-116)', () => {
  it('a list of key mappings; values are kept as strings exactly as written, null stays null', () => {
    const { ruleSet } = ok(withRules('  - name: One row\n    when: { checks: [c], keys: [{ id: "42", region: US }, { id: 007, note: null }] }\n    tier: expected\n'));
    expect(ruleSet.rules[0].when.keys).toEqual([{ id: '42', region: 'US' }, { id: '007', note: null }]);
  });

  it('errors: not a list, an item not a mapping, an empty mapping, a nested value', () => {
    expect(errorText(withRules('  - name: r\n    when: { keys: { id: 1 } }\n    tier: expected\n'))).toMatch(/when.keys must be a list of key mappings/);
    expect(errorText(withRules('  - name: r\n    when: { keys: [42] }\n    tier: expected\n'))).toMatch(/when.keys must be a list of key mappings/);
    expect(errorText(withRules('  - name: r\n    when: { keys: [{}] }\n    tier: expected\n'))).toMatch(/when.keys/);
    expect(errorText(withRules('  - name: r\n    when: { keys: [{ id: [1] }] }\n    tier: expected\n'))).toMatch(/when.keys/);
  });
});

describe('parseRuleSet: errors (§6.6)', () => {
  it('invalid YAML reports the line', () => {
    const e = errors('version: 1\nrules:\n  - name: a\n    when: { columns: [x }\n');
    expect(e[0]!.message).toMatch(/^Invalid YAML/);
    expect(e[0]!.line).toBeGreaterThanOrEqual(4);
  });

  it('duplicate YAML keys', () => {
    expect(errorText('version: 1\nversion: 1\nrules: []\n')).toMatch(/Invalid YAML/);
  });

  it('not a mapping', () => {
    expect(errorText('- a\n- b\n')).toMatch(/must be a YAML mapping/);
    expect(errorText('')).toMatch(/must be a YAML mapping/);
  });

  it('version missing or not 1', () => {
    expect(errorText('rules: []\n')).toMatch(/version is required/);
    expect(errorText('version: 2\nrules: []\n')).toMatch(/version must be 1/);
    expect(errorText('version: "1"\nrules: []\n')).toMatch(/version must be 1/);
  });

  it('rules missing or not a list', () => {
    expect(errorText('version: 1\n')).toMatch(/rules is required/);
    expect(errorText('version: 1\nrules: {}\n')).toMatch(/rules must be a list/);
  });

  it('unknown top-level, rule, when and numeric keys, with lines', () => {
    const e = errors(`${head}colour: red\nrules:\n  - name: a\n    whn: {}\n    when: { column: [x] }\n    numeric: { within: 1 }\n    tier: review\n`);
    const msgs = e.map((x) => `${x.line}: ${x.message}`);
    expect(msgs.some((m) => /^3: Unknown key "colour"/.test(m))).toBe(true);
    expect(msgs.some((m) => /^6: Unknown key "whn"/.test(m))).toBe(true);
    expect(msgs.some((m) => /^7: Unknown key "column"/.test(m))).toBe(true);
    expect(msgs.some((m) => /^8: Unknown key "within"/.test(m))).toBe(true);
    expect(e.find((x) => /whn/.test(x.message))!.ruleName).toBe('a');
  });

  it('unknown transform, unsupported transforms, bad transform arguments', () => {
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [trim, squash]\n    tier: expected\n'))).toMatch(/Unknown transform "squash"/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ squash: 1 }]\n    tier: expected\n'))).toMatch(/Unknown transform "squash"/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ time_shift_hours: 15 }]\n    tier: expected\n'))).toMatch(/"time_shift_hours" needs a whole number of hours from -14 to 14, not 0/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ time_shift_hours: 0 }]\n    tier: expected\n'))).toMatch(/not 0/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ time_shift_hours: 1.5 }]\n    tier: expected\n'))).toMatch(/whole number of hours/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ time_shift_hours: 2 }, trim]\n    tier: expected\n'))).toMatch(/"time_shift_hours" must be the last step/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [time_shift_hours]\n    tier: expected\n'))).toMatch(/"time_shift_hours" needs a value/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [replace]\n    tier: expected\n'))).toMatch(/"replace" needs \{ replace/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ replace: { pattern: a } }]\n    tier: expected\n'))).toMatch(/"replace" needs \{ replace/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ replace: { pattern: a, with: b, flags: g } }]\n    tier: expected\n'))).toMatch(/Unknown key "flags" in replace/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ replace: { pattern: "a(?=b)", with: "" } }]\n    tier: expected\n'))).toMatch(/lookaround/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ replace: { pattern: "a(?<!b)", with: "" } }]\n    tier: expected\n'))).toMatch(/lookaround/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ replace: { pattern: "(a)\\\\1", with: "" } }]\n    tier: expected\n'))).toMatch(/backreference/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ replace: { pattern: "[a", with: "" } }]\n    tier: expected\n'))).toMatch(/not a valid regular expression/);
    expect(errorText(withRules(`  - name: a\n    when: {}\n    equal_after: [{ replace: { pattern: "${'a'.repeat(201)}", with: "" } }]\n    tier: expected\n`))).toMatch(/longer than 200/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [round]\n    tier: expected\n'))).toMatch(/"round" needs a value/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ round: 1.5 }]\n    tier: expected\n'))).toMatch(/whole number of decimal places/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ round: -1 }]\n    tier: expected\n'))).toMatch(/whole number of decimal places/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ strip_leading: "" }]\n    tier: expected\n'))).toMatch(/needs non-empty text/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [{ trim: true }]\n    tier: expected\n'))).toMatch(/takes no value/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: []\n    tier: expected\n'))).toMatch(/at least one transform/);
  });

  it('unknown transform inside a normalizer', () => {
    expect(errorText(`${head}normalizers:\n  n: [trim, nope]\nrules:\n  - name: a\n    when: {}\n    equal_after: n\n    tier: expected\n`)).toMatch(
      /Unknown transform "nope" \(normalizer "n"\)/,
    );
  });

  it('unknown normalizer reference', () => {
    const e = errors(`${head}normalizers:\n  code: [trim]\nrules:\n  - name: a\n    when: {}\n    equal_after: kode\n    tier: expected\n`);
    expect(e[0]!.message).toMatch(/unknown normalizer "kode"/);
    expect(e[0]!.line).toBe(8);
  });

  it('unknown defect type', () => {
    expect(errorText(withRules('  - name: a\n    when: { defect_types: [MISSING] }\n    tier: extreme\n'))).toMatch(/Unknown defect type "MISSING"/);
  });

  it('tiers: match is rejected, unknown tiers rejected, missing tier', () => {
    expect(errorText(withRules('  - name: a\n    when: {}\n    tier: match\n'))).toMatch(/cannot be "match"/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    tier: fine\n'))).toMatch(/must be one of expected, review, extreme/);
    expect(errorText(withRules('  - name: a\n    when: {}\n'))).toMatch(/has no tier/);
  });

  it('unmatched_tier must be review or extreme', () => {
    expect(errorText(`${head}unmatched_tier: expected\nrules: []\n`)).toMatch(/unmatched_tier must be one of review, extreme/);
    expect(errorText(`${head}unmatched_tier: match\nrules: []\n`)).toMatch(/unmatched_tier cannot be "match"/);
  });

  it('missing name or when', () => {
    expect(errorText(withRules('  - when: {}\n    tier: review\n'))).toMatch(/Rule 1 has no name/);
    expect(errorText(withRules('  - name: ""\n    when: {}\n    tier: review\n'))).toMatch(/name must be non-empty/);
    expect(errorText(withRules('  - name: a\n    tier: review\n'))).toMatch(/has no when/);
    expect(errorText(withRules('  - just a string\n'))).toMatch(/must be a mapping/);
  });

  it('duplicate rule names', () => {
    const e = errors(withRules('  - name: a\n    when: {}\n    tier: review\n  - name: a\n    when: {}\n    tier: extreme\n'));
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ message: 'Duplicate rule name "a" (first used at line 4).', line: 7, ruleName: 'a' });
  });

  it('invalid or too long regex', () => {
    expect(errorText(withRules('  - name: a\n    when: { source_matches: "([a-z" }\n    tier: review\n'))).toMatch(/not a valid regular expression/);
    expect(errorText(withRules(`  - name: a\n    when: { target_matches: "${'a'.repeat(201)}" }\n    tier: review\n`))).toMatch(/longer than 200/);
  });

  it('both equal_after and numeric', () => {
    expect(errorText(withRules('  - name: a\n    when: {}\n    equal_after: [trim]\n    numeric: { within_abs: 1 }\n    tier: expected\n'))).toMatch(
      /both equal_after and numeric/,
    );
  });

  it('bad numeric values', () => {
    expect(errorText(withRules('  - name: a\n    when: {}\n    numeric: { within_abs: -1 }\n    tier: expected\n'))).toMatch(/number ≥ 0/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    numeric: { within_abs: abc }\n    tier: expected\n'))).toMatch(/number ≥ 0/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    numeric: {}\n    tier: expected\n'))).toMatch(/at least one of/);
    expect(errorText(withRules('  - name: a\n    when: {}\n    numeric: { within_abs: 1, or_within_abs: 2 }\n    tier: expected\n'))).toMatch(/within_abs twice/);
  });

  it('bad value types', () => {
    expect(errorText(withRules('  - name: a\n    when: {}\n    tier: review\n    enabled: yes please\n'))).toMatch(/enabled must be true or false/);
    expect(errorText(withRules('  - name: a\n    when: []\n    tier: review\n'))).toMatch(/when must be a mapping/);
    expect(errorText(withRules('  - name: a\n    when: { columns: [] }\n    tier: review\n'))).toMatch(/non-empty list/);
  });

  it('reports several errors at once, in line order', () => {
    const e = errors(withRules('  - name: a\n    when: {}\n    tier: match\n  - name: b\n    when: { defect_types: [NOPE] }\n    tier: review\n'));
    expect(e).toHaveLength(2);
    expect(e[0]!.line! < e[1]!.line!).toBe(true);
  });
});

describe('parseRuleSet: warnings (§6.6)', () => {
  it('shadowed: an earlier condition-less rule with the same or wider scope', () => {
    const { warnings } = ok(
      withRules(
        '  - name: All phones\n    when: { columns: ["*phone"] }\n    tier: review\n  - name: Home phone\n    when: { columns: [home_phone] }\n    equal_after: [digits_only]\n    tier: expected\n',
      ),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ severity: 'warning', ruleName: 'Home phone', line: 7 });
    expect(warnings[0]!.message).toMatch(/can never apply.*"All phones"/);
  });

  it('catch-all rule shadows everything after it', () => {
    const { warnings } = ok(withRules('  - name: all\n    when: {}\n    tier: review\n  - name: x\n    when: { checks: [c] }\n    tier: extreme\n'));
    expect(warnings.map((w) => w.ruleName)).toEqual(['x']);
  });

  it('no shadow warning when the earlier rule has a condition, is disabled, or is narrower', () => {
    expect(
      ok(withRules('  - name: a\n    when: { columns: [x] }\n    equal_after: [trim]\n    tier: expected\n  - name: b\n    when: { columns: [x] }\n    tier: review\n')).warnings,
    ).toEqual([]);
    expect(ok(withRules('  - name: a\n    when: {}\n    tier: review\n    enabled: false\n  - name: b\n    when: { columns: [x] }\n    tier: review\n')).warnings).toEqual([]);
    expect(ok(withRules('  - name: a\n    when: { columns: [x] }\n    tier: review\n  - name: b\n    when: { columns: [x, y] }\n    tier: review\n')).warnings).toEqual([]);
  });

  it('Expected column rule after an Extreme rule on the same column', () => {
    const { warnings } = ok(
      withRules(
        '  - name: Key fields\n    when: { columns: [product_code, customer] }\n    tier: extreme\n  - name: Code case\n    when: { columns: [product_code, sku] }\n    equal_after: [upper]\n    tier: expected\n',
      ),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ ruleName: 'Code case', line: 7 });
    expect(warnings[0]!.message).toMatch(/after the Extreme rule "Key fields".*Move it above/);
  });

  it('no order warning when the Extreme rule has a condition (large-gap pattern) or columns differ', () => {
    expect(
      ok(
        withRules(
          '  - name: Gap\n    when: { columns: [cost] }\n    numeric: { abs_diff_gte: 100 }\n    tier: extreme\n  - name: Tol\n    when: { columns: [cost] }\n    numeric: { within_abs: 1 }\n    tier: expected\n',
        ),
      ).warnings,
    ).toEqual([]);
    expect(
      ok(withRules('  - name: X\n    when: { columns: [a] }\n    tier: extreme\n  - name: E\n    when: { columns: [b] }\n    equal_after: [trim]\n    tier: expected\n')).warnings,
    ).toEqual([]);
  });

  it('warnings never block: result is ok', () => {
    const r = parseRuleSet(withRules('  - name: all\n    when: {}\n    tier: review\n  - name: x\n    when: {}\n    tier: extreme\n'));
    expect(r.ok).toBe(true);
    expect(r.warnings).toHaveLength(1);
  });
});
