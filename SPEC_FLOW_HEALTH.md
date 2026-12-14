# DVT — Parallel Environment & Flow Health Specification

**Version:** 1.0 · **Date:** 14 Dec 2026
**Builds on:** `SPEC.md`, `SPEC_PHASE2.md`, `DESIGN_SPEC.md` (built) and `SPEC_MONITORS_AND_RULES.md` (must be built first)
**Audience:** Claude Code (implementer) and the DVT team (reviewers)
**Driver:** Confluence "03 - Parallel Production Validation Strategy for SmartDrops Transactions in Ascend and Vertrax" and "Ascend vs Vertrax Parallel Run: Comparison Fields".

DVT has two jobs:

1. **Migration validation** — compare a source and a target after a migration (monitors + rule sets, already specified).
2. **Parallel environment** — SmartDrops sends every new order to Ascend (system of record) and to a Vertrax parallel-production tenant (shadow). DVT must follow **each order end to end in both systems**, every hour, and show where an order's flow is healthy, late, different or broken.

This spec adds the second job: a **project type**, **flow definitions in YAML**, and a **flow health engine** that turns stage-by-stage query results into one tracked flow per order, with a per-order timeline, a funnel, a work list with owners and deadlines, and a cutover readiness view.

"SPEC §x", "P2 §x", "MR §x" refer to the earlier specs; "§x" to this one.

---

## 0. Decisions

### 0.1 Confirmed (14 Dec 2026)

| # | Decision |
|---|----------|
| C1 | A project has a **type**: `MIGRATION_VALIDATION` or `PARALLEL_ENVIRONMENT`. Both use connections, query sets, rule sets and monitors (MR). Parallel environment projects also get flows, flow health, triage and readiness. |
| C2 | Flows are defined in **YAML** so other projects can track other transactions (orders here, sales or shipments elsewhere). |
| C3 | Flow health has two parts: **parity** (do the systems agree at each stage — the MR comparison and tiers) and **progression** (does each system move the order through its stages, in order and on time). |
| C4 | Ascend and Vertrax order IDs **do not match**. Vertrax generates its own order ID on creation, and the SmartDrops/integration orders table stores it against the order for its whole life (Confluence §3.2–3.4). The **SmartDrops order is the flow key**; a **key map** links each system's own IDs to it. |
| C5 | A parallel environment project typically has **three connections**: Ascend, Vertrax parallel-production tenant, and SmartDrops production (bridge). |
| C6 | DVT reads Vertrax through a **direct read-only database connection or replica**. |
| C7 | Valid flow branches: **cancellations, split/partial deliveries, re-dispatch, returns/corrections**. |
| C8 | Volume: under 1,000 orders per day (about 400 at winter peak). Hourly runs with a 72-hour look-back are well within limits. |
| C9 | Reference data syncs every 15–30 minutes and the SmartDrops database refreshes every 15 minutes; stage time limits must allow for that lag. |

### 0.2 Assumptions — please confirm

| # | Assumption | If wrong |
|---|-----------|----------|
| A1 | DVT can get a read-only connection to the SmartDrops production database (orders table with the VE order ID; Ascend-to-VE translation table). | **Fallback:** the key map query runs on Vertrax instead, if Vertrax orders store the SmartDrops/Ascend order number in a reference field. If neither exists, flows can't be keyed reliably; raise with the SmartDrops/VE team before building. |
| A2 | Inventory is **not yet** part of the flow. The example flow includes an `inventory_moved` stage with `enabled: false`. | Turn the stage on in the flow YAML once the product team confirms there is a per-delivery inventory movement; tank-level inventory belongs in rollups instead. |
| A3 | Financial stages (pricing, invoice) apply only to orders the test team works in Vertrax (Confluence Benefit 3), identified by a flag or list the key map query returns. | Mark those stages `applies_to: all`. |
| A4 | Default tracking window `track_for: 72h`; an order still open after that is **Broken**. | Change per flow in YAML. |
| A5 | Placeholder or default values in unique-ID fields (driver, truck, product, customer) are **Extreme** (Confluence R7). | Adjust the rule set. |

