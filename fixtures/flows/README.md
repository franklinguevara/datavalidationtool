# Flow health fixture (SPEC_FLOW_HEALTH §12)

Three synthetic databases, scripted over simulated hours, for `test/integration/flows.test.ts`, `e2e/flows.spec.ts` and the flow demo (`npm run dvt:seed-flow-demo`); how to use them is at the end ("Using these databases"):

| System | Where | Schema |
|--------|-------|--------|
| Ascend-like (source) | `fixture-source-pg` (`dvt_source`) | `flow_ascend` (`fixtures/source/02_flows_ascend_smartdrops.sql`) |
| SmartDrops-like (bridge) | `fixture-source-pg` (`dvt_source`) | `flow_smartdrops` (same file) |
| Vertrax-like (target) | `fixture-target-pg` (`dvt_target`) | `flow_vertrax` (`fixtures/target/04_flows_vertrax.sql`) |

**The table and column names are invented for the test.** They are not the real Ascend, Vertrax or
SmartDrops schemas; those are tracked in `docs/flow-health-schema-notes.md` with their open questions.

Times are hours after 2026-12-01 00:00 UTC. Every check filters on `{{window_end}}`, so a run at fake clock
hour *h* (the monitor run window is [h − 72h, h)) sees only what had happened by then. The test runs the
monitor at hours 1, 12, 26, 52, 54 and 80 and compares every instance with `expected.json`.

| Order | Scenario | What happens |
|-------|----------|--------------|
| K1 | Happy path; driver ids differ but translate (`id_translation`, `map` transform) | Healthy at 1h (value Expected), Completed at 12h. |
| K2 | Not created in Vertrax | No VE id: "Not created in Vertrax" after 45 min → Broken; timed out at 80h. |
| K3 | Dispatch missing in Vertrax | Dispatched in Ascend at 3h only; due in Vertrax by 25:05 → Broken at 26h; timed out at 80h. |
| K4 | Split delivery, matching totals | Two tickets in both (600 + 400) → Completed at 26h. |
| K5 | Split delivery, non-matching totals | Ascend 600 + 400, Vertrax 600 → count Review, totals Extreme; ended in both → closed Broken at 26h. |
| K6 | Re-dispatch | Re-dispatched at 30h: delivery due 78h, not 51h → Healthy at 52h; Completed at 54h. |
| K7 | Cancelled in one system only | Ascend cancels at 5h; Vertrax never → missing ending after 1h → Broken; timed out at 80h. |
| K8 | Correction after completion | Completed at 11h; Vertrax return line (−50) and correction at 30h → reopened at 52h, totals 800 vs 750 → closed Broken. |
| K9 | Placeholder driver id | Vertrax driver `UNKNOWN` → rule set Extreme → Diverged; delivery missing in both at 54h (Review, Diverged stays); timed out at 80h. |
| K10 | Clean: single delivery | Created at 30h; same values and on time in both → Completed at 52h. |
| K11 | Clean: completes late in the run | Delivered at 53h, completed at 54.8h → Healthy at 52h and 54h, Completed at 80h. |
| K12 | Clean: in progress | Created 50h, dispatched 51h, delivery due by 99h → Healthy through 80h (the one open order at 80h). |
| K13 | Clean: dispatched after a run | Created 53h, dispatched 60h, delivered 75h → Healthy at 54h, Completed at 80h. |
| K14 | Clean: split delivery, matching | Two tickets (500 + 300) in both → Healthy at 26h, Completed at 52h. |
| K15 | Clean: `worked_in_vertrax = true` | Same as K10 but with the attribute set (for the attribute filter) → Completed at 52h. |
| K16 | Clean: single delivery | Created 45h → Completed at 52h. |
| K17 | Fixed between runs (triage checkpoint) | Created 40h and dispatched 42h in both, but SmartDrops gets the Vertrax order ID only at 53.5h: "Not created in Vertrax" → Broken (Extreme) at 52h, triage opens; Healthy at 54h (*Ready to resolve*); delivered and completed at 60–61h → Completed at 80h. |
| `V-ORPHAN` | Unmapped Vertrax row | A delivery whose VE id has no key map entry: one unmapped row while it is in the look-back window (12h–54h). At 52h K17's delivery has no VE id yet either, so that run reports 3 unmapped rows. |

Every order also has a synthetic `region` in `flow_smartdrops.orders` (Alaska, Darwin, Puerto Rico, West Coast), selected by the key map for the Triage filters and per-region readiness (`by: [region]`). The regions are invented test labels.

## Using these databases

Local only. These are throwaway test containers with test passwords; never point them at, or copy them into, a
real environment.

### 1. Start them

```bash
docker compose up -d fixture-source-pg fixture-target-pg
```

