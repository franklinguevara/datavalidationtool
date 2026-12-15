# Writing flows

For Project Maintainers on a **parallel environment** project (`SPEC_FLOW_HEALTH.md`, "FH"). A flow follows each
business object, such as a fuel order, through the same stages in two systems that run side by side (Ascend and the
Vertrax parallel tenant). It answers "is every order doing the same thing in both, on time, with the same values?",
hour by hour, until the order completes, is cancelled or times out.

A flow needs three things in the project:

```
Flow (YAML, Flows tab)            stages, time limits, health rules
Query set (Query sets tab)        one check per stage + the key map (+ id_translation)
Flow monitor (Monitors tab)       source = Ascend, target = Vertrax, bridge = SmartDrops, query set, rule set, flow
```

The worked example is `examples/fuel-order-flow.yaml`. A runnable copy on synthetic data is in `fixtures/flows/`
(see its README). Use that one to try things.

## 1. The shape of a flow

```yaml
version: 1
flow: fuel_order            # unique in the project; used in URLs and filters
label: Fuel order
entity: order               # what one instance is ("Order K17")
track_for: 72h              # an open order older than this times out (Broken)
systems: { source: Ascend, target: Vertrax }   # display names for the monitor's two connections
key_map: { … }              # §2
stages: [ … ]               # §3, in order, at least two
endings: { … }              # §4
corrections: { … }          # optional, §4
health_rules: [ … ]         # optional, §5
```

Durations are whole numbers with `m`, `h` or `d` (`45m`, `24h`, `7d`). The editor validates as you type: unknown
keys, a stage `after` an unknown or later stage, a check the query set doesn't have, `cardinality: many` without
`line_key`, and so on. It also warns about limits under 30 minutes: reference data and SmartDrops lag 15–30 minutes
(C9). Saving creates a new version (with a change note and history), and the next run evaluates every open order
with it. Closed orders are not re-evaluated unless a correction reopens them.

## 2. Key map: one ID for the order across systems

Ascend and Vertrax use different order IDs. The key map is a check that returns one row per order with one shared
**flow key** and each system's own ID:

```yaml
key_map:
  connection: bridge          # where the check runs: bridge (SmartDrops), source or target
  check: order_key_map
  key: flow_key               # column with the flow key
  source_id: ascend_order_no  # how Ascend rows name the order
  target_id: ve_order_id      # how Vertrax rows name it; null = not created in Vertrax yet
  started_at: created_at      # when the order's clock starts
  attributes: [worked_in_vertrax, region]   # copied onto the order for filters, applies_to and readiness groups
```

- Put the check in the query set **source** file with the SQL that runs on `connection`. The target file must also
  contain a check with that name (query sets pair checks), but its SQL is not used.
- Every flow run is windowed `[now − track_for, now)`. Filter on `{{window_start}}`/`{{window_end}}`, which are always
  bind parameters, so all open orders are covered.
- A stage row whose ID is not in the key map becomes an **unmapped row**, counted on the board and never silently
  dropped.

## 3. Stages

```yaml
  - id: delivered
    label: Delivered
    check: deliveries          # the check's source SQL returns ascend_order_no, its target SQL ve_order_id
    time: delivered_at         # timestamp column (UTC after normalisation)
    after: dispatch_assigned   # predecessor stage
    within: 48h                # overdue when the predecessor is done and this isn't, 48h later
    cardinality: many          # split deliveries…
    line_key: delivery_ticket  # …one line per ticket
    totals: [gross_gallons, net_gallons]   # summed per system and compared
    compare: true              # other columns compared with the monitor's rule set
```

| Key | Use |
|-----|-----|
| `side` | `both` (default), `source_only` or `target_only`, for a step only one system has. |
| `from_key_map: target_id` | Done as soon as the key map has a Vertrax ID ("Created in Vertrax"). No check needed. |
| `repeatable: true` | The stage can happen again (re-dispatch): the latest counts for timing, and history keeps all. |
| `applies_to: { worked_in_vertrax: true }` | Only orders whose key map attribute matches; others show *Not applicable*. |
| `enabled: false` | Keep a stage you can't check yet (e.g. inventory). Enabling it later is a YAML change only. |

