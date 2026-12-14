# Monitors & rules gap analysis

Stage MR0. The current code (branch `rules-demo` at `04bf5ac` = Phase 1 + Phase 2 + Crowley design + the rules/windows demo, D-104…D-108) compared with `SPEC_MONITORS_AND_RULES.md` ("MR §n"). This is the change list for MR1–MR3 (data and execution) and MR5 (UI).

The current model has three assumptions that the spec removes:

1. **A project has exactly one SOURCE and one TARGET connection.** `Connection.role` + `@@unique([projectId, role])`; the `.sql` files live on the connection rows.
2. **The schedule belongs to the project.** `Project.scheduleType/scheduleConfig/cronExpressions/timezone`; pg-boss keys `project/{projectId}/{n}`; overlap guard per project.
3. **Checks belong to the project.** `Check.projectId` + `Check.disabled`; one rule set as `Project.ruleSetYaml` (demo, D-106).

Legend for size: S < ½ day, M ½–1 day, L > 1 day.

## 1. Data model (`prisma/schema.prisma`) → MR1

| Model | Today | MR §11 needs | Size |
|-------|-------|--------------|------|
| `Connection` | `role DbRole`, `label`, `sqlFileName/sqlFileContent/sqlUploadedAt`, `@@unique([projectId, role])` | Drop `role` and the file columns; `name` (from `label`) `@@unique([projectId, name])`; `maxConcurrentQueries Int @default(3)` | M |
| `QuerySet`, `QuerySetVersion` | — (files on `Connection`) | New. "Default" query set per project built from the two connections' files (§11.1 step 2) | M |
| `Check` | `projectId`, `disabled`, `@@unique([projectId, name])` | `querySetId`, `@@unique([querySetId, name])`; `disabled` moves to `Monitor.checkSelection` | S |
| `RuleSet`, `RuleSetVersion` | `Project.ruleSetYaml/ruleSetUpdatedAt/ruleSetUpdatedById` (demo) | New models; demo YAML migrates to a `RuleSet` (see §6 conflict 3) | S |
| `Monitor`, `MonitorLink` | — | New; schedule/timezone move here from `Project` | M |
| `Project` | `scheduleType`, `scheduleConfig`, `cronExpressions`, `timezone`, `ruleSetYaml…` | Remove these (after migration) | S |
| `Run` | `trigger RunTrigger {MANUAL, SCHEDULED}`, `status`, `rawStatus` (P2), `tierStatus`, `ruleSetName` (demo), window in `snapshot.window` (D-108) | `monitorId` (required after migration), `windowStart/windowEnd` columns, `querySetVersion`, `ruleSetVersion`, `upstreamRunId`, `freshnessAttempts`, trigger `CHAINED`; statuses `NEEDS_REVIEW`, `NOT_READY` (see §6 conflicts 1–2) | M |
| `CheckResult` | `tierCounts` (demo) | + `columnStats`, `rowsCompared`, `rowsIdentical`, `matchedKeysRef` (MR4) | S |
| `Defect` | `tier`, `ruleName` (demo), `accepted*` (P2) | + `ruleSetVersion`, `patterns`, `rowKey`, `@@index([checkResultId, tier])` | S |
| `AcceptanceRule` | P2 §5.2 | Converted into rule-set rules (§11.1 step 5); model kept read-only until MR7 removes it | S |
| `ConnectionSlotLease`, `ConnectionSlotWait` | — | New (MR2) | S |
| `AnalystDecision`, `RuleSuggestion` | — | New (MR6; create the tables in MR1 so the migration can write decisions for P2 acceptances, §11.1 step 4) | S |
| `SavedView.definition` | `projectIds`, `filters.includeAccepted` | + optional `monitorIds`, tier filter replacing `includeAccepted` (zod schema in `src/lib/validation/views.ts`) | S |

## 2. Server code that assumes the old model

### 2.1 Repositories (`src/lib/repos/**`)