---

## 1. Concepts

| Term | Meaning |
|------|---------|
| **Project type** | `MIGRATION_VALIDATION` or `PARALLEL_ENVIRONMENT` (C1). Set at creation; a System Admin can change it. |
| **Flow definition** | Project asset (like rule sets): a YAML file describing the entity, its key map, stages, endings and health rules. Versioned. |
| **Flow monitor** | A monitor (MR §2) with a flow definition attached. It runs the key map and stage checks on its schedule and feeds the flow engine. Adds a third connection role, **bridge**. |
| **Flow instance** | One tracked entity, e.g., one order, identified by the flow key. Lives across runs until it ends or times out. |
| **Stage event** | What one system shows for one stage of one instance: done / pending / missing, timestamp(s), count, values, comparison tier. |
| **Flow status** | Healthy, Delayed, Diverged, Broken, Completed, Cancelled (§4.4). |

```
SmartDrops ──► Ascend (system of record)        ┐
     └──────► Vertrax parallel tenant (shadow)  ├─► DVT flow monitor (hourly)
SmartDrops DB: VE order ID store, translation ──┘        │
                                                         ▼
     key map ─► stage checks (Ascend + Vertrax) ─► compare + rule sets ─► flow engine
                                                         │
          per-order timeline · funnel · work list · readiness gate ◄──────┘
```

---

## 2. Flow definition (YAML)

### 2.1 Example (`examples/fuel-order-flow.yaml`)

```yaml
version: 1
flow: fuel_order
label: Fuel order
entity: order
track_for: 72h
systems: { source: ascend, target: vertrax }     # monitor's source / target connections

key_map:                       # resolves each system's IDs to one flow key
  connection: bridge           # SmartDrops production (A1)
  check: order_key_map         # query set check returning one row per order
  key: smartdrops_order_id
  source_id: ascend_order_no   # how Ascend rows refer to the order
  target_id: ve_order_id       # how Vertrax rows refer to the order (null = not created in Vertrax yet)
  started_at: created_at       # when the flow starts
  attributes: [customer_number, region, worked_in_vertrax]   # carried onto the instance for filters / applies_to

stages:
  - id: order_created
    label: Order created
    check: orders              # check name in the monitor's query set; runs on source and target
    time: created_at
    compare: true              # compare values with the monitor's rule set
  - id: created_in_vertrax
    label: Created in Vertrax
    side: target_only          # only Vertrax has this step (create-order API returned a VE ID)
    from_key_map: target_id    # done when the key map has a VE order ID
    after: order_created
    within: 45m
  - id: dispatch_assigned
    label: Dispatch assigned
    check: dispatch_assignments
    time: assigned_at
    after: order_created
    within: 24h
    repeatable: true           # re-dispatch: latest assignment counts, history kept
  - id: delivered
    label: Delivered
    check: deliveries
    time: delivered_at
    after: dispatch_assigned
    within: 48h
    cardinality: many          # split / partial deliveries
    line_key: delivery_ticket
    totals: [gross_gallons, net_gallons]
    compare: true
  - id: completed
    label: Completed
    check: completions
    time: completed_at
    after: delivered
    within: 2h
  - id: invoiced
    label: Invoiced
    check: invoices
    time: invoiced_at
    after: completed
    within: 24h
    applies_to: { worked_in_vertrax: true }   # A3
    compare: true
  - id: inventory_moved
    label: Inventory moved
    check: inventory_movements
    time: moved_at
    after: delivered
    within: 2h
    enabled: false             # A2 — switch on when confirmed

endings:
  complete:
    when_stage_done: completed               # or invoiced, for worked orders
  cancelled:
    check: cancellations
    time: cancelled_at
    from_any_stage: true

corrections:                                 # returns and corrections after completion
  check: corrections
  time: corrected_at
  reopens_for: 7d                            # instance reopens; net totals recompared

health_rules:                                # first match wins; same style as rule sets (MR §6)
  - name: Not created in Vertrax
    when: { stage: created_in_vertrax, target: missing, overdue: true }
    tier: extreme
  - name: Stage missing in Vertrax
    when: { source: done, target: missing, overdue: true }
    tier: extreme
  - name: Stage missing in Ascend
    when: { source: missing, target: done, overdue: true }
    tier: review
  - name: Ended differently
    when: { ending_differs: true }           # e.g., cancelled in Ascend, delivered in Vertrax
    tier: extreme
  - name: Stages out of order
    when: { out_of_order: true }
    tier: extreme
  - name: Delivery count differs
    when: { stage: delivered, count_differs: true }
    tier: review
  - name: Delivered totals differ
    when: { stage: delivered, totals_differ: { within_abs: 0 } }
    tier: extreme
  - name: Vertrax slow
    when: { target_lag_minutes_gte: 60 }
    tier: review
  - name: Stage values differ
    use_rule_set: true                       # tiers from the monitor's rule set (MR §6)
```

