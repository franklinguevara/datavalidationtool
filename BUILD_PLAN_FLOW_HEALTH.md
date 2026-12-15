# DVT — Build Plan: Parallel Environment & Flow Health

Implements `SPEC_FLOW_HEALTH.md`. **Starts after `BUILD_PLAN_MONITORS_AND_RULES.md` is complete** (flows run inside monitors and reuse rule sets, windows and connection slots). Each stage ends with a checkpoint: run it, fix failures, commit (`feat(fh-N): …`). All earlier test suites must keep passing.

Rough total: 8–10 working days with a single Claude Code session, about 5 with an agent team.

| Stage | Estimate | Outcome |
|-------|----------|---------|
| FH0 | 0.5 d | Setup, schema check of the three real systems |
| FH1 | 1 d | Project type, data model, flow YAML parser and validation |
| FH2 | 2 d | Flow engine (pure): key map, stage states, timing, endings, statuses |
| FH3 | 1.5 d | Flow monitor integration: bridge connection, key-mapped comparison, persistence, run stats |
| FH4 | 2 d | UI: flows editor, flow board, order timeline |
| FH5 | 1.5 d | Triage, business calendar, readiness + export |
| FH6 | 1 d | Fixtures with a fake clock, E2E, docs, hardening |

## FH0 — Setup
- [x] Branch `flow-health` from `main` (with monitors and rules merged). *Note: `main` had MR0–MR2 only when the branch was made; MR3–MR7 are not built yet.*
- [x] Add a "Flow health" section to `CLAUDE.md`: engine in `src/lib/flows/` is pure and clock-injected (never `Date.now()` inside); every instance change writes a transition; flows never auto-close without a reason.
- [x] Write `docs/flow-health-schema-notes.md`: for Ascend, the Vertrax parallel tenant and SmartDrops, the tables/columns that provide each stage in `examples/fuel-order-flow.yaml` (order, VE order ID store, translation table, dispatch, delivery, completion, invoice, cancellation, correction). Mark anything not found as an open question. **Ask before guessing column names.**

**Checkpoint:** schema notes reviewed by the user; open questions listed. *(Open questions listed; waiting for the user's review and answers.)*

## FH1 — Model and YAML (spec §2, §5)
- [x] `Project.type`, `Monitor.bridgeConnectionId`, `Monitor.flowDefinitionId`; FlowDefinition (+versions), FlowInstance, FlowStageEvent, FlowTransition, FlowTriage, FlowRunStat, BusinessCalendar. Additive migration.
- [x] Permissions and audit events (spec §8) added to the Phase 2 matrix (plus `project:changeType`, System Admin).
- [x] `src/lib/flows/schema.ts` (zod) + `parse.ts` + `validate.ts` with every error/warning in spec §2.6; unit tests.

**Checkpoint:** example flow parses; validation tests green; route authorization test green. ✅ `src/lib/flows/parse.test.ts` (D-137); FH1 adds no routes.

## FH2 — Flow engine (spec §4), pure, test-first
- [x] Key mapping (incl. unmapped rows), stage state per system, overdue/out-of-order/lag at an injected clock time.
- [x] `many` stages (lines, totals), `repeatable` stages, `applies_to`, `from_key_map`, disabled stages.
- [x] Endings, ending differs, corrections reopen, timeout → Broken.
- [x] Health rules (first match) and status precedence; transition generation.

**Checkpoint:** ≥ 95 % line coverage in `src/lib/flows/`; every scenario in spec §12 has a unit test. ✅ 99 % lines (`engine.test.ts`, `parse.test.ts`; D-138). Business-day due dates are tested with FH5 (§6.1).

## FH3 — Flow monitor integration (spec §2.3, §3, §4.1)
- [x] Monitor wizard accepts a bridge connection and a flow definition; validation that stage checks exist.
- [x] Run pipeline: key map first (look-back window = `track_for`), stage checks with slots, IDs replaced by flow key before `compare()`, rule sets applied.
- [x] `map` transform for the translation table (`id_translation` check on bridge, cached per run).
- [x] Persist instances, stage events, transitions, run stats; idempotent re-evaluation.

**Checkpoint:** fixture run hour by hour (fake clock) produces `fixtures/flows/expected.json`; a 3,000-instance synthetic run finishes in < 5 minutes. ✅ `test/integration/flows.test.ts` (6 runs at 1h–80h match; 3,000 instances twice ≈ 13 s; D-139).

## FH4 — UI (spec §7)
- [x] Project type at creation; tabs per type.
- [x] Flows tab: YAML editor with live validation, stage preview diagram, versions.
- [x] Flow board: KPI strip, per-stage funnel (Ascend vs Vertrax), work list with filters and search, 30-day trend.
- [x] Order page: two-lane timeline, stage detail table, history, triage panel.

**Checkpoint:** manual walkthrough on fixtures; axe clean; Report Reader sees read-only views. ✅ `e2e/flows.spec.ts` (6 tests: project type, flow editor, fake-clock replay, board, order page, Report Reader; axe on every screen) and `test/integration/flows.test.ts` (board, order page, type change) pass; screenshots reviewed (D-140).

## FH5 — Triage and readiness (spec §6)
- [x] Triage records on Broken/Diverged, one-business-day due dates from the business calendar, overdue counts, bulk assign, Accepted → analyst decision (MR §8).
- [x] Readiness config, evaluation per region, panel, PDF/CSV export (audited).

**Checkpoint:** E2E: broken order → triage assigned → fixed → next run Healthy → readiness passes. ✅ `e2e/flows.spec.ts` (K17 breaks at 52h, is assigned and marked Fix in progress, the 54h run shows it Healthy, it is resolved and the Darwin region passes while the project is not ready; axe on Triage, order and Readiness; Report Reader read-only) and `test/integration/flows.test.ts` (due dates, holidays, reopen, accept → decisions, bulk by region, exports; D-141).

## FH6 — Hardening and docs
- [ ] Recommended reference-data sync monitor (spec §10) as an example in `examples/` with its rule set.
- [ ] `docs/flows.md`: writing a flow YAML, key maps, stage keys, health rules, worked fuel-order example; `docs/parallel-environment.md` for operators.
- [ ] Full test suites, build, Docker image.

**Checkpoint:** all `SPEC_FLOW_HEALTH.md` §13 acceptance criteria demonstrated.