| File | What assumes the old model | Change | Stage |
|------|----------------------------|--------|-------|
| `repos/projects.ts` | `Role = 'SOURCE' \| 'TARGET'`; `createProject` writes both connections + files + checks + schedule in one go; `updateConnection(projectId, role)`, `uploadSql(projectId, role)`, `setCheckDisabled`; `scheduleInfo`/`listProjects` read the project schedule and `source`/`target` by role; `syncSchedulesSafely(projectId)` | Split into `repos/connections.ts`, `repos/query-sets.ts`, `repos/monitors.ts`; `createProject` = name/description/BU only; list shows monitor count + worst monitor status | MR1 (helpers), MR5 (callers) |
| `repos/rule-set.ts` | One rule set per project on `Project.ruleSetYaml` (D-106) | `repos/rule-sets.ts` over `RuleSet` + versions | MR1 |
| `repos/reports.ts` | Accept/un-accept recompute `effectiveCheckStatus`/`effectiveRunStatus` and demo `tierCounts`; acceptance-rule CRUD | Accept → `AnalystDecision` (`toTier = EXPECTED`) via the tier API; acceptance-rule CRUD redirects to rule sets | MR6 |
| `repos/views.ts` | `includeAccepted`; filters by `projectIds` only | Tier filter, optional monitor filter | MR5 |
| `repos/scope.ts` | Scopes for BU, project, run, check result, comment, view | Add `connectionScope`, `querySetScope`, `ruleSetScope`, `monitorScope`, `suggestionScope` (load by ID → `buId`/`projectId`, CLAUDE.md authz rule 2) | MR1 |
| `projects/dto.ts`, `api-types.ts` | DTOs with `source`/`target` connection and `sqlFile*` | Connection DTO without role; QuerySet, RuleSet, Monitor DTOs | MR1/MR5 |

### 2.2 Runs and jobs

| File | What assumes the old model | Change | Stage |
|------|----------------------------|--------|-------|
| `runs/create-run.ts` | `createRun(projectId)`: per-project advisory lock, pairs files from `connections.find(role)`, `runWindow(project)` | `createRun(monitorId, { checks?, window?, upstreamRunId? })`: lock per monitor, checks from the query set filtered by `checkSelection`, window from the monitor's mode/lag or the custom/upstream window | MR3 |
| `runs/snapshot.ts` | `source: conn('SOURCE')`, `target: conn('TARGET')`, `checksFile` from the connection, `project.timezone` | Snapshot from the monitor: connection names/engines/hosts, query set + version, rule set + version, window | MR3 |
| `runs/execute-run.ts` | Opens `connections.find(role)`; acceptance rules by project; `loadRuleSet(project.ruleSetYaml)`; window from project schedule | Opens the monitor's two connections; every query holds a connection slot (MR2); rule set from `Monitor.ruleSetId` at the snapshotted version; freshness before checks; on finish enqueue downstream monitors | MR2/MR3 |
| `runs/window.ts` | `runWindow(project)` = previous interval of the project schedule (D-108) | Becomes `src/lib/monitors/window.ts` (pure): `NONE`/`PREVIOUS_INTERVAL`/`ROLLING` + `lagMinutes`; reuses `src/lib/windows` | MR3 |
| `runs/check-runner.ts` | Source/target labels by role | Unchanged logic; labels from connection names | MR3 |
| `runs/effective-status.ts` | P2 effective statuses with `ACCEPTED` | A3 statuses from tiers (§6 conflict 1) | MR4 |
| `jobs/schedules.ts` | Keys `project/{projectId}/{n}`, reconcile by project | Keys `monitor/{monitorId}/{n}`; reconcile removes every `project/*` key (§11.1 step 6) | MR3 |
| `jobs/worker.ts`, `jobs/run-now.ts` | Job data `{ projectId }`; "Run now" = project | Job data `{ monitorId, trigger, window?, checks?, upstreamRunId? }`; `POST /api/projects/:id/runs` = run all enabled monitors | MR3 |
| `jobs/maintenance.ts` | Retention by run → project | Unchanged (runs still reach the project through the monitor); stuck-run recovery also releases slot leases | MR2 |
| `demo/seed.ts`, `scripts/seed-demo.mts`, `scripts/run-project.mts` | Create projects with SOURCE/TARGET connections and files; `dvt:run` by project name | Seed connections, query sets, rule sets and monitors (incl. one scheduled monitor with a window and one chained monitor); `dvt:run` by `"project / monitor"` | MR3 |

