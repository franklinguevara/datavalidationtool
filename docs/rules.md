# Rule sets: YAML reference

For Project Maintainers. SPEC_MONITORS_AND_RULES §5–6, §8–9. A **rule set** gives every difference a **tier**:

| Tier | Meaning | Run status when it is the worst tier |
|------|---------|--------------------------------------|
| **Expected** | Explained: a known, agreed difference. | Passed with exceptions |
| **Review** | Not explained yet: somebody should look. The default (A2). | Needs review |
| **Extreme** | Blocks cutover. | Failed |

A run with no differences is **Passed**. Monitors pick a rule set (several can share one). Without one, every
difference is Review. Rule sets live in the **Rule sets** tab: edited with live validation, versioned on every save,
and tested against a past run before saving. Report Readers see tiers and rule names, never the YAML.

## 1. A complete example

```yaml
version: 1
name: transaction-rules
description: Ascend vs Vertrax transaction-level rules
unmatched_tier: review            # tier when no rule applies: review or extreme

normalizers:                      # reusable transform chains
  us_phone: [digits_only, { strip_leading: "1" }]
  code: [trim, upper]

rules:
  - name: Missing transaction
    when: { defect_types: [MISSING_IN_TARGET] }
    tier: extreme

  - name: Product code spacing and case     # before the Extreme rule below
    when: { columns: [product_code] }
    equal_after: code
    tier: expected

  - name: Key fields must match
    when: { columns: [customer_number, product_code, delivery_date] }
    tier: extreme

  - name: Phone number format
    when: { columns: [phone, "*_phone"] }
    equal_after: us_phone
    tier: expected

  - name: Fuel price to 4 decimals
    when: { columns: [unit_price] }
    equal_after: [{ round: 4 }]
    tier: expected

  - name: Fuel cost large gap                # before the tolerance rule
    when: { columns: [extended_cost] }
    numeric: { abs_diff_gte: 100 }
    tier: extreme

  - name: Fuel cost within tolerance
    when: { columns: [extended_cost] }
    numeric: { within_abs: 0.05, or_within_pct: 0.1 }
    tier: expected
    note: Agreed with Finance on 12 Dec

  - name: Posting time is Central, source is UTC
    when: { columns: [posted_at] }
    equal_after: [{ time_shift_hours: -6 }]
    tier: expected
```

`examples/transaction-rules.yaml` is the rule set the demo projects use (`npm run dvt:seed-demo`).

## 2. Top-level keys

| Key | Required | Meaning |
|-----|----------|---------|
| `version` | yes | Always `1`. |
| `name`, `description` | no | Shown in the editor. The rule set's name in DVT is set in the form. |
| `unmatched_tier` | no | `review` (default) or `extreme`. Never `expected`: an unexplained difference must not pass silently. |
| `normalizers` | no | Named transform chains, used as `equal_after: <name>`. |
| `rules` | yes | The list below, **in order**. |

## 3. A rule

| Key | Required | Meaning |
|-----|----------|---------|
| `name` | yes | Unique in the rule set. Shown on every difference it classifies. |
| `when` | yes | Scope: every key given must match. `when: {}` matches everything. |
| `equal_after` | no | A normalizer name or an inline transform list: holds when both values are equal after it. |
| `numeric` | no | A numeric test (§5). At most one of `equal_after` and `numeric`. |
| `tier` | yes | `expected`, `review` or `extreme`. |
| `enabled` | no | `false` keeps the rule but skips it. |
| `note` | no | Free text shown to analysts. |

A rule with neither `equal_after` nor `numeric` always applies within its scope.

### `when` keys

| Key | Matches |
|-----|---------|
| `checks` | Check names. `*` is a wildcard (`"*_row_count"`). |
| `columns` | Column names, case-insensitive, `*` wildcards (`"*_phone"`). |
| `defect_types` | `VALUE_MISMATCH`, `MISSING_IN_TARGET`, `MISSING_IN_SOURCE`, `DUPLICATE_KEY`, `SCHEMA_MISMATCH`, `ROW_COUNT_MISMATCH`. |
| `source_matches`, `target_matches` | A regular expression on the raw value. |
| `keys` | Exact row keys, e.g. `keys: [{ customer_id: "42" }]` (key order ignored, values compared as text). Differences without a key never match. |

