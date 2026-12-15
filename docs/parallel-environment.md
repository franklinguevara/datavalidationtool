# Running a parallel environment

For the people who run the Ascend → Vertrax parallel run day to day: team leads, analysts and the go/no-go group.
Setting up flows is in [`flows.md`](flows.md); roles in [`roles-and-permissions.md`](roles-and-permissions.md).

## What DVT does every hour

1. The **flow monitor** reads the key map (SmartDrops) and each stage from Ascend and Vertrax for the last
   `track_for` (72 h), and works out every order's status: Healthy, Delayed, Diverged, Broken, Completed or Cancelled.
2. An order that turns **Broken** or **Diverged** gets a **triage item**, due one business day later.
3. The **reference data monitor** checks that new customers, locations and equipment reached Vertrax within 60 minutes
   ([`examples/reference-data-sync/`](../examples/reference-data-sync/)).
4. **Readiness** recalculates whenever someone opens it: are we ready to go live, overall and per region?

DVT only reads. It never changes Ascend, Vertrax or SmartDrops.

## The screens

| Tab | Use it to |
|-----|-----------|
| **Flow board** | See today at a glance: KPIs (Healthy, Delayed, Diverged, Broken open, completed in 24 h, overdue triage), where orders get stuck per stage in each system, the 30-day trend, and the work list. Choose a KPI or a red bar to filter. |
| **Order page** | Everything about one order: both systems' IDs, open problems, a two-lane timeline, each stage's time per system, value differences (linked to the run report) and the full history with reasons. |
| **Triage** | Work the list: who owns what, why it broke, what's overdue. |
| **Readiness** | Go-live evidence: criteria pass or fail, per region, with trends and the orders that block. |
| **Flows** | The flow definitions (read-only unless you can edit flows). |

## Daily triage routine

1. Open **Triage** (*Open items* is the default view). Sort out anything **Overdue** first; the board's *Overdue
   triage* KPI links here too.
2. **Assign** an owner and set the **cause**: mapping, configuration, integration, reference-data timing, source
   data or other. For many orders at once, filter (for example *region* = Alaska, or a rule) and use *Change every
   open item in this list*. DVT shows how many items will change and asks you to confirm.
3. Move the status to **Investigating** or **Fix in progress** as work goes on. Notes are visible to everyone who
   can see the order, so never put passwords or personal data in them.
4. When the next run shows the order **Healthy** (or Completed/Cancelled), the item shows **Ready to resolve**.
   Set it to **Resolved**. DVT does not resolve items on its own.
5. If a difference is real but accepted, for example a known Vertrax behaviour, choose **Accept the problems** and
   give a reason. Later runs keep those problems accepted, and the order's value differences are recorded as Expected
   analyst decisions, which feed rule suggestions.

A resolved or accepted item reopens, with a new due date, when a later run finds the order in trouble again.
Everything above is in the audit log.

**Due dates** are one business day: the same time on the next workday. Problems found on a weekend or holiday count
from the start of the next workday. Set workdays, holidays and the time zone in **Settings → Triage settings**; the
same place switches on triage for Delayed orders. Changes apply to new items.

## Go/no-go evidence

**Readiness** compares the last *n* days with the criteria in its YAML (at the bottom of the tab):

```yaml
readiness:
  window_days: 7
  criteria:
    - broken_open: 0              # open Broken orders, at most
    - extreme_open: 0             # open orders with an Extreme problem
    - review_overdue: 0           # overdue triage items
    - completed_rate_pct: { gte: 98 }   # completed or cancelled, of orders that ended in the window
  by: [region]                    # also judge each region (a key map attribute)
```

Other counts: `diverged_open`, `delayed_open`. The project is **Ready** only when every group passes. A group with no
ended orders has no completion rate, so it does not pass ("no evidence"). Each row links the orders that block it.

**Export CSV** or **Export PDF** for the meeting. Exports are recorded in the audit log, with what they showed.

## Who can do what

| | Report Reader (assigned) | Maintainer, Admin, Owner | System Admin |
|---|---|---|---|
| See board, orders, triage, readiness | ✓ | ✓ | ✓ |
| Export readiness | ✓ | ✓ | ✓ |
| Change triage, bulk changes | | ✓ | ✓ |
| Edit flows, readiness criteria, triage settings | | ✓ | ✓ |
| Change the project type | | | ✓ |

## Data kept

Order IDs, stage times, statuses, the history and triage notes are kept for `DVT_FLOW_RETENTION_DAYS` (default 365)
after an order closes, never while its triage item is open. Set it to the length of the parallel run plus 90 days.
Each daily clean-up writes a `flowInstance.purged` audit event per project, with the count and the order keys. Run
reports follow `DVT_RUN_RETENTION_DAYS` (90), and after that the order history keeps its reasons but loses the link to
the run. See [`data-handling.md`](data-handling.md).

## When something looks wrong

| You see | Likely cause | Do |
|---------|--------------|----|
| A run is **ERROR** "Flow not evaluated: …" | A query failed or a column the flow names is missing | No order changed. Open the run to see which check failed, and fix the connection or SQL. |
| Many orders **Broken** "Not created in Vertrax" | Reference data not synced, or the create-order integration is down | Check the reference data monitor; set the cause to *reference-data timing* or *integration*. |
| **Unmapped rows** on the board | Stage rows whose ID is not in the key map | Usually test orders or orders older than the window; investigate if they grow. |
| A flow change seems ignored | Flows are evaluated by the monitor's next run | Wait for the next hourly run, or use **Run now**. Closed orders are not re-evaluated unless a correction reopens them. |
| No Flow board on a project | It's a *Migration validation* project | A System Admin switches it in **Settings → Project type**. |

**Before go-live with real systems**, the table and column names in
[`flow-health-schema-notes.md`](flow-health-schema-notes.md) must be confirmed. Its open questions (Q-S, Q-A, Q-V,
Q-R) are the remaining blockers.
