# DVT — Monitors & Deviation Rules Specification

**Version:** 1.1 · **Date:** 14 Dec 2026 · **Builds on:** `SPEC.md`, `SPEC_PHASE2.md` and `DESIGN_SPEC.md` (all three built; see §0.3)
**Audience:** Claude Code (implementer) and the DVT team (reviewers)
**Driver:** the Ascend vs Vertrax parallel run (Confluence: "Ascend vs Vertrax Parallel Run: Comparison Fields").

This spec changes how DVT is organized and how it classifies differences:

1. **Monitors.** A project becomes a workspace. Connections, query sets and rule sets belong to the project; a **monitor** picks a source connection, a target connection, a query set, a rule set and a schedule. Many monitors can share the same connections and run on different schedules.
2. **Deviation rules.** Every difference gets a tier — **Match, Expected, Review, Extreme** — from rules written in YAML (layer 1). Analysts' classifications feed a pattern detector that **proposes new rules** for approval (layer 2). No AI model is used.

Everything in `SPEC.md`, `SPEC_PHASE2.md` and `DESIGN_SPEC.md` still applies unless this document changes it. "SPEC §x" = Phase 1 spec; "P2 §x" = Phase 2 spec; "§x" = this spec.

---

## 0. Decisions

### 0.1 Confirmed with the DVT team (14 Dec 2026)

| # | Decision |
|---|----------|
| C1 | Keep the name **Project**. A project is a workspace containing connections, query sets, rule sets and monitors. |
| C2 | **Connections are project-level** and have no fixed source/target role. A connection can be the source in one monitor and the target in another. |
| C3 | A **monitor** = source connection + target connection + query set (all or some of its checks) + optional rule set + trigger (schedule and/or chain) + optional time window + optional freshness check. Each monitor has its own runs, reports and overlap protection. |
| C4 | **Query sets and rule sets are project assets**, selected by monitors (not uploaded per monitor). Editing one affects every monitor using it, with a warning. |
| C5 | **At most 3 queries run at the same time on any one connection.** Because a monitor runs one query per connection at a time, up to 3 monitors can be running against the same connection at once; further runs wait in a queue. (See A1.) |
| C6 | **Chaining** ("run after monitor X") and **freshness checks** ("is the data loaded yet?") are in scope. |
| C7 | Monitors compare **two** connections. Comparing one source with several targets = several monitors sharing the source. No three-way comparisons. |
| C8 | Deviation tiers come from **deterministic rules (layer 1)** and **rule suggestions learned from analyst decisions (layer 2)**. No AI model in this spec. Suggestions always need human approval. |
| C9 | **Oracle** is already supported (added after Phase 1). This spec only verifies it against §10 and adds window bind parameters. |

### 0.2 Decisions made in this spec — please review

| # | Decision | Why |
|---|----------|-----|
| A1 | The limit of 3 is on **simultaneous queries per connection**, not on how many monitors may be created. A project may have more monitors using a connection; the extra ones queue. The limit is configurable per connection from 1 to 3 (`DVT_MAX_CONNECTION_CONCURRENCY`, default 3). | Protects production systems without blocking monitor design. If you want a hard cap of 3 monitors per connection instead, it is a one-line validation. |
| A2 | A difference that no rule covers is **Review**. Rules can never assign Match. | Unknown differences must never pass silently. Match means "identical". |
| A3 | Run status from tiers: any Extreme → **Failed**; else any Review → **Needs review**; else any Expected → **Passed with exceptions**; else **Passed**. | One status that reflects the worst open tier. |
| A4 | A rule suggestion needs **5 consistent analyst decisions across at least 2 runs** and no conflicting decision (`DVT_SUGGESTION_MIN_EVIDENCE`, `DVT_SUGGESTION_MIN_RUNS`). | Avoids rules learned from a single odd batch. |
| A5 | Matches are stored as **counts per check and column**; matched row keys are stored only when a monitor turns on "Keep matched keys" (max 100,000 per check). | Storing every identical row would dominate storage. |
| A6 | Time windows are passed to SQL as **bind parameters** written `{{window_start}}` / `{{window_end}}` in the query text, never by string substitution. | Prevents SQL injection and type problems across engines. |
| A7 | Existing projects migrate to: the same two connections, one query set "Default", one monitor "Default" with the old schedule; Phase 2 acceptances and acceptance rules carry over (§11.1). | No data loss; nothing changes for existing users until they add monitors. |

### 0.3 Adjustments because Phase 2 and the Crowley design are already built

Phase 2 (Entra ID sign-in, business units, roles, audit log, report review, saved views) and the Crowley design are complete on the `design-crowley` branch, which contains everything. This spec is built **on top of them**:

| Area | Adjustment |
|------|-----------|
| Starting point | Push the last unpushed commit on `design-crowley`, run the full test suite, merge `design-crowley` into `main` by pull request, then branch from `main`. Projects already belong to business units. |
| Permissions | Extend the Phase 2 permission matrix (P2 §1.2–1.3); code checks permissions, never role names. New permissions: `monitor:read` (same holders as `project:read`; Report Readers for assigned projects), `monitor:create`/`update`/`delete` and `connection:create`/`update`/`delete` and `querySet:*` and `ruleSet:*` (same holders as `project:update`), `monitor:run` (same as `report:run`), `ruleSet:read` (Maintainer and above; Report Readers see rule names on differences, not the YAML), `defect:setTier` and `suggestion:review` (same holders as `defect:accept`). The automated route test must cover every new route. |
| Audit log | Record, in the same transaction as the change (P2 §6): `connection.created/updated/deleted`, `querySet.created/updated/deleted` (with version), `ruleSet.created/updated/deleted` (with version and change note), `ruleSet.dryRun`, `monitor.created/updated/deleted/enabled/disabled`, `monitor.runStarted` (manual or chained; scheduled runs as actor `system`), `run.notReady`, `run.reclassified`, `defect.tierSet` (single and bulk), `suggestion.accepted/dismissed/snoozed`. |
| Identity | Every author field in §11 is a Phase 2 user reference (`authorUserId`); decisions, rule set versions and suggestion reviews record the signed-in user. |
| Phase 2 acceptance | "Accept a defect" (P2 §5.2) becomes "set tier to Expected"; the existing Accept action stays in the UI and calls the tier API. Phase 2 acceptance rules are migrated into rule sets (§11.1) and their screens redirect to the rule set editor. Check status `ACCEPTED` maps to `EXPECTED`; run status `PASSED_WITH_EXCEPTIONS` keeps its meaning. Comments and sign-off are unchanged. |
| Saved views | View definitions gain an optional monitor filter and a tier filter, which replaces "include accepted defects". |
| Report Readers | See monitors of their assigned projects (read-only), tiers, rule names, patterns and the match report; can comment; cannot set tiers, see SQL or rule YAML, or run monitors. |
| Design | Use the existing design tokens and status components; add the tier tokens in §12.1. |
| Business access | The Report Reader role replaces the Phase 1b viewer-login idea. |

