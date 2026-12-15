# Flow health fixture (SPEC_FLOW_HEALTH §12)

Three synthetic databases, scripted over simulated hours, for `test/integration/flows.test.ts`:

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
| `V-ORPHAN` | Unmapped Vertrax row | A delivery whose VE id has no key map entry: one unmapped row while it is in the look-back window (12h–54h). |
