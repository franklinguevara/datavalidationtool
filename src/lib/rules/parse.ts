/**
 * Rule set YAML parsing and validation (SPEC_MONITORS_AND_RULES §6.1–6.2, §6.5–6.6). Pure: safe for client
 * components (the editor validates as you type).
 */
import { isMap, isScalar, isSeq, LineCounter, parseDocument, type Node, type Pair, type YAMLMap } from 'yaml';
import { DEFECT_TYPES } from '../compare/types';
import type { RuleTier } from './tiers';
import {
  BARE_TRANSFORMS,
  MAX_DECIMAL_PLACES,
  PLACES_TRANSFORMS,
  MAP_NAME,
  replacePatternProblem,
  STRING_ARG_TRANSFORMS,
  MAX_SHIFT_HOURS,
} from './transforms';
import { columnsOverlap, scopeCovers } from './scope';
import type { NumericCondition, ParseResult, Rule, RuleIssue, RuleScope, RuleSet, Transform } from './types';

export const MAX_REGEX_LENGTH = 200;

const TOP_KEYS = ['version', 'name', 'description', 'unmatched_tier', 'normalizers', 'rules'];
const RULE_KEYS = ['name', 'when', 'equal_after', 'numeric', 'tier', 'enabled', 'note'];
const WHEN_KEYS = ['checks', 'columns', 'defect_types', 'source_matches', 'target_matches', 'keys'];
const NUMERIC_KEYS = ['within_abs', 'within_pct', 'abs_diff_gte', 'pct_diff_gte', 'or_within_abs', 'or_within_pct'];
const RULE_TIERS: Record<string, RuleTier> = { expected: 'EXPECTED', review: 'REVIEW', extreme: 'EXTREME' };
const NUMBER_TEXT = /^\d+(\.\d+)?$/;

const has = (list: readonly string[], v: string) => (list as readonly string[]).includes(v);
const quote = (v: string) => JSON.stringify(v);

class Ctx {
  readonly errors: RuleIssue[] = [];
  readonly warnings: RuleIssue[] = [];
  constructor(
    private readonly src: string,
    private readonly lc: LineCounter,
  ) {}

  line(node: Node | Pair | null | undefined): number | undefined {
    const n = node && 'range' in node ? node : (node as Pair | null | undefined)?.key;
    const range = (n as Node | null | undefined)?.range;
    return range ? this.lc.linePos(range[0]).line : undefined;
  }

  error(message: string, node?: Node | Pair | null, ruleName?: string) {
    this.errors.push(issue('error', message, this.line(node), ruleName));
  }

  warn(message: string, line: number | undefined, ruleName?: string) {
    this.warnings.push(issue('warning', message, line, ruleName));
  }

  /** The scalar's source text (so `0.1` stays "0.1", not a float), or null when it isn't a plain number. */
  numberText(node: unknown): string | null {
    if (!isScalar(node)) return null;
    if (typeof node.value === 'number' && node.range) {
      const text = this.src.slice(node.range[0], node.range[1]).trim();
      return NUMBER_TEXT.test(text) ? text : null;
    }
    if (typeof node.value === 'string' && NUMBER_TEXT.test(node.value.trim())) return node.value.trim();
    return null;
  }

  /**
   * A key value as text, exactly as written (D-116): strings as they are, `null`/`~`/empty as null, and
   * any other plain scalar (007, 1.50, true) as its source text, since defect keys are strings.
   * Undefined when the node is not a scalar.
   */
  keyValueText(node: unknown): string | null | undefined {
    if (!isScalar(node)) return undefined;
    if (node.value === null) return null;
    if (typeof node.value === 'string') return node.value;
    return node.range ? this.src.slice(node.range[0], node.range[1]).trim() : String(node.value);
  }
}

function issue(severity: RuleIssue['severity'], message: string, line?: number, ruleName?: string): RuleIssue {
  const i: RuleIssue = { severity, message };
  if (line !== undefined) i.line = line;
  if (ruleName !== undefined) i.ruleName = ruleName;
  return i;
}

function keyName(p: Pair): string {
  return isScalar(p.key) ? String(p.key.value) : String(p.key);
}

function stringValue(node: unknown): string | null {
  return isScalar(node) && typeof node.value === 'string' ? node.value : null;
}

