# Designing monitors

For Project Maintainers. SPEC_MONITORS_AND_RULES §1–3. A **project** is a workspace that holds connections, query
sets and rule sets once. A **monitor** picks one source connection, one target connection, a query set (and which of
its checks) and optionally a rule set, and decides **when** to run: a schedule, after other monitors, or by hand.

```
Project "Fuel migration"
├── Connections   Ascend (Postgres) · Vertrax (SQL Server) · Oracle DW
├── Query sets    transactions · oracle_load
├── Rule sets     transaction-rules
└── Monitors
    ├── Transactions (hourly)      Ascend → Vertrax, transactions, previous hour, transaction-rules
    ├── Transactions (end of day)  Ascend → Vertrax, transactions, every check, daily 23:30
    └── Oracle load check          Ascend → Oracle DW, oracle_load, after "end of day", freshness check
```

## 1. Before the first monitor

1. **Connections** tab → *Add connection*. Give each database a name people recognise ("Vertrax prod"). Connections
   have no source or target role: a monitor decides which side each one is on. Use a read-only database user
   (SPEC §6.2). **Max concurrent queries** (1–3) caps how many DVT queries may run on this database at once,
   across every monitor and every worker. Lower it for a fragile production database.
2. **Query sets** tab → *New query set*. Upload the checks file (`.sql`, SPEC §5) for the source, and a second file
   for the target if its SQL differs. Every save is a new version. *Compare* shows what changed between versions.
3. **Rule sets** tab (optional) → *New rule set*. See `docs/rules.md`. Without a rule set every difference is
   **Review**.

## 2. The monitor wizard

**Monitors** tab → *New monitor*. The six steps are Name, Connections, Checks, Rules, When to run and Review.

| Step | Choose | Tips |
|------|--------|------|
| Connections | Source (the baseline, "source of truth") and target. They must differ. | DVT warns when a query set was written for another engine: SQL dialects differ. |
| Checks | A query set and **All checks** or a list. | *All checks* includes checks added to the query set later; a list does not. A check marked `-- @disabled` is skipped by *All checks* but runs when named. |
| Rules | A rule set, or none. | Several monitors can share a rule set. |
| When to run | Schedule, time window, run after, freshness check, keep matched keys. | See below. |

### Schedules

Manual, daily, twice daily, every N hours or a custom cron (SPEC §7.1), in the **monitor's time zone**. Each monitor
runs on its own schedule, so an hourly and an end-of-day monitor can share connections and checks. **Overlap
protection is per monitor**: a run due while the same monitor is still running is recorded as *Skipped*. A disabled
monitor keeps its history but never runs on schedule.

## 3. Time windows: check only the new data

Write the placeholders in a check's SQL:

```sql
-- @check: orders_in_window
-- @key: order_id
SELECT order_id, customer_id, status, total_amount
FROM orders
WHERE created_at >= {{window_start}} AND created_at < {{window_end}};
```

DVT never pastes values into the SQL. Each placeholder becomes the engine's bind parameter (`$1` Postgres, `?` MySQL
and Snowflake, `@p1` SQL Server, `:p1` Oracle), with a timestamp value (MR §2.4, A6). Postgres gets the time with its
UTC offset, so it is right for `timestamp` and `timestamptz` columns. The other engines get the wall-clock time in the
monitor's time zone (`YYYY-MM-DD HH:mm:ss`), which suits columns that store local time without a zone.

| Window | What a run checks | Example |
|--------|-------------------|---------|
| No window | The SQL as written. Placeholders are not allowed. | Full comparisons. |
| The schedule interval that just ended | The interval between the previous and the current scheduled time; a daily schedule gets the previous calendar day. | Hourly at 10:00 → 09:00–10:00. Daily (any time) → yesterday 00:00–24:00 in the monitor's zone. |
| A rolling period | The last N minutes, ending when the run starts. | 1,440 minutes = the last day. |

