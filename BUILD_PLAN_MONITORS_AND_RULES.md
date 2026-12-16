# DVT — Build Plan: Monitors & Deviation Rules

Implements `SPEC_MONITORS_AND_RULES.md` on top of the current codebase (core tool + Phase 2 + Crowley design, branch `design-crowley`). Follow the stages in order; each ends with a checkpoint. Run the checkpoint commands, fix failures, commit (`feat(mr-N): …`). Existing tests (core, Phase 2 including the route authorization test, design) must keep passing at every checkpoint (update them where the spec changes behavior, e.g., statuses).

Rough total: 9–10 working days for one developer with a single Claude Code session (Oracle already exists), or about 5–6 with an agent team.

| Stage | Estimate | Outcome |
|-------|----------|---------|
| MR0 | 0.5 d | Setup, gap check against current code |
| MR1 | 1 d | Permissions, audit events, data model + migration of existing data (dry-run + real) |
| MR2 | 0.5 d | Connection slots (max 3 concurrent queries) + window binds; verify existing Oracle connector |
| MR3 | 1.5 d | Monitor execution: schedules, windows, chaining, freshness |
| MR4 | 1.5 d | Rules engine (layer 1), classification, statuses, match stats |
| MR5 | 2 d | UI: workspace tabs, monitor wizard, rule set editor, report changes |
| MR6 | 1.5 d | Analyst decisions, pattern detector, rule suggestions (layer 2) |
| MR7 | 1 d | Hardening, E2E, docs |

---