/** Pairs of a map, with unknown keys reported. */
function pairs(ctx: Ctx, map: YAMLMap, allowed: string[], where: string, ruleName?: string): Map<string, Pair> {
  const out = new Map<string, Pair>();
  for (const p of map.items) {
    const k = keyName(p);
    if (!has(allowed, k)) ctx.error(`Unknown key ${quote(k)} in ${where}. Allowed: ${allowed.join(', ')}.`, p, ruleName);
    else out.set(k, p);
  }
  return out;
}

/** A string or a list of strings. */
function stringList(ctx: Ctx, p: Pair, what: string, ruleName?: string): string[] | null {
  const v = p.value;
  const one = stringValue(v);
  if (one !== null) return one.trim() ? [one.trim()] : (ctx.error(`${what} must not be empty.`, p, ruleName), null);
  if (!isSeq(v) || v.items.length === 0) {
    ctx.error(`${what} must be a name or a non-empty list of names.`, p, ruleName);
    return null;
  }
  const out: string[] = [];
  for (const item of v.items) {
    const s = isScalar(item) && (typeof item.value === 'string' || typeof item.value === 'number') ? String(item.value).trim() : null;
    if (!s) {
      ctx.error(`${what} must contain only non-empty names.`, (item as Node) ?? p, ruleName);
      return null;
    }
    out.push(s);
  }
  return out;
}

function parseTier(ctx: Ctx, p: Pair, what: string, allowed: Record<string, RuleTier>, ruleName?: string): RuleTier | null {
  const s = stringValue(p.value)?.trim().toLowerCase();
  if (s === 'match') {
    ctx.error(`${what} cannot be "match": a rule never assigns Match (A2).`, p, ruleName);
    return null;
  }
  if (!s || !(s in allowed)) {
    ctx.error(`${what} must be one of ${Object.keys(allowed).join(', ')}.`, p, ruleName);
    return null;
  }
  return allowed[s]!;
}

function checkRegex(ctx: Ctx, p: Pair, what: string, ruleName?: string): string | null {
  const s = stringValue(p.value);
  if (s === null || s === '') {
    ctx.error(`${what} must be a non-empty regular expression.`, p, ruleName);
    return null;
  }
  if (s.length > MAX_REGEX_LENGTH) {
    ctx.error(`${what} is longer than ${MAX_REGEX_LENGTH} characters.`, p, ruleName);
    return null;
  }
  try {
    new RegExp(s);
  } catch (e) {
    ctx.error(`${what} is not a valid regular expression: ${(e as Error).message}`, p, ruleName);
    return null;
  }
  return s;
}

function parseReplace(ctx: Ctx, p: Pair, where: string, ruleName?: string): Transform | null {
  const usage = `Transform "replace" needs { replace: { pattern: "regex", with: "text" } } (${where}).`;
  if (!isMap(p.value)) {
    ctx.error(usage, p, ruleName);
    return null;
  }
  let pattern: string | null = null;
  let withText: string | null = null;
  for (const kp of p.value.items) {
    const k = keyName(kp);
    const v = isScalar(kp.value) && kp.value.value !== null && typeof kp.value.value !== 'object' ? String(kp.value.value) : null;
    if (k === 'pattern') pattern = v;
    else if (k === 'with') withText = v ?? (isScalar(kp.value) && kp.value.value === null ? '' : null);
    else {
      ctx.error(`Unknown key ${quote(k)} in replace. Allowed: pattern, with (${where}).`, kp, ruleName);
      return null;
    }
  }
  if (pattern === null || withText === null) {
    ctx.error(usage, p, ruleName);
    return null;
  }
  const problem = replacePatternProblem(pattern);
  if (problem) {
    ctx.error(`replace pattern ${problem} (${where}).`, p, ruleName);
    return null;
  }
  return { op: 'replace', pattern, with: withText };
}