On a **fresh** volume, Postgres runs the `fixtures/source/*.sql` and `fixtures/target/*.sql` init scripts, so the
flow schemas are created automatically. Init scripts run only the first time a volume is created: if the
containers existed before these files were added, load them by hand (step 5) or recreate the volumes.

### 2. Connection details

| Plays the part of | Host (from your machine) | Port | Database | Schema(s) | Read-only user | Password |
|---|---|---|---|---|---|---|
| Ascend (system of record) | `localhost` | 5434 | `dvt_source` | `flow_ascend` | `dvt_reader` | `src-Reader-pw-7f3a` |
| SmartDrops (bridge, key map) | `localhost` | 5434 | `dvt_source` | `flow_smartdrops` | `dvt_reader` | `src-Reader-pw-7f3a` |
| Vertrax parallel tenant | `localhost` | 5435 | `dvt_target` | `flow_vertrax` | `dvt_reader` | `tgt-Reader-pw-91c2` |

From inside the compose network (DVT running in Docker) use hosts `fixture-source-pg` / `fixture-target-pg`, port
5432. The admin user (for loading data only) is `fixture_admin` / `fixture_admin_pw`. DVT only ever uses
`dvt_reader`, which has `SELECT` on these schemas and nothing else.

Ascend and SmartDrops share one container on purpose; in DVT they are still **two connections**, as they
would be in production.

### 3. Look at the data

With `psql` installed locally:

```bash
# Ascend-like and SmartDrops-like
PGPASSWORD=src-Reader-pw-7f3a psql -h localhost -p 5434 -U dvt_reader dvt_source
#   \dt flow_ascend.*        \dt flow_smartdrops.*
#   SELECT * FROM flow_smartdrops.orders ORDER BY smartdrops_order_id;   -- the key map: K1…K9
# Vertrax-like
PGPASSWORD=tgt-Reader-pw-91c2 psql -h localhost -p 5435 -U dvt_reader dvt_target
#   SELECT * FROM flow_vertrax.deliveries ORDER BY ve_order_id, delivery_ticket;
```

Without `psql`, use the one inside the containers:

```bash
docker exec -it -e PGPASSWORD=src-Reader-pw-7f3a dvt-fixture-source-pg-1 psql -h localhost -U dvt_reader dvt_source
docker exec -it -e PGPASSWORD=tgt-Reader-pw-91c2 dvt-fixture-target-pg-1 psql -h localhost -U dvt_reader dvt_target
```

Any SQL client (DBeaver, pgAdmin, DataGrip) works too, with the details in step 2.

Tables (all invented):

| Schema | Tables |
|---|---|
| `flow_ascend` | `orders`, `dispatch_assignments`, `deliveries`, `completions`, `cancellations`, `corrections` (keyed by `ascend_order_no`) |
| `flow_vertrax` | the same six tables, keyed by `ve_order_id` |
| `flow_smartdrops` | `orders` (the key map: `smartdrops_order_id`, `ascend_order_no`, `ve_order_id`, `created_at`, `worked_in_vertrax`) and `id_translation` (`map_name`, `ascend_value`, `ve_value`) |

`public.flow_h(n)` turns "hour n" into a timestamp (`2026-12-01 00:00` + n hours); the data are written with it.

### 4. See them in DVT (the flow demo)

```bash
npm run dvt:seed-flow-demo            # creates the project and replays the fake clock to 54 h
npm run dvt:seed-flow-demo -- --all   # replays to 80 h (every order ends or times out)
npm run dvt:seed-flow-demo -- --fresh # deletes the demo project (audited) and starts over
```

It creates **Demo: parallel environment (fuel orders, synthetic)** in the default business unit, with the three
connections above, the query set (`ascend_checks.sql` / `vertrax_checks.sql`), the rule set (`rules.yaml`), the
`fuel_order` flow (`flow.yaml`) and a manual monitor **Fuel orders (flow)**. Then open the project: the
**Flow board** shows the KPIs, stage funnel, 30-day trend and the work list; choose an order (K2, K5, K9…) for its
timeline and history. At 54 h, K2, K3 and K7 are open and Broken, K9 is Diverged, K11–K13 and K17 are open and Healthy (K17 with its triage item ready to resolve), and the rest are closed (K10, K14–K16 Completed with matching values).

The monitor is manual because the data sit on a fake clock (1–4 Dec 2026): a normal Run now looks back 72 h from
the real time and finds nothing. To run it by hand at a fake time, use **Run now → custom window** with the
window **ending** at the hour you want (e.g. end `2026-12-02 02:00 UTC` = hour 26); a flow monitor always looks
back `track_for` (72 h) from that end.

### 4b. Live demo: new orders arriving