## MR0 — Setup
- [x] Push the unpushed commit on `design-crowley`; run the full test suite and fix anything red.
- [x] Merge `design-crowley` into `main` by pull request (it contains Phase 2 and the design work); tag the result. — pushed to `main` directly (fast-forward, user decision), tagged `v0.2.0-phase2-design`.
- [x] Branch `monitors-and-rules` from `main` (merge `rules-demo` first if today's demo slice was built). — branched from `rules-demo`, which already contains `main` and `design-crowley` (D-109).
- [x] Add a section to `CLAUDE.md` pointing to `SPEC_MONITORS_AND_RULES.md` and this plan, with its hard rules: rules engine and pattern detector are pure (no I/O); every query holds a connection slot; window values are always bind parameters; suggestions never auto-apply.
- [x] Write `docs/monitors-gap-analysis.md`: every place in the code that assumes "project has one source and one target connection", project-level schedules, or project-level checks — this is the change list for MR1–MR3.
- [x] Note in `docs/decisions.md` any conflict with how Phase 1 was actually built.

**Checkpoint:** `main` contains Phase 2 and the design; gap analysis committed; all existing tests green.

## MR1 — Data model and migration (spec §11)
- [x] Add the new permissions to the Phase 2 matrix and audit event names (spec §0.3) first, so later stages use them.
- [x] Prisma changes: Connection (name, concurrency, no role/files), QuerySet (+versions), Check → QuerySet, RuleSet (+versions), Monitor, MonitorLink, Run/CheckResult/Defect additions, ConnectionSlotLease/Wait, AnalystDecision, RuleSuggestion; enum changes.
- [x] Migration script `scripts/migrate-to-monitors.mts` (`npm run dvt:migrate-monitors`) with `--dry-run` (prints per-project plan) and real mode (one transaction per project), per §11.1.
- [x] Repository helpers for the new models.
- [x] Unit tests for migration mapping logic.

**Checkpoint:** migration runs on a copy of the current (Phase 2) database: every project has a Default query set and Default monitor; run and defect counts unchanged; Phase 2 acceptances and acceptance rules carried over (spec §11.1); dry-run output reviewed.

## MR2 — Connection slots and Oracle (spec §3, §10)
- [x] `src/lib/connectors/slots.ts`: acquire (FIFO, `SKIP LOCKED`), heartbeat, release in `finally`, lease expiry, wait timeout; used by checks, freshness queries and Test connection. — in `src/lib/runs/connection-slots.ts` + `src/lib/connectors/slot-policy.ts` (D-117); freshness queries use it from MR3.
- [x] Connector layer: placeholder → bind parameter translation per engine (§2.4). — done in the rules demo (D-108).
- [x] Verify the existing Oracle connector against spec §10 (session setup, read-only, string fetch) and add `:p1/:p2` window binds.
- [x] Integration tests: limit 1 / limit 3 concurrency, timeout, crashed lease; Postgres vs Oracle checks.

**Checkpoint:** concurrency tests green across two worker processes; Oracle integration green.

## MR3 — Monitor execution (spec §2)
- [x] pg-boss schedules per monitor (`monitor/{id}/{n}`), boot reconcile, per-monitor overlap → `SKIPPED`.
- [x] Window calculation (`src/lib/windows/`, pure, DST-tested — D-119) and binding.
- [x] Chaining: on run completion, enqueue downstream monitors by condition; inherit window; cycle/depth validation on save.
- [x] Freshness checks with retries → `NOT_READY`.
- [x] Run now with checks subset and custom window; run snapshot (versions, window).
- [x] Monitor validation (§2.6).

**Checkpoint:** demo project with 3 monitors (hourly windowed, end-of-day, chained Oracle) runs on a fast test cron; freshness and chaining integration tests green.

## MR4 — Rules engine and classification (spec §5–7)
- [x] `src/lib/rules/`: YAML parse (zod schema), validation + warnings (shadowing, order), transform library, evaluation (first match), numeric conditions with `decimal.js`.
- [x] Classification hook after `compare()`; per-tier defect capping (Extreme first); `ruleName`, `ruleSetVersion` on defects.
- [x] Tier counts, column stats, matched keys (optional); statuses per A3 with `rawStatus`.
- [x] Dry run and "apply current rules to this run".
- [x] `examples/transaction-rules.yaml` used in integration tests; `fixtures/expected-tiers.json`.

**Checkpoint:** unit tests for every rule feature green; fixture run produces the expected tier counts.

## MR5 — UI (spec §12)
- [x] Tier tokens and status components (DESIGN_SPEC additions in §12.1).
- [x] Project workspace tabs: Monitors board, Connections (used-by, live slots, concurrency), Query sets (versions, diff), Rule sets (CodeMirror YAML editor with live validation, rule preview, dry run, versions), Rule suggestions (placeholder until MR6), Runs.
- [x] Monitor create/edit wizard (5 steps + review) and monitor detail page (Runs, Checks, Settings, Lineage).
- [x] Run report: verdict from tiers, tier filters, rule names, pattern chips, Set tier (single/bulk/same pattern) UI, Match report tab, window/freshness header.
- [x] Contract: new project form (name, description, time zone → empty workspace); project-form routes, repo functions and UI removed; tests build workspaces through the connections → query sets → monitors APIs (D-130). Dropping the old columns waits for MR7.

**Checkpoint:** manual walkthrough of the E2E scenario in the browser; axe checks clean on new pages.

## MR6 — Analyst decisions and suggestions (spec §8–9)
- [x] Decisions API (signed-in user, `defect:setTier` permission, audit events) + recomputation of statuses; Phase 2 "Accept" action calls it.
- [x] Pattern detector (`src/lib/rules/patterns.ts`), stored on Review defects and decisions.
- [x] Suggestion engine job (after runs and decisions): grouping, thresholds, conflicts, bulk-once rule, tolerance proposal, impact preview, target rule sets and position.
- [x] Suggestions tab: accept (edit YAML, choose rule set/position, validation, new version), dismiss (mute until evidence doubles), snooze; optional re-classification with dry-run.

**Checkpoint:** integration test: 5 decisions over 2 runs → suggestion → accept → next run classifies as Expected. ✅ `test/integration/decisions.test.ts`, `e2e/suggestions.spec.ts` (D-132, D-133).

## MR7 — Hardening and docs
- [x] Full E2E (spec §15).
- [x] Update `docs/roles-and-permissions.md` with the new permissions; record in `docs/decisions.md` that acceptance rules were replaced by rule-set rules (D-136).
- [x] Docs: `docs/monitors.md` (how to design monitors, windows, freshness), `docs/rules.md` (YAML reference with examples, transform list, ordering tips), update README.
- [x] Contract migration (D-134; no deployments, so done now): drop `Connection.role`/queries-file columns, `Project` schedule/enabled/`ruleSetYaml`, `Check.disabled` reads in the legacy run path, `syncFromProject`, the legacy `createRun` and `project/*` job handling (D-130), once deployments have run `dvt:migrate-monitors`.
- [x] `npm test && npm run test:integration && npm run lint && npm run build`; Docker build.

**Checkpoint:** all SPEC_MONITORS_AND_RULES §16 acceptance criteria demonstrated. ✅
1. Shared assets, three monitors on different schedules: `e2e/full-journey.spec.ts`, `test/integration/workspace.test.ts`.
2. ≤ N queries per connection across monitors and workers, FIFO: `test/integration/connection-slots.test.ts` (`slot-worker.mts` runs separate processes).
3. Schedules, chaining without cycles, windows with lag and custom reruns, freshness and `NOT_READY`: `test/integration/monitor-runs.test.ts`, `windows.test.ts`, `src/lib/windows/*.test.ts`, `src/lib/monitors/*.test.ts`.
4. Tier and rule name on every difference, statuses per A3: `test/integration/rules.test.ts` (`fixtures/expected-tiers.json`), `src/lib/rules/*.test.ts`, `src/lib/runs/tier-counts.test.ts`.
5. Rule sets edited, validated, versioned, dry-run, shared: `test/integration/rule-sets.test.ts`, `e2e/workspace.spec.ts`.
6. Decisions → suggestions with examples and impact → accepted rules apply next run: `test/integration/decisions.test.ts`, `e2e/suggestions.spec.ts`, `e2e/full-journey.spec.ts`.
7. Tier badges, rule names, patterns, Match report: `e2e/rules.spec.ts`, `e2e/workspace.spec.ts`, `e2e/suggestions.spec.ts`.
8. Oracle read-only with window binds: `test/integration/oracle.test.ts`, `e2e/full-journey.spec.ts` (chained Oracle monitor).
9. Existing projects migrate: no deployments, so the migration was removed (D-134) after MR5's suite demonstrated it.
10. All suites pass (unit, integration, E2E, Phase 1 and 2 included); Docker build.
11. Routes in the authorization matrix (`test/integration/authz-matrix.test.ts`, discovered from the filesystem); audited actions: `test/integration/audit.test.ts` and each feature's integration test.