function parseTransform(ctx: Ctx, node: unknown, where: string, ruleName?: string): Transform | null {
  const bare = stringValue(node);
  if (bare !== null) {
    const name = bare.trim();
    if (has(BARE_TRANSFORMS, name)) return { op: name as (typeof BARE_TRANSFORMS)[number] };
    if (name === 'replace') {
      ctx.error(`Transform "replace" needs { replace: { pattern: "regex", with: "text" } } (${where}).`, node as Node, ruleName);
      return null;
    }
    if (has(STRING_ARG_TRANSFORMS, name) || has(PLACES_TRANSFORMS, name) || name === 'time_shift_hours' || name === 'map') {
      ctx.error(`Transform ${quote(name)} needs a value, e.g. { ${name}: ${has(STRING_ARG_TRANSFORMS, name) ? '"x"' : '2'} } (${where}).`, node as Node, ruleName);
      return null;
    }
    ctx.error(`Unknown transform ${quote(name)} (${where}).`, node as Node, ruleName);
    return null;
  }
  if (isMap(node) && node.items.length === 1) {
    const p = node.items[0]!;
    const name = keyName(p);
    if (has(STRING_ARG_TRANSFORMS, name)) {
      const arg = isScalar(p.value) && p.value.value !== null && typeof p.value.value !== 'object' ? String(p.value.value) : null;
      if (!arg) {
        ctx.error(`Transform ${quote(name)} needs non-empty text (${where}).`, p, ruleName);
        return null;
      }
      return { op: name as (typeof STRING_ARG_TRANSFORMS)[number], arg };
    }
    if (has(PLACES_TRANSFORMS, name)) {
      const n = isScalar(p.value) ? p.value.value : null;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_DECIMAL_PLACES) {
        ctx.error(`Transform ${quote(name)} needs a whole number of decimal places from 0 to ${MAX_DECIMAL_PLACES} (${where}).`, p, ruleName);
        return null;
      }
      return { op: name as (typeof PLACES_TRANSFORMS)[number], arg: n };
    }
    if (name === 'replace') return parseReplace(ctx, p, where, ruleName);
    if (name === 'map') {
      const arg = isScalar(p.value) && typeof p.value.value === 'string' ? p.value.value.trim() : '';
      if (!MAP_NAME.test(arg)) {
        ctx.error(`Transform "map" needs a table name in lowercase letters, digits and _, e.g. { map: ascend_to_ve } (${where}).`, p, ruleName);
        return null;
      }
      return { op: 'map', arg };
    }
    if (name === 'time_shift_hours') {
      const n = isScalar(p.value) ? p.value.value : null;
      if (typeof n !== 'number' || !Number.isInteger(n) || n === 0 || Math.abs(n) > MAX_SHIFT_HOURS) {
        ctx.error(`Transform "time_shift_hours" needs a whole number of hours from -${MAX_SHIFT_HOURS} to ${MAX_SHIFT_HOURS}, not 0 (${where}).`, p, ruleName);
        return null;
      }
      return { op: 'time_shift_hours', arg: n };
    }
    if (has(BARE_TRANSFORMS, name)) {
      ctx.error(`Transform ${quote(name)} takes no value: write it as a plain name (${where}).`, p, ruleName);
      return null;
    }
    ctx.error(`Unknown transform ${quote(name)} (${where}).`, p, ruleName);
    return null;
  }
  ctx.error(`A transform is a name (trim) or a one-key mapping ({ round: 2 }) (${where}).`, (node as Node) ?? null, ruleName);
  return null;
}

/** A transform list (a single transform is accepted as a one-item list). Null after reporting errors. */
function parseChain(ctx: Ctx, node: unknown, where: string, ruleName?: string): Transform[] | null {
  const items = isSeq(node) ? node.items : [node];
  if (items.length === 0) {
    ctx.error(`${where} must list at least one transform.`, (node as Node) ?? null, ruleName);
    return null;
  }
  const out: Transform[] = [];
  let ok = true;
  for (const [i, item] of items.entries()) {
    const t = parseTransform(ctx, item, where, ruleName);
    if (t?.op === 'time_shift_hours' && i !== items.length - 1) {
      ctx.error(`Transform "time_shift_hours" must be the last step: it compares the two values (${where}).`, item as Node, ruleName);
      ok = false;
    } else if (t) out.push(t);
    else ok = false;
  }
  return ok ? out : null;
}

function parseNormalizers(ctx: Ctx, p: Pair): Map<string, Transform[]> | null {
  const out = new Map<string, Transform[]>();
  if (!isMap(p.value)) {
    ctx.error('normalizers must be a mapping of name → transform list.', p);
    return null;
  }
  let ok = true;
  for (const np of p.value.items) {
    const name = keyName(np).trim();
    const chain = parseChain(ctx, np.value, `normalizer ${quote(name)}`);
    if (chain) out.set(name, chain);
    else ok = false;
  }
  return ok ? out : null;
}