Differences that are not value mismatches (`MISSING_IN_*`, `DUPLICATE_KEY`, `SCHEMA_MISMATCH`,
`ROW_COUNT_MISMATCH`) only match rules that name them in `defect_types` or have no `columns`. `equal_after` and
`numeric` never hold for them.

**Missing rows by their values.** A missing row has no pair of values, but it keeps the row from the side that has
it. With `columns`, `source_matches` tests a `MISSING_IN_TARGET` row's values in those columns (any may match), and
`target_matches` a `MISSING_IN_SOURCE` row's. The other side's regex never matches. Use it for timing windows the
query can compute:

```yaml
# The source query returns sync_age = 'within_60m' or 'overdue' (and the check has @ignore: sync_age).
- name: Still inside the sync window
  when: { defect_types: [MISSING_IN_TARGET], columns: [sync_age], source_matches: "^within_60m$" }
  tier: expected
- name: Not synced after 60 minutes
  when: { defect_types: [MISSING_IN_TARGET] }
  tier: extreme
```

`examples/reference-data-sync/` has a complete monitor built this way.

## 4. Evaluation: first match wins

For every difference DVT walks the rules **top to bottom**. The first rule whose scope matches **and** whose condition
holds sets the tier, and its name is recorded on the difference with the rule set version. If none applies, the
difference gets `unmatched_tier`. Rules are applied in the worker right after the comparison, before differences are
stored. Saving a rule set never changes past runs: each run keeps the version it used.

**Ordering tips**

- Put an **Expected rule before a broader Extreme rule** on the same column ("Product code spacing and case" before
  "Key fields must match"), or the Extreme rule catches everything first.
- Put a **large-gap Extreme rule before the tolerance rule** for the same column, so a big gap is never called
  Expected.
- Put narrow rules (one check, one column) before wide ones (`when: {}`).
- The editor warns about a rule that can never apply because an earlier rule with the same or wider scope and no
  condition comes first (*shadowed*). It also warns about an Expected rule placed after an Extreme rule on the same
  column, and about checks or columns that no query set used by this rule set's monitors has.

## 5. Numeric conditions

| Key | Holds when (s = source, t = target) |
|-----|-------------------------------------|
| `within_abs: x` | \|s − t\| ≤ x |
| `within_pct: p` | \|s − t\| ≤ p% × \|s\| (if s = 0, only when t = 0) |
| `abs_diff_gte: x` | \|s − t\| ≥ x |
| `pct_diff_gte: p` | \|s − t\| ≥ p% × \|s\| |
| `or_within_abs`, `or_within_pct` | Combined with the other `within_*` as OR. Both `within_*` without `or_` must both hold. |

Arithmetic is exact decimal (never floating point). A value that is not a number makes the condition false.

## 6. Transforms

Transforms work on text; NULL stays NULL. Write a transform without a value as a plain name (`trim`), and one with a
value as a one-key mapping (`{ round: 4 }`). In a chain, the steps run in order on **both** values.