---

## 1. Concepts

```
Project: Ascend vs Vertrax                        ← workspace (Phase 2: belongs to a business unit)
├─ Connections:  Ascend · Vertrax pre-prod · Oracle DW          (max 3 concurrent queries each)
├─ Query sets:   transactions · inventory · oracle_load          (source file + target file each)
├─ Rule sets:    transaction-rules · inventory-rules             (YAML, versioned)
├─ Suggestions:  rules proposed from analyst decisions
└─ Monitors
   ├─ Transactions (hourly)   Ascend → Vertrax   transactions   transaction-rules   every hour, window = last hour
   ├─ Inventory (end of day)  Ascend → Vertrax   inventory      inventory-rules     23:30 site time, window = today
   └─ Oracle load check       Ascend → Oracle    oracle_load    transaction-rules   06:00, after freshness check passes
```

| Term | Meaning |
|------|---------|
| **Project** | Workspace for one migration or validation effort. Holds connections, query sets, rule sets, suggestions and monitors. |
| **Connection** | Credentials and settings for one database (SPEC §6), now with a name and a concurrency limit, without a role. |
| **Query set** | A pair of `.sql` files (source file, target file) in the SPEC §5 format. Checks are paired by `@check` name. |
| **Rule set** | A YAML file that assigns tiers to differences (§6). |
| **Monitor** | One scheduled comparison: source connection → target connection, a query set (all or selected checks), a rule set, triggers, window, freshness check. |
| **Run** | One execution of a monitor. |
| **Tier** | Match, Expected, Review or Extreme. |
| **Analyst decision** | A person setting the tier of a difference, with a reason. Feeds layer 2. |
| **Rule suggestion** | A rule DVT proposes from repeated, consistent analyst decisions. |

---

## 2. Monitors

### 2.1 Monitor fields

| Field | Notes |
|-------|-------|
| `name`, `description` | Name unique within the project. |
| `sourceConnectionId`, `targetConnectionId` | Both from the project's connections; must differ. Source is the baseline ("source of truth"). |
| `querySetId` | Required. |
| `checkSelection` | `ALL` (default) or a list of check names from the query set. New checks added to the query set later are included only when `ALL`. |
| `ruleSetId` | Optional. Without a rule set every difference is Review (A2). |
| `enabled` | Disabled monitors keep history but never run on schedule. |
| `trigger` | Schedule (SPEC §7 options: manual, daily, twice daily, every N hours, custom cron) **and/or** run-after (§2.3). |
| `timezone` | IANA zone for schedules, windows and the day boundary. Default `DVT_DEFAULT_TIMEZONE`. |
| `window` | Optional time window (§2.4). |
| `freshness` | Optional freshness check (§2.5). |
| `keepMatchedKeys` | Default off (A5). |

### 2.2 Execution

- Each monitor has its own pg-boss schedules: `monitor:{monitorId}:{n}`.
- **Overlap protection is per monitor** (SPEC §7.2 rules, moved from project to monitor): a run that starts while the same monitor is running is recorded as `SKIPPED`.
- A run executes the selected checks sequentially; each check runs its source and target queries in parallel (SPEC §8.1), **subject to connection slots** (§3).
- "Run now" on a monitor runs all selected checks; on a check row it runs that check only. "Run now" accepts an optional custom window (§2.4).
- The run stores a snapshot: monitor settings, connection names/engines/hosts (no secrets), query set version, rule set version, window, SQL as executed.

### 2.3 Chaining ("run after")

- A monitor can list one or more **upstream monitors**. When an upstream run finishes, the downstream monitor starts with `trigger = CHAINED`.
- Condition per link: `ON_SUCCESS` (upstream status Passed or Passed with exceptions — default) or `ON_COMPLETION` (any final status except Error/Not ready/Skipped).
- A chained run **inherits the upstream run's window** unless the downstream monitor defines its own.
- Cycles are rejected on save (graph check). Maximum chain depth 5.
- A monitor can have both a schedule and upstream links; each start is independent and overlap protection still applies.

### 2.4 Time windows

Monitors that read only new data per run use a window.