function parseNumeric(ctx: Ctx, p: Pair, ruleName: string): NumericCondition | null {
  if (!isMap(p.value) || p.value.items.length === 0) {
    ctx.error(`numeric must be a mapping with at least one of: ${NUMERIC_KEYS.join(', ')}.`, p, ruleName);
    return null;
  }
  const keys = pairs(ctx, p.value, NUMERIC_KEYS, `numeric of rule ${quote(ruleName)}`, ruleName);
  const cond: NumericCondition = { combine: 'and' };
  let ok = keys.size === p.value.items.length;
  for (const [k, kp] of keys) {
    const text = ctx.numberText(kp.value);
    if (text === null) {
      ctx.error(`numeric ${k} must be a number ≥ 0.`, kp, ruleName);
      ok = false;
      continue;
    }
    const base = k.replace(/^or_/, '') as 'within_abs' | 'within_pct' | 'abs_diff_gte' | 'pct_diff_gte';
    if (cond[base] !== undefined) {
      ctx.error(`numeric gives ${base} twice (as ${base} and or_${base}).`, kp, ruleName);
      ok = false;
      continue;
    }
    cond[base] = text;
    if (k.startsWith('or_')) cond.combine = 'or';
  }
  return ok ? cond : null;
}

/** `when.keys` (D-116): a list of mappings column → value, matched exactly against a difference's key. */
function keyList(ctx: Ctx, p: Pair, ruleName: string): Record<string, string | null>[] | null {
  const bad = () => (ctx.error('when.keys must be a list of key mappings, e.g. keys: [{ customer_id: "42" }], with plain values.', p, ruleName), null);
  if (!isSeq(p.value) || p.value.items.length === 0) return bad();
  const out: Record<string, string | null>[] = [];
  for (const item of p.value.items) {
    if (!isMap(item) || item.items.length === 0) return bad();
    const key: Record<string, string | null> = {};
    for (const kv of item.items) {
      const v = ctx.keyValueText(kv.value);
      if (v === undefined) return bad();
      key[keyName(kv)] = v;
    }
    out.push(key);
  }
  return out;
}

function parseWhen(ctx: Ctx, p: Pair, ruleName: string): RuleScope | null {
  if (!isMap(p.value)) {
    if (isScalar(p.value) && p.value.value === null) return {}; // `when:` with nothing = everything
    ctx.error('when must be a mapping (use when: {} to match every difference).', p, ruleName);
    return null;
  }
  const keys = pairs(ctx, p.value, WHEN_KEYS, `when of rule ${quote(ruleName)}`, ruleName);
  let ok = keys.size === p.value.items.length;
  const when: RuleScope = {};
  for (const [k, kp] of keys) {
    if (k === 'checks' || k === 'columns') {
      const list = stringList(ctx, kp, `when.${k}`, ruleName);
      if (list) when[k] = list;
      else ok = false;
    } else if (k === 'defect_types') {
      const list = stringList(ctx, kp, 'when.defect_types', ruleName);
      if (!list) {
        ok = false;
        continue;
      }
      const upper = list.map((t) => t.toUpperCase());
      const bad = upper.filter((t) => !has(DEFECT_TYPES, t));
      if (bad.length) {
        ctx.error(`Unknown defect type ${bad.map(quote).join(', ')}. Allowed: ${DEFECT_TYPES.join(', ')}.`, kp, ruleName);
        ok = false;
      } else when.defect_types = upper;
    } else if (k === 'keys') {
      const list = keyList(ctx, kp, ruleName);
      if (list) when.keys = list;
      else ok = false;
    } else {
      const re = checkRegex(ctx, kp, `when.${k}`, ruleName);
      if (re !== null) when[k as 'source_matches' | 'target_matches'] = re;
      else ok = false;
    }
  }
  return ok ? when : null;
}