Each stage check is an ordinary query set check. Its source SQL returns the `source_id` column, its target SQL the
`target_id` column, plus `time`, `line_key`, `totals` and anything compared. Column names are DVT's aliases, so the
SQL maps each system's real columns onto them (`SELECT d.ticket_no AS delivery_ticket …`).

**Identifiers that differ by design** (driver, truck, product, customer, location) are translated, not reported.
Add a check named `id_translation` that returns `map`, `source_value` and `target_value` (it runs on the bridge).
Then a rule `equal_after: [{ map: driver }]` treats a value pair as equal when the translation table says so
(`fixtures/flows/rules.yaml`).

## 4. Endings and corrections

```yaml
endings:
  complete:  { when_stage_done: completed }                     # ends when this stage is done
  cancelled: { check: cancellations, time: cancelled_at, from_any_stage: true }
corrections:
  check: corrections
  time: corrected_at
  reopens_for: 7d          # a correction within 7 days of completion reopens the order; totals are recompared
```

An order closes as **Completed** or **Cancelled** only when both systems end the same way. Ending differently
(cancelled in Ascend, delivered in Vertrax) is a problem, and so is timing out.

## 5. Health rules

Problems found per stage and system are given a tier by `health_rules`. The first rule that matches **and** addresses
the problem wins, in the same style as rule sets:

```yaml
health_rules:
  - name: Not created in Vertrax
    when: { stage: created_in_vertrax, target: missing, overdue: true }
    tier: extreme
  - name: Delivered totals differ
    when: { stage: delivered, totals_differ: { within_abs: 0 } }
    tier: extreme
  - name: Vertrax slow
    when: { target_lag_minutes_gte: 60 }
    tier: review
  - name: Stage values differ
    use_rule_set: true          # value differences keep the tier the monitor's rule set gave
```

Conditions: `stage`, `source`/`target` (`done`, `pending`, `missing`, `na`), `overdue`, `out_of_order`,
`ending_differs`, `count_differs`, `totals_differ` (`within_abs`/`within_pct`), `source_lag_minutes_gte`/
`target_lag_minutes_gte`, `unmapped` and `use_rule_set`. Without rules, missing, out-of-order and ended-differently
problems are Extreme. With rules, an unmatched problem is Review. An `expected` rule clears a problem (D-138).

## 6. Order status

| Status | Meaning |
|--------|---------|
| Healthy | On track; values match or differ only as expected. |
| Delayed | A stage is late in one system, nothing missing yet. |
| Diverged | Both progress, but stage values differ. |
| Broken | Missing, out of order, ended differently or timed out. |
| Completed / Cancelled | Ended the same way in both systems. |

Every status change is recorded with its reason (order page → History). A run in which the key map or a needed check
fails changes **no** order: it ends in ERROR ("Flow not evaluated: …"), so a query failure never looks like missing
stages.

## 7. Setting up the monitor

1. **Connections**: Ascend, Vertrax and SmartDrops, each with a read-only user.
2. **Query sets → New**: the key map, `id_translation` and one check per stage, in a source file (Ascend) and a
   target file (Vertrax).
3. **Rule sets → New**: value rules for `compare: true` stages (`map` translations, tolerances).
4. **Flows → New flow**: paste the YAML. The preview draws the stages. Fix any errors.
5. **New monitor**: source Ascend, target Vertrax, bridge SmartDrops, the query set, rule set and flow, every hour.
6. **Run now**, then open the **Flow board**.

Add the reference data monitor too (`examples/reference-data-sync/`): it explains most "Not created in Vertrax"
orders.

## 8. Trying changes safely

Replay the synthetic fixtures on their test clock (`README.md` → *Try flow health locally*) or run
`npx vitest run --project integration test/integration/flows.test.ts`. To add a scenario, add rows to
`fixtures/source/02_flows_ascend_smartdrops.sql` and `fixtures/target/04_flows_vertrax.sql`, then its expected
statuses to `fixtures/flows/expected.json` (`fixtures/flows/README.md`).

**Real table and column names** for Ascend, Vertrax and SmartDrops come only from
`docs/flow-health-schema-notes.md`. Anything marked ❓ there is still an open question, so don't guess it in a flow or
check.