| Window mode | Meaning |
|-------------|---------|
| `NONE` | Queries run as written (Phase 1 behavior). |
| `PREVIOUS_INTERVAL` | The interval that just ended according to the schedule: an hourly monitor firing at 10:00 gets 09:00–10:00; a daily monitor gets the previous day (00:00–24:00 in the monitor's time zone). |
| `ROLLING` | Last N minutes/hours/days ending at run time. |

- `lagMinutes` (default 0) shifts the window back to allow for late postings, e.g., hourly with lag 30 at 10:00 → 08:30–09:30.
- In SQL, write `{{window_start}}` and `{{window_end}}`; DVT replaces each with the engine's bind-parameter syntax (`$1` Postgres, `?` MySQL and Snowflake, `@p1` SQL Server, `:p1` Oracle) and binds timestamp values. The parser (SPEC §5.3) recognizes these two placeholders only; any other `{{…}}` is a parse error.
- Values are bound as timestamps with time zone where the engine supports it; for engines/columns without time zone, the bound value is the wall-clock time in the monitor's time zone. A check can override with `-- @window_tz: UTC`.
- **Rerun a range:** "Run now" → "Custom window" (start/end) reruns any period, e.g., after Vertrax is fixed. Results are stored as a new run, linked to the range.
- Runs store `windowStart`, `windowEnd`; reports and history show them.

### 2.5 Freshness check ("is the data ready?")

Optional per monitor, run **before** the checks:

```sql
-- freshness on TARGET
SELECT MAX(loaded_at) AS last_loaded_at FROM etl.load_log WHERE pipeline = 'ascend_to_oracle';
```

- One query per side (source, target, or both), returning one row with either `ready` (boolean) or `last_loaded_at` (timestamp). With `last_loaded_at`, the data is ready when `last_loaded_at >= windowEnd` (or `>=` run start time when there is no window).
- Not ready → the run is recorded as `NOT_READY` and retried every `retryEveryMinutes` (default 15) up to `maxWaitMinutes` (default 120). After the last attempt the run ends as `NOT_READY` and shows on the project board as an alert.
- Freshness queries follow all SPEC §5.3 read-only rules and use connection slots.

### 2.6 Validation on save

- Source ≠ target connection.
- Query set has at least one selected check; selected checks exist.
- Rule set parses (§6.6).
- Chain graph has no cycles; depth ≤ 5.
- Window placeholders appear in the selected checks' SQL only if a window mode is set (warning otherwise); a window mode with no placeholders anywhere is a warning ("window has no effect").
- Engine mismatch warning: each query set remembers the engines it was first used with; using it with a connection of another engine shows a warning (SQL dialects differ).

---

## 3. Connection concurrency (C5)

- Each connection has `maxConcurrentQueries` (1–3, default 3; upper bound `DVT_MAX_CONNECTION_CONCURRENCY`).
- Every query DVT sends — checks, freshness queries, "Test connection" — must hold a **slot** on that connection for its duration.
- **Implementation:** table `ConnectionSlotLease (connectionId, slot 1..N, runId, checkName, leasedAt, heartbeatAt, expiresAt)`.
  - Acquire: `UPDATE … SET … WHERE connectionId = $1 AND (runId IS NULL OR expiresAt < now()) … LIMIT 1 … FOR UPDATE SKIP LOCKED RETURNING slot` (or equivalent), so it works across several ECS tasks.
  - Heartbeat every 30 s while the query runs; lease expires 2 minutes after the last heartbeat (crashed worker recovery).
  - Release in `finally`.
- Waiting queries poll with backoff (1 s → 10 s) in **FIFO order by request time** (store waiters in `ConnectionSlotWait`), up to `DVT_SLOT_WAIT_MINUTES` (default 60). Timeout → that check is `ERROR` with "connection busy: 3 of 3 slots in use by monitors X, Y, Z".
- "Test connection" waits at most 10 s for a slot.
- The connection page shows live slot usage ("2 of 3 in use: Transactions (hourly), Oracle load check").

---

## 4. Query sets and rule sets as project assets

### 4.1 Query sets
- Fields: `name`, `description`, `sourceFile` (name + content), `targetFile` (optional — reuse source file when empty, SPEC §5.3), parsed checks, `version` (increments on every change), `firstUsedEngines`.
- Upload/replace either file; parsing and pairing rules from SPEC §5 apply unchanged, plus the window placeholders (§2.4).
- `QuerySetVersion` keeps every previous version (content + parsed checks + author + timestamp) for history and diff.
- Page shows "Used by N monitors" with links. Deleting is blocked while monitors use it.
- `Check` rows now belong to a query set (not to a project). Check-level disable (Phase 1) moves to the monitor's `checkSelection`.

### 4.2 Rule sets
- Fields: `name`, `description`, `yaml`, parsed rules, `version`; `RuleSetVersion` history like query sets.
- Edited in the UI with a YAML editor (validation as you type, §6.6), or uploaded as `.yaml`.
- "Used by N monitors". Saving shows which monitors change, and offers a **dry run** (§6.7).
- Deleting is blocked while monitors use it.

---

## 5. Tiers and statuses

| Tier | Meaning | Source |
|------|---------|--------|
| **Match** | Values identical after DVT's base normalization (SPEC §8.2: decimals, dates, nulls, column case) | Computed; never assigned by a rule |
| **Expected** | Different, but equal after an approved equivalence rule or within an approved tolerance | Rule or analyst decision |
| **Review** | Different and not explained by any rule (default), or a rule marks it for review | Default, rule or analyst decision |
| **Extreme** | Not tolerable; blocks cutover until closed | Rule or analyst decision |

- **Row tier** (keyed checks) = worst tier among that row's differences; a row with no differences is Match.
- **Check result** stores counts per tier and per column (§7.3).
- **Run status** (A3): `FAILED` (any Extreme) · `NEEDS_REVIEW` (any Review, no Extreme) · `PASSED_WITH_EXCEPTIONS` (only Expected) · `PASSED` (only Match) · plus `ERROR`, `NOT_READY`, `SKIPPED`, `RUNNING`.
- Phase 1 `CheckStatus` becomes: `PASS` (only Match) · `EXPECTED` · `REVIEW` · `EXTREME` · `ERROR`.
- The status follows **current** tiers: when an analyst changes a tier (§8), counts and status are recomputed; the original computed status is kept as `rawStatus`.

---

## 6. Layer 1 — Deviation rules (YAML)

### 6.1 Example

```yaml
version: 1
name: transaction-rules
description: Ascend vs Vertrax transaction-level rules
unmatched_tier: review            # A2 — tier when no rule applies (review or extreme only)

normalizers:                      # reusable transform chains
  us_phone: [digits_only, { strip_leading: "1" }]
  code: [trim, upper]

rules:
  - name: Missing transaction
    when: { defect_types: [MISSING_IN_TARGET] }
    tier: extreme

  - name: Product code spacing and case     # must come before the Extreme rule below
    when: { columns: [product_code] }
    equal_after: code
    tier: expected

  - name: Key fields must match
    when:
      columns: [customer_number, product_code, product_grade, gross_gallons, net_gallons, delivery_date, order_date]
    tier: extreme

  - name: Phone number format
    when: { columns: [phone, "*_phone"] }
    equal_after: us_phone
    tier: expected

  - name: Fuel price to 4 decimals
    when: { columns: [unit_price] }
    equal_after: [{ round: 4 }]
    tier: expected

  - name: Fuel cost large gap
    when: { columns: [extended_cost, invoice_total] }
    numeric: { abs_diff_gte: 100 }
    tier: extreme

  - name: Fuel cost within tolerance
    when: { columns: [extended_cost, invoice_total] }
    numeric: { within_abs: 0.05, or_within_pct: 0.1 }
    tier: expected

  - name: Tax line missing or extra
    when: { checks: [tax_lines], defect_types: [MISSING_IN_TARGET, MISSING_IN_SOURCE] }
    tier: extreme
```

Rules are first-match, so an Expected rule for a column must come **before** a broader Extreme rule on the same column (as "Product code spacing and case" does above). The validator warns when the order is wrong (§6.6). Likewise "Fuel cost large gap" sits before "Fuel cost within tolerance" so a large gap is never classified as Expected.

### 6.2 Rule structure

| Key | Required | Meaning |
|-----|----------|---------|
| `name` | yes | Unique in the rule set; shown on every difference it classifies. |
| `when` | yes | Scope. All given keys must match: `checks` (check names, `*` wildcards), `columns` (column names, case-insensitive, `*` wildcards), `defect_types` (SPEC §8.3 types), `source_matches` / `target_matches` (regex on the raw value). Empty `when: {}` matches everything. |
| condition | no | At most one of: `equal_after` (normalizer name or inline transform list) · `numeric` (§6.4) · none (= always applies within scope). |
| `tier` | yes | `expected`, `review` or `extreme`. |
| `enabled` | no | Default true. |
| `note` | no | Free text shown to analysts (e.g., "agreed with Business on 12 Dec"). |

### 6.3 Evaluation

For every difference produced by the comparison engine (SPEC §8.2):

1. Walk the rules **in file order**.
2. A rule applies when its `when` scope matches **and** its condition holds (`equal_after`: both values are equal after the transforms; `numeric`: the numeric test passes; no condition: always).
3. The **first** applicable rule sets the tier and is recorded on the difference (`ruleName`, `ruleSetVersion`).
4. No rule applies → `unmatched_tier`.

Non-value differences (`MISSING_IN_TARGET`, `MISSING_IN_SOURCE`, `DUPLICATE_KEY`, `SCHEMA_MISMATCH`, `ROW_COUNT_MISMATCH`) only match rules whose `when.defect_types` names them or whose `when` has no `columns`; `equal_after` and `numeric` never hold for them.

Rules run in the worker right after comparison, before defects are stored. Engine is pure and unit-tested (`src/lib/rules/`).

### 6.4 Numeric conditions

| Key | Holds when |
|-----|-----------|
| `within_abs: x` | `|s − t| ≤ x` |
| `within_pct: p` | `|s − t| ≤ p% × |s|` (s = source; if s = 0, only when t = 0) |
| `abs_diff_gte: x` | `|s − t| ≥ x` |
| `pct_diff_gte: p` | `|s − t| ≥ p% × |s|` |
| `or_within_pct`, `or_within_abs` | Combine with the other `within_*` as OR (default combination is AND when both are given without `or_`) |

All arithmetic uses `decimal.js` on the normalized string values; non-numeric values make the condition false.

### 6.5 Transform library

Pure, deterministic functions on strings (null stays null). Unknown transform = validation error.

| Transform | Effect |
|-----------|--------|
| `trim` · `collapse_spaces` · `lower` · `upper` | Whitespace and case |
| `digits_only` | Keep 0–9 |
| `alnum_only` | Keep letters and digits |
| `{ strip_leading: "x" }` · `{ strip_trailing: "x" }` | Remove one leading/trailing occurrence |
| `{ remove_chars: "-() " }` | Remove each listed character |
| `strip_leading_zeros` | `"000123"` → `"123"` |
| `{ round: n }` · `{ truncate: n }` | Decimal places (numeric strings only) |
| `date_only` | Timestamp → `YYYY-MM-DD` |
| `{ time_shift_hours: n }` | Equal if timestamps differ by exactly n hours (−14…14), for time-zone offsets |
| `{ replace: { pattern: "regex", with: "text" } }` | Regex replace (RE2-safe: no lookaround, 200-char pattern limit) |
| `null_equals_empty` | Treat `NULL` and `""` as equal |

### 6.6 Validation (on save and upload)

Errors (block saving): invalid YAML; unknown keys, transforms, defect types or tiers; `tier: match`; duplicate rule names; invalid regex; `unmatched_tier` other than review/extreme.
Warnings: a rule can never apply because an earlier rule with the same or wider scope and no condition comes first ("shadowed"); a column-scoped Expected rule placed after an Extreme rule on the same column; columns or checks named that don't exist in any query set used by the monitors of this rule set.

### 6.7 Dry run

"Test against a run" picks a recent run of a monitor using this rule set and re-classifies its stored differences with the edited (unsaved) rules. Shows: tier counts before → after, and up to 50 example differences whose tier changes, with the rule that now applies. Past runs are **not** changed by saving a rule set; each run keeps the rule set version it used. A run can be re-classified explicitly ("Apply current rules to this run", audited), which creates a new classification version on that run.

---

## 7. Comparison engine changes

### 7.1 Classification hook
`compare()` (SPEC §8.2) is unchanged; its output defects pass through `classify(defects, ruleSet)` (§6.3) before storage. Defect capping (SPEC §8.4) applies **per tier**, Extreme first: Extreme and Review are kept before Expected, so the important differences are never dropped by the cap. Counts are always exact.

### 7.2 Defect record additions
`tier`, `ruleName` (null when unmatched), `ruleSetVersion`, `patterns` (§9.2, computed for Review and analyst-classified defects), `rowKey` (for grouping by transaction).

### 7.3 Match statistics (A5)
Per check result:
- `rowsCompared`, `rowsIdentical`, `rowsByTier` {match, expected, review, extreme}.
- Per column: `{ column, compared, identical, expected, review, extreme }`.
- With `keepMatchedKeys`, the keys of identical rows (max 100,000; beyond that, counts only with a note).

The **Match report** (run report tab) shows these tables and, when kept, a downloadable CSV of matched keys.

---

## 8. Analyst decisions

- On any difference, a user can **set the tier** (Expected, Review, Extreme) with a reason (min 10 characters). Bulk: select differences, or "all differences in this check/column with the same pattern" (§9.2).
- The decision updates the difference's tier immediately (status and counts recomputed, §5) and is stored as an `AnalystDecision` (who, when, from tier → to tier, reason, column, check, monitor, defect id, patterns, values snapshot).
- A decision applies to that run's difference only. Recurring classification happens through rules (§6) and rule suggestions (§9).
- Relationship with Phase 2 (§0.3): "accept a defect" is "set tier to Expected"; acceptance rules are replaced by rule-set rules (accepting a suggestion adds a rule). Only holders of `defect:setTier` (Maintainers and above) may decide; Report Readers may comment only. Every decision records the signed-in user and is audited.

---

## 9. Layer 2 — Learning from analyst decisions

### 9.1 Overview
DVT detects *why* two values differ using the same transform library as the rules (§6.5). When analysts keep classifying the same kind of difference the same way, DVT proposes a rule. A person reviews the proposal, sees its impact, and accepts or dismisses it. Accepted suggestions become ordinary rules.

### 9.2 Pattern detector (`src/lib/rules/patterns.ts`, pure)

Input: column, source value, target value, defect type. Output: a list of **pattern ids** that explain the difference, most specific first.

- **Single transforms:** try each transform in a fixed order (`trim`, `collapse_spaces`, `lower`, `strip_leading_zeros`, `digits_only`, `alnum_only`, `date_only`, `null_equals_empty`); a transform that makes the values equal yields pattern `eq:<transform>`.
- **Pairs:** `digits_only` + `strip_leading:"1"` (and `"+1"`), `trim` + `upper`, `trim` + `strip_leading_zeros` → `eq:<t1>+<t2>`.
- **Rounding:** smallest n in 0…6 such that `round: n` equalizes → `eq:round:<n>`.
- **Time shift:** timestamps differing by a whole number of hours (−14…14) → `eq:time_shift:<n>`.
- **Numeric difference:** for numeric values, `num:abs:<bucket>` and `num:pct:<bucket>` (buckets: ≤0.01, ≤0.05, ≤0.10, ≤0.50, ≤1, ≤5, ≤10, ≤100, >100).
- **Structural:** `struct:<DEFECT_TYPE>` for missing/extra/duplicate/schema defects.
- None found → `unexplained`.

Patterns are stored on the difference (§7.2) and on each analyst decision.

### 9.3 Suggestion engine (job after each run and after each decision)

1. Group analyst decisions in the project by **(check, column, pattern, chosen tier)**. Use the most specific pattern of each decision.
2. A group becomes a suggestion when it has ≥ `DVT_SUGGESTION_MIN_EVIDENCE` decisions (default 5) from ≥ `DVT_SUGGESTION_MIN_RUNS` runs (default 2), and **no conflicting** decisions (same check, column and pattern but another tier) in the last 90 days.
3. Bulk decisions count once per run (so one bulk action cannot create a suggestion by itself).
4. The suggestion contains:
   - generated rule YAML (e.g., `when: {checks: [transactions], columns: [phone]}`, `equal_after: [digits_only, {strip_leading: "1"}]`, `tier: expected`, `note: "Suggested from 7 decisions by …"`),
   - for numeric patterns, a tolerance proposal = the largest observed difference rounded up to a clean step (0.01, 0.05, 0.1, 0.5, 1, 5…), shown with the distribution of observed differences,
   - up to 10 example differences with values and the analysts' reasons,
   - **impact preview**: how many differences currently Review in the last 30 days would change tier,
   - target rule set(s): the rule sets used by monitors that produced the evidence, and the proposed position (directly before the first rule that would otherwise catch these differences).
5. Conflicting groups are listed separately as "Decisions disagree" so the team can settle them.

### 9.4 Review flow
- **Rule suggestions** tab on the project (badge with open count).
- Actions per suggestion: **Accept** (choose rule set and position; can edit the YAML first; runs §6.6 validation; creates a new rule set version), **Dismiss** (with reason; the group is muted until its evidence doubles), **Snooze** (30 days).
- Accepted rules apply to future runs. Optionally "Re-classify open differences of the last N days" (dry-run preview first, audited).
- Every accept/dismiss is audited (Phase 2 audit log; until then, a `RuleSetChange` record with name and reason).

---

## 10. Oracle connector (C9)

- Driver `oracledb` in **thin mode** (no Instant Client). Add to `serverExternalPackages`.
- Connection fields: host, port (1521), **service name** (`database` field), username, password, SSL (`tcps` when REQUIRE/VERIFY_FULL); SSH tunnel supported like other TCP engines.
- Session setup: `ALTER SESSION SET TIME_ZONE = 'UTC'`, `NLS_DATE_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS'`, `NLS_TIMESTAMP_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3'`, `NLS_TIMESTAMP_TZ_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3TZH:TZM'`, `NLS_NUMERIC_CHARACTERS = '.,'`.
- Read-only: `SET TRANSACTION READ ONLY` before each query, `ROLLBACK` after; call timeout = query timeout.
- Fetch: `fetchInfo`/`fetchTypeHandler` so `NUMBER`, `DATE`, `TIMESTAMP*` come back as strings; CLOB/NCLOB as strings up to 1 MB, BLOB as hex up to 1 MB.
- Test connection: `SELECT banner FROM v$version WHERE ROWNUM = 1` (fallback `SELECT 1 FROM DUAL` if no privilege).
- Bind parameters for windows: `:p1`, `:p2`.
- Oracle is already on by default; confirm no `DVT_ENABLE_ORACLE` flag remains.
- Integration fixture: `gvenzl/oracle-free` container in docker-compose (profile `oracle`).

---

## 11. Data model changes (Prisma)

```prisma
enum MonitorTrigger { SCHEDULE CHAINED MANUAL }        // replaces RunTrigger usage on Run
enum WindowMode     { NONE PREVIOUS_INTERVAL ROLLING }
enum ChainCondition { ON_SUCCESS ON_COMPLETION }
enum Tier           { MATCH EXPECTED REVIEW EXTREME }
enum SuggestionStatus { OPEN ACCEPTED DISMISSED SNOOZED }
// RunStatus:   RUNNING PASSED PASSED_WITH_EXCEPTIONS NEEDS_REVIEW FAILED ERROR NOT_READY SKIPPED
// CheckStatus: PASS EXPECTED REVIEW EXTREME ERROR

model Connection {             // changed
  // remove: role, sqlFileName, sqlFileContent, sqlUploadedAt; @@unique([projectId, role])
  name                 String                 // e.g., "Ascend (SQL Server)"
  maxConcurrentQueries Int @default(3)        // 1..3
  @@unique([projectId, name])
}

model QuerySet {
  id          String   @id @default(cuid())
  projectId   String
  name        String
  description String?
  sourceFileName String
  sourceFile     String
  targetFileName String?
  targetFile     String?                       // null = reuse source file
  version     Int      @default(1)
  firstUsedEngines Json?                       // { source: "SQLSERVER", target: "SNOWFLAKE" }
  checks      Check[]
  versions    QuerySetVersion[]
  monitors    Monitor[]
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  @@unique([projectId, name])
}

model QuerySetVersion { id String @id @default(cuid()); querySetId String; version Int; sourceFile String; targetFile String?; parsedChecks Json; authorUserId String; createdAt DateTime @default(now()); @@unique([querySetId, version]) }

model Check {                  // changed: belongs to QuerySet
  // replace projectId with querySetId; remove `disabled` (moved to Monitor.checkSelection)
  querySetId String
  @@unique([querySetId, name])
}

model RuleSet {
  id          String   @id @default(cuid())
  projectId   String
  name        String
  description String?
  yaml        String
  parsed      Json
  version     Int      @default(1)
  versions    RuleSetVersion[]
  monitors    Monitor[]
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  @@unique([projectId, name])
}

model RuleSetVersion { id String @id @default(cuid()); ruleSetId String; version Int; yaml String; changeNote String?; authorUserId String; createdAt DateTime @default(now()); @@unique([ruleSetId, version]) }

model Monitor {
  id                 String   @id @default(cuid())
  projectId          String
  name               String
  description        String?
  sourceConnectionId String
  targetConnectionId String
  querySetId         String
  checkSelection     Json     // "ALL" | string[]
  ruleSetId          String?
  enabled            Boolean  @default(true)
  scheduleType       ScheduleType @default(MANUAL)   // moved from Project
  scheduleConfig     Json?
  cronExpressions    String[]
  timezone           String   @default("UTC")
  windowMode         WindowMode @default(NONE)
  windowConfig       Json?    // { rollingMinutes?, lagMinutes? }
  freshnessConfig    Json?    // { sourceSql?, targetSql?, retryEveryMinutes, maxWaitMinutes }
  keepMatchedKeys    Boolean  @default(false)
  upstream           MonitorLink[] @relation("downstream")
  downstream         MonitorLink[] @relation("upstream")
  runs               Run[]
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt
  @@unique([projectId, name])
}

model MonitorLink {
  id           String @id @default(cuid())
  upstreamId   String
  downstreamId String
  condition    ChainCondition @default(ON_SUCCESS)
  upstream     Monitor @relation("upstream", fields: [upstreamId], references: [id], onDelete: Cascade)
  downstream   Monitor @relation("downstream", fields: [downstreamId], references: [id], onDelete: Cascade)
  @@unique([upstreamId, downstreamId])
}

// Project: remove scheduleType, scheduleConfig, cronExpressions, timezone (moved to Monitor)

// Run: add monitorId (required), windowStart, windowEnd, querySetVersion, ruleSetVersion,
//      upstreamRunId, freshnessAttempts, rawStatus; trigger uses MonitorTrigger
// CheckResult: add tierCounts Json, columnStats Json, rowsCompared, rowsIdentical, matchedKeysRef?
// Defect: add tier Tier, ruleName, ruleSetVersion, patterns String[], rowKey String?
//         @@index([checkResultId, tier])

model ConnectionSlotLease { connectionId String; slot Int; runId String?; checkName String?; heartbeatAt DateTime?; expiresAt DateTime?; @@id([connectionId, slot]) }
model ConnectionSlotWait  { id String @id @default(cuid()); connectionId String; runId String; requestedAt DateTime @default(now()); @@index([connectionId, requestedAt]) }

model AnalystDecision {
  id          String   @id @default(cuid())
  projectId   String
  monitorId   String
  runId       String
  defectId    String
  checkName   String
  column      String?
  defectType  String
  fromTier    Tier
  toTier      Tier
  reason      String
  patterns    String[]
  sourceValue String?   // truncated 1,000 chars
  targetValue String?
  bulkGroupId String?
  authorUserId String   // Phase 2 user
  createdAt   DateTime @default(now())
  @@index([projectId, checkName, column])
}

model RuleSuggestion {
  id            String   @id @default(cuid())
  projectId     String
  checkName     String
  column        String?
  pattern       String
  proposedTier  Tier
  proposedYaml  String
  evidenceCount Int
  runCount      Int
  exampleDecisionIds String[]
  impactPreview Json
  status        SuggestionStatus @default(OPEN)
  targetRuleSetIds String[]
  resolvedReason String?
  snoozedUntil  DateTime?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
  @@unique([projectId, checkName, column, pattern, proposedTier])
}
```

### 11.1 Migration from Phase 1 (A7)
For each project, in one transaction:
1. Keep both connections; set `name` from `label` (or "Source database" / "Target database"); set `maxConcurrentQueries = 3`.
2. Create query set "Default" from the two connections' `.sql` files; move the project's checks to it.
3. Create monitor "Default": source = old SOURCE connection, target = old TARGET connection, query set "Default", `checkSelection` = all checks that were not disabled, the project's schedule and timezone, window `NONE`.
4. Set `monitorId` on all existing runs; set `tier` on existing defects to `REVIEW`, except defects accepted in Phase 2, which become `EXPECTED` with an `AnalystDecision` recording the original accepter, time and reason. Recompute run/check statuses with A3 (keep the old value in `rawStatus`).
5. Convert each project's Phase 2 acceptance rules into a rule set named "Migrated acceptance rules" (one Expected rule per acceptance rule, keeping its reason as `note` and dropping expired ones), and attach it to the Default monitor. Sign-offs, comments, saved views and Report Reader assignments are kept unchanged.
6. Re-sync pg-boss schedules (remove `project:*`, create `monitor:*`).
Provide a dry-run script that prints what would change, and test it against a copy of the current (Phase 2) database.

---

## 12. User interface

Follows `DESIGN_SPEC.md` (tokens, status components, voice). Additions:

### 12.1 Tier styling (add to DESIGN_SPEC §3.1 and §5)
| Tier | Label | Icon | Colour token |
|------|-------|------|--------------|
| Match | Match | `CheckCircle2` | `--status-pass` |
| Expected | Expected | `CheckCheck` | new `--tier-expected` (teal, light `#0E7490`, dark `#22B8CF`) |
| Review | Review | `Eye` | new `--tier-review` (amber, light `#B45309`, dark `#F0A04B`) |
| Extreme | Extreme | `OctagonAlert` | `--status-fail` |
`ERROR` ("Couldn't run") moves to a neutral dark tone with the `AlertTriangle` icon so it is never confused with Review. Run statuses: Needs review uses the Review style; Not ready uses `Clock` + neutral.

### 12.2 Project workspace (`/projects/[id]`)
- Header: name, description, "New monitor".
- Tabs: **Monitors** (default) · **Connections** · **Query sets** · **Rule sets** · **Rule suggestions** (badge) · **Runs** (all monitors).
- **Monitors board**: one row/card per monitor — name, source → target (connection names + engine icons), trigger ("Every hour · window last hour" / "After Transactions (hourly)"), last run status + tier counts (Extreme / Review / Expected), next run, freshness state, enabled toggle, Run now. Default sort: Failed, Needs review, Not ready, then by next run.
- **Connections tab**: name, engine, host/db, "Used by N monitors", live slots "2 of 3 in use", last test; add/edit uses the Phase 1 connection form (SSH, Snowflake, Oracle fields); concurrency select (1–3).
- **Query sets tab**: name, files, check count, version, "Used by N monitors"; detail page with file upload/replace, parsed checks, source/target SQL side by side, version history with diff.
- **Rule sets tab**: name, rules count, version, "Used by N monitors"; editor page: YAML editor (CodeMirror 6, YAML mode, inline validation from §6.6), rule list preview (order, scope, condition, tier), "Test against a run" (§6.7), version history with diff, change note on save.
- **Rule suggestions tab**: §9.4.

### 12.3 Create / edit monitor (side sheet or 5-step wizard)
1. **Name & description.**
2. **Connections:** pick source and target from the project's connections (or "Add connection" inline); arrow source → target; engine mismatch warnings (§2.6).
3. **Checks:** pick a query set (or upload a new one inline); choose all or specific checks; shows window placeholder usage.
4. **Rules:** pick a rule set (or "None — everything is Review"); link to open it.
5. **When to run:** schedule (Phase 1 options) and/or "Run after" (pick monitors + condition); time zone; window mode + lag with a live example ("At 10:00 this run will check 08:30–09:30"); optional freshness check SQL per side with retry settings; Keep matched keys toggle.
Review step lists everything plus the next 5 run times.

### 12.4 Monitor detail (`/projects/[id]/monitors/[monitorId]`)
Header with status and Run now (with optional custom window); tabs **Runs** (history with window, trigger, status, tier counts, duration) · **Checks** · **Settings** · **Lineage** (upstream/downstream monitors as a small diagram).

### 12.5 Run report (changes to SPEC §11.4)
- Verdict banner uses run status (A3) and tier counts.
- Check table shows tier counts per check; filter chips by tier; failing order: Extreme → Review → Expected → Match.
- Difference rows show tier badge, `ruleName` (or "No rule — default Review"), detected patterns as small chips ("digits only + strip 1"), and a **Set tier** action (single or bulk) with reason.
- "Same pattern" bulk select: from a difference, select all differences in this check/column with the same most-specific pattern.
- **Match report** tab (§7.3).
- Window and freshness results shown in the header ("Window 09:00–10:00 CST · Target data ready at 10:04").

---

## 13. API additions / changes

| Method & path | Purpose |
|---------------|---------|
| `GET/POST /api/projects/:id/connections` · `GET/PUT/DELETE /api/connections/:id` | Project-level connections (delete blocked if used) |
| `GET /api/connections/:id/slots` | Live slot usage |
| `GET/POST /api/projects/:id/query-sets` · `GET/PUT/DELETE /api/query-sets/:id` · `GET /api/query-sets/:id/versions` | Query sets |
| `GET/POST /api/projects/:id/rule-sets` · `GET/PUT/DELETE /api/rule-sets/:id` · `GET /api/rule-sets/:id/versions` | Rule sets |
| `POST /api/rule-sets/validate` | Validate YAML (no save) |
| `POST /api/rule-sets/:id/dry-run` | §6.7, body `{ yaml, runId }` |
| `GET/POST /api/projects/:id/monitors` · `GET/PUT/DELETE /api/monitors/:id` | Monitors (validation §2.6) |
| `POST /api/monitors/:id/runs` | Run now, body `{ checks?: string[], window?: {start, end} }` (409 if running) |
| `GET /api/monitors/:id/runs` | Monitor run history |
| `GET /api/monitors/:id/next-runs` | Next 5 run times + example windows |
| `POST /api/runs/:id/decisions` | Set tier: `{ defectIds | samePatternOf: defectId, toTier, reason }` (author = signed-in user) |
| `POST /api/runs/:id/reclassify` | Apply current rule set version (dry-run flag first) |
| `GET /api/runs/:id/match-report` · `GET /api/runs/:id/matched-keys.csv` | §7.3 |
| `GET /api/projects/:id/suggestions` · `POST /api/suggestions/:id/accept|dismiss|snooze` | §9.4 |

Removed: project-level schedule endpoints and `PUT /api/projects/:id/connections/:role` (replaced above). `POST /api/projects/:id/runs` remains as "run all enabled monitors now".

---

## 14. Configuration

| Env var | Default | Meaning |
|---------|---------|---------|
| `DVT_MAX_CONNECTION_CONCURRENCY` | 3 | Upper bound for a connection's `maxConcurrentQueries` |
| `DVT_SLOT_WAIT_MINUTES` | 60 | Max time a query waits for a connection slot |
| `DVT_MAX_CHAIN_DEPTH` | 5 | Max monitor chain depth |
| `DVT_SUGGESTION_MIN_EVIDENCE` | 5 | Decisions needed for a suggestion |
| `DVT_SUGGESTION_MIN_RUNS` | 2 | Distinct runs needed for a suggestion |
| `DVT_MATCHED_KEYS_MAX` | 100000 | Max matched keys kept per check |
| `DVT_FRESHNESS_RETRY_MINUTES` / `DVT_FRESHNESS_MAX_WAIT_MINUTES` | 15 / 120 | Defaults for new monitors |

---

## 15. Testing

**Unit (Vitest)**
- Rules engine: scope matching (wildcards, case), first-match order, each transform, `equal_after` with chains, every numeric condition incl. zero and negatives, `unmatched_tier`, structural defects, validation errors and shadowing/order warnings.
- Pattern detector: each pattern family with positive and negative cases; most-specific ordering; `unexplained`.
- Suggestion engine: thresholds, conflicts block suggestions, bulk counted once per run, tolerance proposal rounding, impact preview, muting after dismiss.
- Status computation (A3) incl. analyst overrides and capped defects (per-tier capping keeps Extreme first).
- Window calculation: hourly/daily `PREVIOUS_INTERVAL`, `ROLLING`, lag, DST transitions in `America/Los_Angeles` and `America/Anchorage`, `Australia/Darwin` (no DST), custom windows.
- Placeholder binding per engine (generated SQL + parameter arrays).
- Chain graph: cycle detection, depth limit, condition evaluation.

**Integration (docker-compose fixtures)**
- Two monitors share a connection with limit 1 → second waits, then runs; with limit 3 → three run in parallel; slot timeout → check ERROR with message; crashed worker → lease expires and slot returns.
- Freshness: not ready → `NOT_READY` retries → ready → runs; max wait → final `NOT_READY`.
- Chaining: upstream success triggers downstream with inherited window; `ON_SUCCESS` blocks after failure.
- Full rule set (`examples/transaction-rules.yaml`) against fixture data → expected tier counts in `fixtures/expected-tiers.json`.
- Analyst decisions ×5 across 2 runs → one suggestion; accept → next run classifies those differences as Expected.
- Oracle fixture: Postgres source vs Oracle target, all checks, windows with `:p1/:p2` binds.
- Migration: snapshot of the current (Phase 2) database → Default query set + Default monitor, runs and defects preserved, Phase 2 acceptances become Expected with decisions, acceptance rules become a "Migrated acceptance rules" rule set, statuses recomputed.

**E2E (Playwright)**: create project → add 3 connections → 2 query sets → rule set → 3 monitors (hourly, end-of-day, chained Oracle) → run → classify differences → accept suggestion.

---

## 16. Acceptance criteria

1. A project holds connections, query sets and rule sets once; monitors select them; three monitors can share connections with different schedules (including hourly vs end-of-day) without re-entering credentials.
2. No connection ever has more than its configured number (≤ 3) of DVT queries running at once, across all monitors and ECS tasks; waiting runs proceed in order.
3. Monitors support schedules, run-after chaining (no cycles), time windows with lag and custom reruns, and freshness checks with retries and `NOT_READY` status.
4. Every difference carries a tier from the monitor's rule set (or Review by default) and the name of the rule that set it; run and check statuses follow A3.
5. Rule sets are edited and validated in the UI, versioned, dry-run tested against past runs, and shared by monitors.
6. Analysts can set tiers with reasons (single, bulk, same pattern); consistent decisions produce rule suggestions with examples and impact preview; accepted suggestions become rules that apply to the next run.
7. The run report shows tier badges, rule names, patterns, and a Match report with counts per check and column.
8. Oracle works as source or target, read-only, with window binds.
9. Existing projects migrate without losing runs, reports, acceptances, sign-offs or comments, and keep running on their old schedules.
11. Every new route is covered by the Phase 2 authorization test, and every action listed in §0.3 writes an audit event.
10. All unit, integration and E2E tests pass, including the Phase 1 suites.