function parseRule(ctx: Ctx, node: unknown, index: number, normalizers: Map<string, Transform[]> | null): Rule | null {
  if (!isMap(node)) {
    ctx.error(`Rule ${index + 1} must be a mapping with name, when and tier.`, (node as Node) ?? null);
    return null;
  }
  const nameNode = node.items.find((p) => keyName(p) === 'name');
  const rawName = nameNode ? stringValue(nameNode.value)?.trim() : undefined;
  const label = rawName || `#${index + 1}`;
  const keys = pairs(ctx, node, RULE_KEYS, `rule ${quote(label)}`, rawName);
  let ok = keys.size === node.items.length;

  if (!rawName) {
    ctx.error(nameNode ? `Rule ${index + 1}: name must be non-empty text.` : `Rule ${index + 1} has no name.`, nameNode ?? node, undefined);
    ok = false;
  }
  const name = rawName ?? '';

  let when: RuleScope | null = null;
  const whenPair = keys.get('when');
  if (!whenPair) {
    ctx.error(`Rule ${quote(label)} has no when (use when: {} to match every difference).`, node, rawName);
    ok = false;
  } else {
    when = parseWhen(ctx, whenPair, label);
    if (!when) ok = false;
  }

  let tier: RuleTier | null = null;
  const tierPair = keys.get('tier');
  if (!tierPair) {
    ctx.error(`Rule ${quote(label)} has no tier (expected, review or extreme).`, node, rawName);
    ok = false;
  } else {
    tier = parseTier(ctx, tierPair, `Rule ${quote(label)}: tier`, RULE_TIERS, rawName);
    if (!tier) ok = false;
  }

  const eqPair = keys.get('equal_after');
  const numPair = keys.get('numeric');
  let equalAfter: Transform[] | undefined;
  let numeric: NumericCondition | undefined;
  if (eqPair && numPair) {
    ctx.error(`Rule ${quote(label)} has both equal_after and numeric; use at most one condition.`, numPair, rawName);
    ok = false;
  } else if (eqPair) {
    const ref = stringValue(eqPair.value)?.trim();
    if (ref !== undefined && normalizers?.has(ref)) {
      equalAfter = normalizers.get(ref);
    } else if (ref !== undefined && !has(BARE_TRANSFORMS, ref)) {
      if (normalizers) ctx.error(`Rule ${quote(label)}: equal_after refers to unknown normalizer ${quote(ref)}.`, eqPair, rawName);
      ok = false; // (with broken normalizers the error was already reported there)
    } else {
      const chain = parseChain(ctx, eqPair.value, `equal_after of rule ${quote(label)}`, rawName);
      if (chain) equalAfter = chain;
      else ok = false;
    }
  } else if (numPair) {
    const n = parseNumeric(ctx, numPair, label);
    if (n) numeric = n;
    else ok = false;
  }

  let enabled = true;
  const enPair = keys.get('enabled');
  if (enPair) {
    if (isScalar(enPair.value) && typeof enPair.value.value === 'boolean') enabled = enPair.value.value;
    else {
      ctx.error(`Rule ${quote(label)}: enabled must be true or false.`, enPair, rawName);
      ok = false;
    }
  }

  let note: string | undefined;
  const notePair = keys.get('note');
  if (notePair) {
    const v = isScalar(notePair.value) ? notePair.value.value : undefined;
    if (v === null || v === undefined || typeof v === 'object') {
      ctx.error(`Rule ${quote(label)}: note must be text.`, notePair, rawName);
      ok = false;
    } else note = String(v);
  }

  if (!ok || !when || !tier) return null;
  const rule: Rule = { name, when, tier, enabled };
  if (equalAfter) rule.equalAfter = equalAfter;
  if (numeric) rule.numeric = numeric;
  if (note !== undefined) rule.note = note;
  const line = ctx.line(node);
  if (line !== undefined) rule.line = line;
  return rule;
}

/** §6.6 warnings on a structurally valid rule list. */
function orderWarnings(ctx: Ctx, rules: Rule[]) {
  for (let j = 0; j < rules.length; j++) {
    const r = rules[j]!;
    if (!r.enabled) continue;
    let shadowedBy: Rule | undefined;
    for (let i = 0; i < j; i++) {
      const e = rules[i]!;
      if (!e.enabled || e.equalAfter || e.numeric) continue;
      if (scopeCovers(e.when, r.when)) {
        shadowedBy = e;
        break;
      }
    }
    if (shadowedBy) {
      ctx.warn(
        `Rule ${quote(r.name)} can never apply: the earlier rule ${quote(shadowedBy.name)} (line ${shadowedBy.line ?? '?'}) has the same or a wider scope and no condition.`,
        r.line,
        r.name,
      );
      continue;
    }
    if (r.tier !== 'EXPECTED' || !r.when.columns) continue;
    const extreme = rules
      .slice(0, j)
      .find((e) => e.enabled && e.tier === 'EXTREME' && !e.equalAfter && !e.numeric && columnsOverlap(e.when.columns, r.when.columns));
    if (extreme) {
      ctx.warn(
        `Expected rule ${quote(r.name)} comes after the Extreme rule ${quote(extreme.name)} (line ${extreme.line ?? '?'}) on the same column, so those differences are classified Extreme first. Move it above.`,
        r.line,
        r.name,
      );
    }
  }
}