| Transform | Effect | Example |
|-----------|--------|---------|
| `trim` | Remove leading and trailing whitespace | `" ab "` → `"ab"` |
| `collapse_spaces` | Runs of whitespace become one space | `"a   b"` → `"a b"` |
| `lower`, `upper` | Change case | `"AbC"` → `"abc"` |
| `digits_only` | Keep 0–9 | `"+1 (555) 010"` → `"1555010"` |
| `alnum_only` | Keep letters and digits | `"A-12 b"` → `"A12b"` |
| `strip_leading_zeros` | Drop leading zeros (keeps one digit) | `"000123"` → `"123"`, `"000"` → `"0"` |
| `{ strip_leading: "x" }` | Remove one leading occurrence | `{ strip_leading: "1" }`: `"15550"` → `"5550"` |
| `{ strip_trailing: "x" }` | Remove one trailing occurrence | `{ strip_trailing: ".0" }`: `"12.0"` → `"12"` |
| `{ remove_chars: "-() " }` | Remove each listed character | `"(555) 010-99"` → `"55501099"` |
| `{ round: n }` | Round half up to n decimals (numbers only) | `{ round: 2 }`: `"3.14159"` → `"3.14"` |
| `{ truncate: n }` | Cut to n decimals (numbers only) | `{ truncate: 1 }`: `"3.19"` → `"3.1"` |
| `date_only` | A timestamp becomes `YYYY-MM-DD` | `"2026-12-01 10:30:00"` → `"2026-12-01"` |
| `{ replace: { pattern: "regex", with: "text" } }` | Regex replace (no lookaround or backreferences, at most 200 characters; `with` is literal) | `{ replace: { pattern: "^INV-", with: "" } }` |
| `null_equals_empty` | NULL and `""` compare equal | NULL vs `""` → equal |
| `{ time_shift_hours: n }` | Equal when the target is exactly n hours after the source (−14…14, not 0). It compares the two values, so it must be the **last** step. | `{ time_shift_hours: 5 }`: `10:00` vs `15:00` → equal |
| `{ map: name }` | Flow monitors only: translates the **source** value through the translation table `name` (the `id_translation` check on the bridge connection returns `map`, `source_value`, `target_value`). Steps before it apply to both values; a value without a translation stays as it is. | `{ map: driver }`: `DRV-7` vs `D0007` → equal when the table maps one to the other |

An unknown transform, a bad value or a misplaced `time_shift_hours` is an error, and the rule set cannot be saved.
Timestamps with an offset (`Z`, `-05:00`) are compared as instants. Timestamps without an offset are compared as
written.

## 7. Testing and applying

- **Test against a run** (dry run): re-classifies a recent run's stored differences with the YAML in the editor,
  unsaved. It shows the tier counts before → after and up to 50 differences whose tier changes, with the rule that now
  applies.
- **Apply current rules** on a run report re-classifies that run with the current rule set version (audited; a new
  classification version on the run). Tiers set by analysts are kept.
- Each save is a new version with an optional change note. Versions can be compared in the editor.

## 8. Analyst decisions and suggested rules

On a run report, a Maintainer can **Set tier** on one difference, a selection, or every difference in the same check
and column with the same detected **pattern** (shown under each difference, e.g. "Equal after digits_only then
strip_leading "1""). A reason of at least 10 characters is required. **Accept** is the same as setting Expected.

When decisions agree, by default 5 decisions from at least 2 runs (`DVT_SUGGESTION_MIN_EVIDENCE`,
`DVT_SUGGESTION_MIN_RUNS`; a bulk action counts once per run), the **Rule suggestions** tab proposes a rule:

```yaml
- name: "transactions · phone: Equal after digits_only then strip_leading \"1\" → expected"
  when: { checks: ["transactions"], columns: ["phone"] }
  equal_after: [digits_only, { strip_leading: "1" }]
  tier: expected
  note: "Suggested from 5 decisions by Dana Ortiz"
```

A suggestion shows up to 10 example decisions, how many current Review differences it would change, and where it
would go in the rule set (before the first rule that would otherwise catch those differences). **Accept** lets you
edit the YAML and the position, validates the whole rule set and saves it as a new version. Nothing is ever added
without a person accepting it. **Dismiss** (with a reason) hides it until its evidence doubles; **Snooze** hides it
for 30 days. When analysts chose different tiers for the same pattern, the group is listed under *Decisions
disagree* instead.

Numeric suggestions propose a tolerance that covers every decision, rounded up to a clean step (0.01, 0.05, 0.1,
0.5, 1, 5…). Check it against the observed values the card lists before accepting.
