# Reference data sync monitor (example)

The recommended second monitor for the Ascend → Vertrax parallel run (`SPEC_FLOW_HEALTH.md` §10). Orders can only be
created in Vertrax once their customer, delivery location and equipment have synced, and reference data syncs
every 15–30 minutes (C9). This monitor checks every hour that what Ascend has, Vertrax has processed:

| Difference | Tier | Why |
|------------|------|-----|
| In Ascend, not translated yet, created **under 60 minutes** before the window end | Expected | Still inside the sync window |
| In Ascend, not translated after **60 minutes** | Extreme | Orders for it will fail to reach Vertrax |
| Translated, but not in Ascend | Review | Deleted in Ascend, or created after the window end |
| One Ascend ID translated twice | Extreme | Orders could land on the wrong Vertrax record |

It is a regular monitor (no flow), so it needs nothing beyond monitors and rule sets.

> **Not ready to run.** Only `ARStandardAcct` (`StandardAcctID`, `StandardAcctNo`) and `ARShipTo` (`StandardAcctID`)
> are documented. Every `TODO_Q-…` identifier stands for an open question in
> [`docs/flow-health-schema-notes.md`](../../docs/flow-health-schema-notes.md): Q-R1–Q-R4 (creation times, ship-to
> ID, equipment table, which Ascend ID is translated), Q-S7 (the translation table), Q-A0/Q-S0 (engines) and Q-X1
> (time zones). Replace them once answered. Nothing here is a guess at a real column name.

## Files

| File | Use it as |
|------|-----------|
| `ascend_checks.sql` | Query set **source** file (Ascend, written for SQL Server) |
| `smartdrops_checks.sql` | Query set **target** file (the SmartDrops translation table) |
| `rules.yaml` | Rule set |

Each check returns one row per entity keyed by `ascend_id`. The Ascend side also returns `sync_age`
(`within_60m` or `overdue`, computed against `{{window_end}}`). `@ignore: sync_age` keeps it out of the comparison,
but it stays on a missing row, and the first rule tests it (`columns` + `source_matches` on a missing row,
[`docs/rules.md`](../../docs/rules.md) §3, D-142).

If Vertrax itself stores the Ascend ID on these records (Q-V2), point the target file at Vertrax instead. The check
names and the rule set stay the same.

## Set it up

1. In the parallel environment project, add the **Ascend** and **SmartDrops** connections (read-only users), if the
   flow monitor does not already have them.
2. **Query sets → New**: name *Reference data sync*, source file `ascend_checks.sql`, target file
   `smartdrops_checks.sql`.
3. **Rule sets → New**: paste `rules.yaml`.
4. **New monitor**: *Customers, locations and equipment*, source Ascend, target SmartDrops, the query set and rule
   set above, schedule **every hour**, time window *The schedule interval that just ended* with lag 0 (so
   `{{window_end}}` is the top of the hour).
5. Run it once with **Run now** and check the results. Every row should be Match or Expected, apart from real
   sync gaps.

An Extreme difference here usually explains Broken orders on the flow board ("Not created in Vertrax"). Set the
triage cause to *reference-data timing* for those orders.