export function parseRuleSet(yaml: string): ParseResult {
  const lc = new LineCounter();
  const doc = parseDocument(yaml, { lineCounter: lc, prettyErrors: false, uniqueKeys: true });
  const ctx = new Ctx(yaml, lc);

  if (doc.errors.length) {
    for (const e of doc.errors) {
      const line = e.linePos?.[0]?.line ?? (e.pos ? lc.linePos(e.pos[0]).line : undefined);
      const msg = e.message.split('\n')[0]!;
      ctx.errors.push(issue('error', `Invalid YAML${line !== undefined ? ` at line ${line}` : ''}: ${msg}`, line));
    }
    return { ok: false, errors: ctx.errors, warnings: [] };
  }

  const root = doc.contents;
  if (!isMap(root)) {
    ctx.error('A rule set must be a YAML mapping with version, name and rules.', root ?? null);
    return { ok: false, errors: ctx.errors, warnings: [] };
  }

  const top = pairs(ctx, root, TOP_KEYS, 'the rule set');

  const versionPair = top.get('version');
  if (!versionPair) ctx.error('version is required (version: 1).', root);
  else if (!(isScalar(versionPair.value) && versionPair.value.value === 1)) ctx.error('version must be 1.', versionPair);

  let name = '';
  const namePair = top.get('name');
  if (namePair) {
    const v = stringValue(namePair.value);
    if (v === null) ctx.error('name must be text.', namePair);
    else name = v.trim();
  }

  let description: string | undefined;
  const descPair = top.get('description');
  if (descPair) {
    const v = isScalar(descPair.value) ? descPair.value.value : undefined;
    if (v === null || v === undefined) description = undefined;
    else if (typeof v === 'object') ctx.error('description must be text.', descPair);
    else description = String(v);
  }

  let unmatchedTier: RuleSet['unmatchedTier'] = 'REVIEW';
  const utPair = top.get('unmatched_tier');
  if (utPair) {
    const t = parseTier(ctx, utPair, 'unmatched_tier', { review: 'REVIEW', extreme: 'EXTREME' });
    if (t) unmatchedTier = t as RuleSet['unmatchedTier'];
  }

  let normalizers: Map<string, Transform[]> | null = new Map();
  const normPair = top.get('normalizers');
  if (normPair && !(isScalar(normPair.value) && normPair.value.value === null)) normalizers = parseNormalizers(ctx, normPair);

  const rules: Rule[] = [];
  const rulesPair = top.get('rules');
  if (!rulesPair) ctx.error('rules is required (a list of rules).', root);
  else if (isScalar(rulesPair.value) && rulesPair.value.value === null) {
    /* `rules:` with nothing: an empty rule set (every difference gets unmatched_tier) */
  } else if (!isSeq(rulesPair.value)) ctx.error('rules must be a list.', rulesPair);
  else {
    const seen = new Map<string, number | undefined>();
    rulesPair.value.items.forEach((item, idx) => {
      const r = parseRule(ctx, item, idx, normalizers);
      // Duplicate names are checked even for rules with other errors.
      const nm = isMap(item) ? stringValue(item.items.find((p) => keyName(p) === 'name')?.value)?.trim() : undefined;
      if (nm) {
        if (seen.has(nm)) {
          const first = seen.get(nm);
          ctx.error(`Duplicate rule name ${quote(nm)}${first !== undefined ? ` (first used at line ${first})` : ''}.`, item as Node, nm);
        } else seen.set(nm, ctx.line(item as Node));
      }
      if (r) rules.push(r);
    });
  }

  if (ctx.errors.length) {
    ctx.errors.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    return { ok: false, errors: ctx.errors, warnings: [] };
  }

  orderWarnings(ctx, rules);
  const ruleSet: RuleSet = { version: 1, name, unmatchedTier, rules };
  if (description !== undefined) ruleSet.description = description;
  if (normalizers && normalizers.size) ruleSet.normalizers = Object.fromEntries(normalizers);
  return { ok: true, ruleSet, warnings: ctx.warnings };
}