### 2.2 Keys

| Key | Required | Meaning |
|-----|----------|---------|
| `version`, `flow`, `label`, `entity` | yes | Identity. `flow` unique in the project. |
| `track_for` | yes | Duration (`m`, `h`, `d`). Open instances older than this become Broken (A4). |
| `systems` | yes | Maps the monitor's source/target connections to names used in rules and UI. |
| `key_map` | yes | See §2.3. |
| `stages` | yes | Ordered list, ≥ 2. See §2.4. |
| `endings` | yes | Named endings: at least one `when_stage_done` ending; optional cancellation-type endings (`check`, `time`, `from_any_stage`). |
| `corrections` | no | Returns/corrections after completion: `check`, `time`, `reopens_for`. |
| `health_rules` | no | Without rules: missing-overdue = Extreme, out-of-order = Extreme, everything else from the rule set. |

### 2.3 Key map
- A check (in the monitor's query set) that runs on the connection named by `connection`: `bridge`, `source` or `target` (A1 fallback = `target`).
- Returns one row per entity with the flow key, each system's own ID, the start time and optional attributes.
- Runs first in every flow monitor run, with the window `{{window_start}}` = now − `track_for` and `{{window_end}}` = now, so all open instances are covered.
- An Ascend or Vertrax stage row whose ID has no key map entry is reported as an **unmapped row** (a Review item on the flow board), not silently dropped.

### 2.4 Stage keys

| Key | Meaning |
|-----|---------|
| `id`, `label` | Unique id; display name. |
| `check` | Check in the query set. Its source SQL returns rows with the source ID column named in `key_map.source_id`; its target SQL with `key_map.target_id`. Plus the `time` column and any compared fields. |
| `side` | `both` (default), `source_only`, `target_only`. |
| `from_key_map` | The stage is derived from the key map (e.g., `target_id` present = done; time = when first seen). No check needed. |
| `time` | Timestamp column; normalized to UTC (SPEC §8.2). |
| `after` | Predecessor stage id. The stage is **overdue** in a system when the predecessor is done in that system, this stage is not, and `now − predecessor time > within`. |
| `within` | Time limit after the predecessor (must allow ≥ 15–30 min sync lag, C9). |
| `cardinality` | `one` (default) or `many` (split deliveries). With `many`: `line_key` identifies lines; `totals` lists numeric fields summed per system and compared. |
| `repeatable` | The stage can happen more than once (re-dispatch): the latest counts for timing; all occurrences are kept in history. |
| `applies_to` | Attribute filter from the key map; the stage is skipped (shown as "n/a") for instances that don't match. |
| `compare` | `true` → stage values are compared with the comparison engine and the monitor's rule set; differences get tiers like any other check. |
| `enabled` | Default true. |

### 2.5 Health rule conditions
`stage`, `source` / `target` (`done` | `pending` | `missing` | `na`), `overdue` (bool), `out_of_order` (a system shows a stage done before its predecessor), `ending_differs` (different endings per system), `count_differs` (`many` stages), `totals_differ` (with `within_abs` / `within_pct`), `target_lag_minutes_gte` / `source_lag_minutes_gte` (difference between the systems' stage times), `unmapped` (rows without key map entry), `use_rule_set: true` (take the tier from value comparisons). Rules are evaluated per stage event, first match wins; unmatched problems = Review (MR A2 applies).

### 2.6 Validation
Errors: unknown keys; stage `after` refers to an unknown or later stage (no cycles); `check` not in the monitor's query set; `from_key_map` field not in key map; `cardinality: many` without `line_key`; durations invalid; `track_for` shorter than the longest `within` chain to the first ending. Warnings: `within` under 30 minutes (C9); a stage with `compare: true` but no rule set on the monitor; `enabled: false` stages (listed).

---

## 3. Queries for a flow monitor

Each stage check is an ordinary MR query set check with paired source/target SQL. Examples (column names illustrative until the schemas are confirmed):

```sql
-- @check: order_key_map              (runs on the bridge connection: SmartDrops)
SELECT o.order_id         AS smartdrops_order_id,
       o.ascend_order_no  AS ascend_order_no,
       o.ve_order_id      AS ve_order_id,
       o.created_at       AS created_at,
       o.customer_number, o.region, o.worked_in_vertrax
FROM orders o
WHERE o.created_at >= {{window_start}} AND o.created_at < {{window_end}};

-- @check: deliveries                 (source file: Ascend)
SELECT d.order_no AS ascend_order_no, d.ticket_no AS delivery_ticket,
       d.delivered_at, d.gross_gallons, d.net_gallons, d.driver_id, d.truck_id, d.product_code
FROM deliveries d
WHERE d.delivered_at >= {{window_start}};

-- @check: deliveries                 (target file: Vertrax)
SELECT d.order_id AS ve_order_id, d.ticket_number AS delivery_ticket,
       d.delivery_time AS delivered_at, d.gross_qty AS gross_gallons, d.net_qty AS net_gallons,
       d.driver_ref AS driver_id, d.vehicle_ref AS truck_id, d.product_ref AS product_code
FROM delivery d
WHERE d.delivery_time >= {{window_start}};
```

- Value comparison for stage checks is keyed by **flow key + line key**: the engine replaces each system's own ID with the flow key (via the key map) before calling `compare()`, so Ascend and Vertrax rows pair correctly even though their IDs differ.
- Identifier fields (driver, truck, product, customer, location) are translated using the **SmartDrops translation table** through an MR crosswalk-style rule (`equal_after: [{ map: ascend_to_ve }]`) or by joining the translation table in the bridge query. Recommended: expose the translation table as a check on the bridge connection named `id_translation`, and add a `map` transform to the rule engine that looks values up in it (cached per run).

---

## 4. Flow engine

Pure logic in `src/lib/flows/` (no I/O), called by the flow monitor run after the stage checks and comparisons finish.

### 4.1 Per run
1. Run the key map; upsert `FlowInstance` rows (new orders start as Healthy, `startedAt` from the key map; attributes refreshed).
2. Run each enabled stage check on both sides with the look-back window (now − `track_for`).
3. Map every row to its flow key; collect unmapped rows.
4. Compare stage values (`compare: true`) with the comparison engine and the rule set; attach tiers.
5. Upsert `FlowStageEvent` per instance × stage × system: state, first time, latest time, occurrence count, totals, values fingerprint, worst value tier.
6. Evaluate timing (overdue, out of order, lag) at **run time** for every open instance, including instances with no new rows.
7. Apply health rules per stage event → problems with tiers.
8. Compute instance status (§4.4) and tier; write a `FlowTransition` when either changes.
9. Close instances that reached an ending in both systems (Completed or Cancelled) or exceeded `track_for` (Broken). Corrections reopen a closed instance within `reopens_for` and recompute totals.
10. Write run aggregates (`FlowRunStat`) for the funnel and trends.

### 4.2 Stage state per system
- `done` — a row exists (or key map field present for `from_key_map`).
- `pending` — predecessor done, this stage not yet, not overdue.
- `missing` — predecessor done, this stage not done, overdue.
- `waiting` — predecessor not done.
- `na` — stage disabled, side does not apply, or `applies_to` excludes the instance.

### 4.3 Endings
- An instance ends in a system when an ending is reached there (complete stage done, or cancellation row).
- Both systems ended the same way → Completed / Cancelled (if no Extreme problems remain; otherwise Diverged or Broken, see below).
- Different endings → `ending_differs` problem (Extreme by default rule).
- One system ended, the other still open past `within` → missing problem on the other side.

### 4.4 Flow status (one per instance)

| Status | Meaning | Rule |
|--------|---------|------|
| **Broken** | Something is missing, out of order, ended differently, or still open after `track_for` | Any Extreme progression problem, or timed out |
| **Diverged** | Both systems progress, but stage values differ beyond tolerance | Any Extreme or Review value problem, no Broken condition |
| **Delayed** | A stage is late in one system but nothing is missing yet | Lag or overdue rule at Review |
| **Healthy** | On track, values Match/Expected | No problems above Expected |
| **Completed** | Ended the same way in both systems with no open Review/Extreme items | Terminal |
| **Cancelled** | Cancelled in both systems | Terminal |

The instance **tier** is the worst tier of all its open problems. Triage decisions (§6) can close problems; the status is then recomputed.

---

## 5. Data model (Prisma, additive)

```prisma
enum ProjectType   { MIGRATION_VALIDATION PARALLEL_ENVIRONMENT }
enum FlowStatus    { HEALTHY DELAYED DIVERGED BROKEN COMPLETED CANCELLED }
enum StageState    { DONE PENDING MISSING WAITING NA }
enum TriageStatus  { OPEN INVESTIGATING FIX_IN_PROGRESS RESOLVED ACCEPTED }

// Project: add  type ProjectType @default(MIGRATION_VALIDATION)
// Monitor: add  bridgeConnectionId String?, flowDefinitionId String?

model FlowDefinition {
  id String @id @default(cuid()); projectId String; name String; yaml String; parsed Json
  version Int @default(1); createdAt DateTime @default(now()); updatedAt DateTime @updatedAt
  versions FlowDefinitionVersion[]
  @@unique([projectId, name])
}
model FlowDefinitionVersion { id String @id @default(cuid()); flowDefinitionId String; version Int; yaml String; changeNote String?; authorUserId String; createdAt DateTime @default(now()); @@unique([flowDefinitionId, version]) }

model FlowInstance {
  id String @id @default(cuid())
  projectId String; monitorId String; flowName String; flowVersion Int
  flowKey String                    // e.g., SmartDrops order id
  sourceId String?; targetId String?
  attributes Json?                  // customer_number, region, worked_in_vertrax…
  startedAt DateTime
  status FlowStatus @default(HEALTHY)
  tier Tier @default(MATCH)
  endingSource String?; endingTarget String?
  closedAt DateTime?; reopenedAt DateTime?
  lastEvaluatedRunId String?
  triage FlowTriage?
  stages FlowStageEvent[]
  transitions FlowTransition[]
  @@unique([monitorId, flowName, flowKey])
  @@index([projectId, status, startedAt])
}

model FlowStageEvent {
  id String @id @default(cuid())
  instanceId String; stageId String; system String     // "source" | "target"
  state StageState
  firstAt DateTime?; latestAt DateTime?; occurrences Int @default(0)
  totals Json?; valuesFingerprint String?
  worstValueTier Tier?
  problems Json?                    // [{ rule, tier, detail }]
  updatedRunId String
  @@unique([instanceId, stageId, system])
}

model FlowTransition { id String @id @default(cuid()); instanceId String; runId String?; fromStatus FlowStatus?; toStatus FlowStatus; fromTier Tier?; toTier Tier; reason String; at DateTime @default(now()); @@index([instanceId, at]) }

model FlowTriage {
  id String @id @default(cuid()); instanceId String @unique
  ownerUserId String?; status TriageStatus @default(OPEN)
  causeCategory String?             // mapping, configuration, integration, reference-data timing, source data, other
  notes String?; dueAt DateTime?    // one business day after the problem opened (Review/Extreme)
  resolvedAt DateTime?; resolvedByUserId String?
}

model FlowRunStat { id String @id @default(cuid()); runId String; flowName String; stageId String; system String; done Int; pending Int; missing Int; na Int; @@unique([runId, flowName, stageId, system]) }

model BusinessCalendar { id String @id @default(cuid()); projectId String; holidays Json; workdays Json; timezone String } // for "one business day"
```

Retention: flow instances, events and transitions follow the project's retention, which for parallel environment projects defaults to **the length of the parallel run plus 90 days** (`DVT_FLOW_RETENTION_DAYS`, default 365).

---

## 6. Triage and readiness

### 6.1 Triage (replaces fit-gap W7)
- Every instance that becomes **Broken** or **Diverged** (or Delayed at Review, if the project turns that on) gets a `FlowTriage` record: status Open, due **one business day** later per the project's business calendar.
- Fields: owner (BU member), cause category, notes, status (Open → Investigating → Fix in progress → Resolved; or Accepted with reason, which sets the problems to Expected as an analyst decision, MR §8, feeding rule suggestions).
- Overdue items are highlighted and counted on the board. Bulk assign by customer/region/rule.
- Resolving requires a later run where the instance is Healthy/Completed, or an Accepted decision with reason (audited).

### 6.2 Readiness (replaces fit-gap W8)
Project setting `readiness` (YAML or form):

```yaml
readiness:
  window_days: 7
  criteria:
    - broken_open: 0
    - extreme_open: 0
    - review_overdue: 0
    - completed_rate_pct: { gte: 98 }      # completed or cancelled / ended
  by: [region]                              # Alaska, Puerto Rico, West Coast, Darwin
```

The readiness panel shows each criterion per region as pass/fail with the current value, the trend over the window, and links to the blocking items. A "Readiness report" export (PDF/CSV) records the evidence for a go/no-go meeting (audited).

---

## 7. User interface (follows DESIGN_SPEC + MR §12)

- **Project creation:** type choice (Migration validation / Parallel environment) with a one-line explanation each.
- **Parallel environment project tabs:** Flow board (default) · Monitors · Connections · Query sets · Rule sets · Flows · Triage · Readiness · Runs.
- **Flows tab:** YAML editor with live validation (§2.6) and an auto-drawn preview of the stages (boxes left to right, branches for endings), version history with diff, "Used by N monitors".
- **Flow board:**
  - KPI strip: open, healthy, delayed, diverged, broken, completed (last 24 h), overdue triage.
  - **Funnel per stage**, Ascend vs Vertrax side by side (counts done/pending/missing), from `FlowRunStat`; clicking a bar filters the list.
  - **Work list:** instances by status (Broken first, then Diverged, Delayed), with flow key, Ascend/Vertrax IDs, customer, region, first problem, age, owner, due; filters by status, tier, stage, rule, customer, region, date; search by any ID.
  - Trend: statuses per day for the last 30 days.
- **Order page (flow instance):**
  - Header: flow key, both systems' IDs, customer, region, status and tier badges, triage panel (owner, cause, due, notes).
  - **Two-lane timeline:** Ascend lane above, Vertrax lane below, one marker per stage at its time, colored by state/tier, with the time limit window drawn as a light band; repeat events (re-dispatch) and multiple deliveries shown as stacked markers; gaps labelled ("missing — due 10:45, 3 h overdue").
  - Stage detail table: per stage, both systems' state, times, lag, totals, value differences with tiers and rule names (links to the MR run report rows).
  - History: transitions with reasons.
- Report Readers: read-only board, order pages and readiness; no triage edits.

---

## 8. Permissions and audit (extend P2 + MR §0.3)

| Permission | Holders |
|------------|---------|
| `flow:read` | Same as `monitor:read` |
| `flow:edit` (flow definitions, readiness config, business calendar) | Same as `ruleSet:*` |
| `triage:update` (assign, status, cause, notes) | Same as `defect:setTier` |
| `readiness:export` | Same as `report:export` |

Audit events: `flowDefinition.created/updated/deleted` (with version), `flowInstance.statusChanged` (system actor), `triage.assigned/updated/resolved/accepted`, `readiness.exported`, `projectType.changed`.

---

## 9. API

| Method & path | Purpose |
|---------------|---------|
| `GET/POST /api/projects/:id/flows` · `GET/PUT/DELETE /api/flows/:id` · `POST /api/flows/validate` | Flow definitions |
| `GET /api/projects/:id/flow-board?flow=&status=&region=&…` | KPIs, funnel, work list page |
| `GET /api/flow-instances/:id` | Order page data (instance, stage events, transitions, triage) |
| `PATCH /api/flow-instances/:id/triage` · `POST /api/flow-instances/bulk-triage` | Triage |
| `GET /api/projects/:id/readiness` · `GET /api/projects/:id/readiness/export.(pdf|csv)` | Readiness |
| `GET/PUT /api/projects/:id/business-calendar` | Business days |

All routes join the Phase 2 route authorization test.

---

## 10. Recommended additional monitor: reference data sync

The Confluence page lists "cross-reference new accounts synced from Ascend against what VE has processed" as an open item. Add a regular (non-flow) monitor in the same project: **Customers, locations and equipment, Ascend → Vertrax, every hour**, keyed through the SmartDrops translation table, with a rule set where "in Ascend, not yet in Vertrax, created less than 60 minutes ago" is Expected (sync timing window, C9) and older is Extreme. No new features needed beyond MR.

---

## 11. Non-functional

- Hourly flow monitor for ~3,000 open orders (72 h × ~1,000/day) must finish in < 5 minutes, including all stage checks, on the standard ECS task size.
- Engine evaluation is idempotent: re-running the same run's data produces the same statuses.
- Instances never disappear silently: every close is a transition with a reason.

## 12. Testing

**Unit:** YAML parsing/validation; key mapping incl. unmapped rows; stage state per system; overdue/out-of-order/lag at a given clock time; `many` stages (split deliveries, totals); repeatable stages (re-dispatch latest wins); endings (complete, cancelled, ending differs); corrections reopen within `reopens_for`; timeout → Broken; status precedence; health rule first-match; business-day due dates incl. holidays and time zones.
**Integration (fixtures):** three fixture databases (Ascend-like, Vertrax-like, SmartDrops-like) with scripted scenarios over simulated hours: happy path; not created in Vertrax; dispatch missing in Vertrax; split delivery with matching and non-matching totals; re-dispatch; cancellation in one system only; correction after completion; unmapped Vertrax row; placeholder driver ID. A fake clock advances runs hour by hour; expected statuses per instance in `fixtures/flows/expected.json`.
**E2E:** create a parallel environment project, three connections, query set, rule set, flow, flow monitor; run; open the board, an order timeline, assign triage, view readiness.

## 13. Acceptance criteria

1. Projects have a type; parallel environment projects show the flow board, flows, triage and readiness.
2. A flow defined in YAML tracks each order across Ascend and Vertrax through the SmartDrops key map, hour by hour, until it completes, is cancelled or times out.
3. Missing, late, out-of-order and differently-ended stages are detected per system with tiers from health rules; stage values are compared with the monitor's rule set.
4. Split deliveries, re-dispatch, cancellations and corrections are handled as specified.
5. The board shows KPIs, a per-stage funnel for both systems, and a work list; each order has a two-lane timeline.
6. Broken and Diverged orders get triage records with owner, cause and a one-business-day due date; overdue items are visible.
7. Readiness criteria are configurable, evaluated per region, and exportable as evidence.
8. Enabling the inventory stage is a YAML change only.
9. All new routes pass the route authorization test; all listed actions are audited.
10. All tests pass, including earlier suites.