### 2.3 Pure code

`src/lib/sql-parser` (pairing of source/target files) and `src/lib/compare` do not change; `sql-parser/types.ts` uses `SOURCE`/`TARGET` only as the side of a parse error, which stays. `src/lib/rules` (demo, D-104…D-106) is reused as is in MR4. `src/lib/schedule.ts` and `src/lib/windows` are reused by monitors.

### 2.4 Authorization (`src/lib/authz/permissions.ts`)

New permissions (MR §0.3), added first in MR1: `monitor:read` (= `project:read`), `monitor:create/update/delete`, `connection:create/update/delete`, `querySet:create/update/delete` (and `querySet:read` = `project:update` holders, since Report Readers must not see SQL), `ruleSet:create/update/delete` (= `project:update`), `monitor:run` (= `report:run`), `defect:setTier`, `suggestion:review` (= `defect:accept`). `ruleSet:read` already exists (demo). New audit actions per MR §0.3. The authz matrix test discovers routes from disk, so every new route in §3 needs a case.

## 3. API routes

| Route today | Change |
|-------------|--------|
| `GET/POST /api/projects` | Create without connections/files/schedule; list shows monitors summary |
| `GET/PATCH/DELETE /api/projects/[id]` | PATCH loses `schedule`/`timezone` |
| `PUT /api/projects/[id]/connections/[role]` | **Removed** → `GET/POST /api/projects/:id/connections`, `GET/PUT/DELETE /api/connections/:id`, `GET /api/connections/:id/slots` |
| `POST /api/projects/[id]/connections/[role]/sql` | **Removed** → query sets: `GET/POST /api/projects/:id/query-sets`, `GET/PUT/DELETE /api/query-sets/:id`, `GET /api/query-sets/:id/versions` |
| `PATCH /api/projects/[id]/checks/[checkId]` (disable) | **Removed** → `Monitor.checkSelection` |
| `GET/PUT /api/projects/[id]/rule-set` (demo) | **Removed** → `GET/POST /api/projects/:id/rule-sets`, `GET/PUT/DELETE /api/rule-sets/:id`, versions, `POST /api/rule-sets/validate`, `POST /api/rule-sets/:id/dry-run` |
| `GET/POST /api/projects/[id]/acceptance-rules[/ruleId]` | Kept read-only until MR6, then redirect to rule sets |
| `POST /api/projects/[id]/runs` | "Run all enabled monitors now" |
| `POST /api/connections/test` | Saved connection by `connectionId` instead of `projectId + role`; holds a slot (10 s wait) |
| `GET /api/schedule/preview` | Kept; plus `GET /api/monitors/:id/next-runs` with example windows |
| `POST /api/runs/[runId]/defects/accept|unaccept` | Call the tier API (`defect:setTier`) |
| — | New: `/api/projects/:id/monitors`, `/api/monitors/:id`, `/api/monitors/:id/runs` (GET history, POST run now), `/api/runs/:id/decisions`, `/api/runs/:id/reclassify`, `/api/runs/:id/match-report`, `/api/runs/:id/matched-keys.csv`, `/api/projects/:id/suggestions`, `/api/suggestions/:id/accept|dismiss|snooze` |

Every other route (BUs, members, admin, audit, comments, sign-off, views, directory, health, auth) is unchanged apart from new filters.

## 4. Pages and components → MR5