**Lag** shifts the window back to allow for late postings: hourly with lag 30 at 10:00 → 08:30–09:30. The wizard shows
an example window for the schedule you picked.

- A column that stores UTC (or any zone other than the monitor's) on a non-Postgres engine: add
  `-- @window_tz: UTC` to that check in that side's file, and the window is bound as UTC wall-clock time for that side
  only. A target file left empty reuses the source file, and with it the source's `@window_tz`.
- Use **half-open ranges** (`>= start AND < end`) so a row on the boundary is checked exactly once.
- A window mode without any placeholder in the selected checks has no effect (warning on save). Placeholders without
  a window mode make those checks fail unless the run gets a custom window or inherits one from an upstream run
  (warning on save).
- **Rerun a range:** *Run now* → *Use a custom window* reruns any period (for example after the target was fixed). The
  result is a new run with that window.
- A manual monitor with *The schedule interval that just ended* has no interval (warning on save): use a rolling
  window, or a custom window on *Run now*.

## 4. Chaining: run after another monitor

**Run after other monitors** lists upstream monitors. When an upstream run finishes, this monitor starts with trigger
*After upstream*:

- **when it passes** (default): the upstream run ended *Passed* or *Passed with exceptions*.
- **when it finishes**: any final status except *Couldn't run*, *Data not ready* and *Skipped*.

A chained run **inherits the upstream run's window** unless this monitor has a window of its own. That is how a
nightly load check covers exactly the day the end-of-day monitor checked. Cycles are refused on save, and a chain is
at most `DVT_MAX_CHAIN_DEPTH` links long (default 5). A monitor can have a schedule *and* upstream links, and overlap
protection still applies to each start.

## 5. Freshness checks: wait until the data is there

Turn on **Wait until the data is ready** and give a query for the source, the target or both. Each query returns
**one row** with either:

- a `ready` column: true once loaded, or
- a `last_loaded_at` timestamp. The data is ready when it is at or after the window end (or the run start, without a
  window).

```sql
SELECT MAX(loaded_at) AS last_loaded_at FROM etl.load_log WHERE pipeline = 'ascend_to_oracle';
```

Freshness queries can use `{{window_start}}`/`{{window_end}}` too, follow the same read-only rules and take a
connection slot. While the data is not ready the run waits, retrying every *Retry every* minutes (default 15). After
*Wait at most* minutes (default 120) it ends as **Data not ready**, shown as an alert on the monitors board. The report
says when the data became ready ("Target data ready at 10:04 CST"). Readers never see freshness SQL.

## 6. Connection slots

Every query DVT sends (checks, freshness queries, *Test connection*) holds one of the connection's slots while it runs.
Queries that find every slot busy wait in order, for up to `DVT_SLOT_WAIT_MINUTES` (default 60). After that, the check
is *Couldn't run* with "connection busy: 3 of 3 slots in use by …". A connection's page shows who holds its slots
right now. A crashed worker's slots free themselves within 2 minutes.

**Design tips**

- Spread heavy monitors in time (end of day at 23:30, the Oracle check chained after it) rather than raising the limit.
- One check runs its source and target queries in parallel, so a monitor uses at most one slot on each side at a time.
- *Test connection* waits at most 10 seconds for a slot.

## 7. Keep matched keys

Off by default. When on, the run keeps the keys of identical rows (up to 100,000) so the **Match report** can offer a
CSV of what matched, as evidence for sign-off. Counts per check and column are always kept.

## 8. Day-to-day

- **Monitors board:** last status, next run and an alert for *Data not ready*. *Run now* on a monitor runs its selected
  checks. *Run now* on a check row in the monitor's page runs that check only.
- **Editing** a monitor changes future runs only. Every run keeps a snapshot of the monitor settings, query set version
  and rule set version it used.
- **Deleting** a monitor is refused while it runs. Its runs stay in the project's run history.
- `npm run dvt:run -- "<project>" ["<monitor>"]` runs a monitor from the command line (the first monitor by default).