```bash
npm run dvt:demo-live                                  # one tick: clock +2 h, 4 new orders (3 clean, 1 problem), run the monitor
npm run dvt:demo-live -- --every 60                    # a tick every 60 s until Ctrl+C (stops after the current tick)
npm run dvt:demo-live -- --orders 6 --problems 2 --hours 1
npm run dvt:demo-live -- --scenario notInVertrax --orders 1   # clean, notInVertrax, totalsDiffer, placeholderDriver, vertraxSlow
npm run dvt:demo-live -- --no-run                      # add orders only; then Run now → custom window ending at the printed time
npm run dvt:demo-live -- --reset                       # remove every live order from the fixtures
```

Each tick moves the demo clock on from the monitor's last run (54 h after the seed), writes new orders `L1001`,
`L1002`… into the three fixture databases with the **fixture admin** user (`AL…` in `flow_ascend`, `L…` in
`flow_smartdrops`, `VL…` in `flow_vertrax`; the fixture's own K/A/V rows are never touched) and runs the flow monitor
at the new time. Refresh the flow board to see them. Each order is written with its whole life ahead (dispatch +1 h,
delivery +4 h, completion +4.5 h); because every check filters on the run window, later ticks show it moving through
the stages, and a clean order is Completed about two ticks later. Problem orders take turns: never created in Vertrax
(Broken after 45 min), 100 gal less delivered in Vertrax (Broken at delivery), Vertrax driver `UNKNOWN` (Diverged),
Vertrax dispatch 90 min late (Delayed). The original orders also move on as the clock passes their later rows.

The script writes only to these local synthetic containers; DVT itself still reads them as `dvt_reader`. Live orders
change what the fixture tests see, so afterwards run `npm run dvt:seed-flow-demo -- --fresh` (it also removes live
orders and rebuilds the demo at 54 h) or `npm run dvt:demo-live -- --reset`. `flows.test.ts` refuses to run while
live orders are present. Other databases: `DVT_FIXTURE_SOURCE_ADMIN_URL`, `DVT_FIXTURE_TARGET_ADMIN_URL`.

### 5. Build it yourself in the UI (what a user would do)

1. **New project** → *Parallel environment*.
2. **Connections**: add the three rows of the table in step 2 (Postgres, SSL off).
3. **Query sets**: upload `fixtures/flows/ascend_checks.sql` as the source file and `vertrax_checks.sql` as
   the target file.
4. **Rule sets**: new rule set, paste `fixtures/flows/rules.yaml`.
5. **Flows**: new flow with id `fuel_order`, then paste `fixtures/flows/flow.yaml` in the editor and save.
6. **New monitor**: source = Ascend-like, target = Vertrax-like, **bridge** = SmartDrops-like, the query set,
   the rule set and the flow; schedule *Manual*.
7. Run it with custom windows ending at hours 1, 12, 26, 52, 54 (and 80) after 2026-12-01 00:00 UTC, in that
   order, and compare each order with `expected.json`.

### 6. Reload or change the data

```bash
# Re-create the flow schemas in the running containers (drops and reloads only these schemas):
docker exec -i dvt-fixture-source-pg-1 psql -U fixture_admin dvt_source -c 'DROP SCHEMA IF EXISTS flow_ascend, flow_smartdrops CASCADE; DROP FUNCTION IF EXISTS public.flow_h(numeric);'
docker exec -i dvt-fixture-source-pg-1 psql -U fixture_admin dvt_source < fixtures/source/02_flows_ascend_smartdrops.sql
docker exec -i dvt-fixture-target-pg-1 psql -U fixture_admin dvt_target -c 'DROP SCHEMA IF EXISTS flow_vertrax CASCADE; DROP FUNCTION IF EXISTS public.flow_h(numeric);'
docker exec -i dvt-fixture-target-pg-1 psql -U fixture_admin dvt_target < fixtures/target/04_flows_vertrax.sql
# Or start every fixture database from scratch (all fixture data, not only flows):
docker compose rm -sfv fixture-source-pg fixture-target-pg && docker compose up -d fixture-source-pg fixture-target-pg
```

To add a scenario: add rows to the SQL files with `flow_h(<hour>)` times (an order in `flow_smartdrops.orders`,
its rows in `flow_ascend.*` and/or `flow_vertrax.*`), reload as above, add the expected status after each run to
`expected.json`, and run `npx vitest run --project integration test/integration/flows.test.ts`. After a data
change, `npm run dvt:seed-flow-demo -- --fresh` rebuilds the demo.

### 7. Moving to the real systems

Nothing here carries over as-is: the real Ascend, Vertrax and SmartDrops tables and columns are still open
questions (`docs/flow-health-schema-notes.md`). Once they are answered, only the two checks files (and the
column names the flow YAML names) change; the flow, rules and monitor set-up stay the same.