| Page / component | Today | Change |
|------------------|-------|--------|
| `bu/[slug]/projects/new` (`NewProjectForm.tsx`) | One form: name, source DB + `.sql`, target DB + `.sql`, schedule | Name, description, BU only → lands on the empty workspace with "Add connection" / "New monitor" |
| `bu/[slug]/projects/[id]` (`page.tsx`, `ProjectHeader.tsx`, `DatabaseCards.tsx`, `ChecksTable.tsx`, `AcceptedDifferences.tsx`, `ReadOnlyProject.tsx`, `components/rules/RuleSetEditor.tsx`) | Header with schedule + Run now, two DB cards with files, checks table with toggles, one rule set editor | Workspace tabs (MR §12.2): Monitors · Connections · Query sets · Rule sets · Rule suggestions · Runs; read-only variant for Report Readers |
| — | — | New: monitor wizard (MR §12.3), monitor detail `…/monitors/[monitorId]` (MR §12.4), query set detail, rule set editor page with versions/dry run |
| `bu/[slug]/projects/[id]/runs/[runId]` | Report with demo tiers and window fact | + monitor name, query set/rule set versions, freshness, patterns, Set tier, Match report tab (MR §12.5) |
| `projects/[id]`, `projects/new`, `projects/[id]/runs/[runId]` (Phase 1 redirects) | Redirect to BU URLs | Unchanged |
| `components/ScheduleForm.tsx`, `SqlFilePicker.tsx`, connection form (`lib/connection-form.ts`, `lib/validation/connection.ts`) | Used by the project form | Reused in the monitor wizard / connections tab; connection form gains name + concurrency, loses role |
| `components/ViewEditor.tsx` | "Include accepted defects" | Tier filter + monitor filter |
| `src/i18n/en.ts` | Strings for the project form and DB cards | New strings |

## 5. Tests that encode the old model

Integration: `projects-api`, `runs`, `audit`, `no-secrets`, `authz-matrix`, `cross-engine-variants`, `cross-engine-customers`, `oracle`, `snowflake`, `reports`, `rules`, `windows`, `views` and `helpers.ts` (fixtures create projects with SOURCE/TARGET connections). Unit: `connection-form`, `connections/test/route`, `check-runner`, `authz/can`. E2E: `journeys`, `rules`, `report-1650`, `support.ts`, `design/seed.ts`. Plan: change `test/integration/helpers.ts` and `e2e/support.ts` first to create project → connections → query set → monitor, so most tests change in one place.

## 6. Conflicts with what is already built (also in `docs/decisions.md` D-109…D-114)

1. **Run and check statuses.** MR §11 puts A3 statuses in `RunStatus`/`CheckStatus` (`NEEDS_REVIEW`, `NOT_READY`; `PASS/EXPECTED/REVIEW/EXTREME/ERROR`). The demo kept them separate in `Run.tierStatus` and left `CheckStatus` alone (D-104). → MR1 adopts the spec; `tierStatus` is folded into `status` by the migration and dropped.
2. **Window storage.** MR §11 wants `Run.windowStart/windowEnd`; the demo stores `snapshot.window` (D-108). → Columns added, backfilled from the snapshot.
3. **One rule set per monitor vs two sources of rules.** §11.1 step 5 creates "Migrated acceptance rules" and attaches it to the Default monitor, but the demo projects also have `ruleSetYaml`. → If a project has both, the migrated rule set holds the acceptance rules first, then the demo rules.
4. **Default monitor window.** §11.1 step 3 says window `NONE`, but after D-108 a scheduled project whose checks use `{{window_*}}` takes its window from the schedule. → `PREVIOUS_INTERVAL` when a check uses the placeholders and the project has a schedule, else `NONE`.
5. **Trigger enum.** MR §11 introduces `MonitorTrigger { SCHEDULE CHAINED MANUAL }`. → Keep `RunTrigger` and add `CHAINED`, keeping `SCHEDULED`.
6. **pg-boss key and URLs.** `monitor:{id}:{n}` cannot be a pg-boss key (same as the existing `project/…` decision) → `monitor/{id}/{n}`. MR §12.2 writes `/projects/[id]`; pages live under `/bu/[slug]/projects/[id]` (P2 §8.1).
