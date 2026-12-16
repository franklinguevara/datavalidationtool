# DVT — 24-Hour Build Plan

Work through the phases **in order**. Each phase ends with a checkpoint: run the listed commands, make sure they pass, then commit (`feat(phaseN): …`). Do not start the next phase with a failing checkpoint.

Time boxes assume ~21 hours of build time with ~3 hours of buffer before Wednesday Dec 9.

| Phase | Time box | Outcome |
|-------|----------|---------|
| 0 | 1 h | Project skeleton runs locally |
| 1 | 3 h | Core engine (parser + comparator + crypto) fully unit-tested |
| 2 | 4 h | Connectors (PG, MySQL, MSSQL, Snowflake) + SSH tunnel, tested |
| 3 | 2 h | Run pipeline + scheduler working headless |
| 4 | 5 h | UI: create/edit project, run now, history, report |
| 5 | 2 h | Exports, auth, hardening |
| 6 | 2 h | Docker image, ECS docs, smoke test |
| 7 | buffer | Stretch goal (Oracle) only if everything else is done |

---

## Phase 0 — Skeleton (SPEC §4, §13.2, §13.4)
- [x] `create-next-app` (TypeScript, App Router, Tailwind, ESLint, `src/` dir). Add Prettier, Vitest.
- [x] Init shadcn/ui; add: button, input, label, select, textarea, card, table, badge, dialog, sheet, tabs, radio-group, switch, toast/sonner, collapsible, form.
- [x] Prisma with the schema in SPEC §10; first migration.
- [x] `docker-compose.yml` with `app-db` and the fixture databases (SPEC §13.2). Seed fixtures with intentional differences; write `fixtures/expected.json`.
- [x] `src/lib/env.ts`: zod-validated env (fail fast on missing `DATABASE_URL`, bad `DVT_ENCRYPTION_KEY`).
- [x] `src/lib/logger.ts`: pino with redaction list.
- [x] `GET /api/health`.
- [x] `.env.example`, `README.md` (quick start).

**Checkpoint:** `docker compose up -d` → `npm run dev` → `/api/health` returns ok; `npx prisma migrate dev` clean; `npm run lint` passes.

## Phase 1 — Core engine (SPEC §5, §8.2–8.3, §9.2)
- [x] `src/lib/sql-parser/` — parse, validate, blocked-keyword tokenizer (ignores strings/comments), pairing of source/target files.
- [x] `src/lib/compare/` — normalization, column alignment, keyed, keyless, aggregate single-row, row-count, defect cap. Pure functions.
- [x] `src/lib/crypto.ts` — AES-256-GCM `encrypt`/`decrypt` with `v1:` format.
- [x] `src/lib/schedule.ts` — UI config → cron[]; next N run times by timezone.
- [x] Unit tests for all of the above (SPEC §15 list is the minimum).

**Checkpoint:** `npm test` green; coverage for `lib/compare` and `lib/sql-parser` ≥ 90 % lines.

## Phase 2 — Connectors (SPEC §6)
- [x] `DbConnector` interface + `createConnector`.
- [x] Postgres, MySQL, MSSQL implementations with read-only transaction, timeout, maxRows + truncation detection, value conversion (decimals → string, dates → ISO UTC…).
- [x] Snowflake implementation (SPEC §6.5): `snowflake-sdk`, KEY_PAIR + PAT auth, session setup, `fetchAsString`, streaming with cancel at `maxRows + 1`, driver logging configured. Unit tests with a mocked driver.
- [x] `fixtures/snowflake/setup.sql` for the data team to load target fixture data into a Snowflake scratch schema.
- [x] Oracle: stub that throws "not enabled" unless `DVT_ENABLE_ORACLE=true`.
- [x] `withSshTunnel` using `ssh2`.
- [x] `testConnection` with friendly error mapping (incl. Snowflake errors) and secret sanitizing.
- [x] `POST /api/connections/test`.
- [x] Integration tests (`npm run test:integration`) against compose fixtures, incl. SSH; Snowflake suite auto-skips unless `SNOWFLAKE_TEST_*` env is set.

**Checkpoint:** integration tests green for PG, MySQL (and MSSQL if the profile is up), and SSH tunnel; Snowflake mocked-driver unit tests green. If Snowflake test credentials are available, the PG↔Snowflake suite is green too.

## Phase 3 — Runs & scheduler (SPEC §7, §8.1)
- [x] `src/lib/runs/execute-run.ts` — pipeline per SPEC §8.1, persisting results incrementally, defects via `createMany` batches.
- [x] `src/lib/jobs/` — pg-boss bootstrap, `run-project` worker, schedule sync (`syncProjectSchedules(projectId)`), boot reconcile, stale-run recovery, daily retention cleanup.
- [x] `instrumentation.ts` starts the worker when `DVT_WORKER_ENABLED !== 'false'` and runtime is nodejs.
- [x] Overlap guard → `SKIPPED` run.
- [x] Script `npm run dvt:seed-demo` creating a demo project pointing at fixtures.

**Checkpoint:** seed demo project → trigger run from a script → run in DB matches `fixtures/expected.json` for PG↔PG and PG↔MySQL (and PG↔Snowflake when test credentials are set). Custom cron `*/1 * * * *` produces runs every minute; a long run causes `SKIPPED` entries.

## Phase 4 — UI (SPEC §11, §12)
- [x] API routes from SPEC §12 (zod-validated, secrets masked).
- [x] `/` projects list.
- [x] `/projects/new` — full form: project, two DB cards (engine-specific fields incl. Snowflake, SSH, advanced, `.sql` upload + live parse preview, test connection), schedule with next-runs preview and Snowflake cost note.
- [x] `/projects/[id]` — header actions, two clickable DB cards opening edit sheet, checks table with SQL viewer, runs history with auto-refresh.
- [x] `/projects/[id]/runs/[runId]` — report with summary, per-check details, defect filters + pagination.
- [x] Reuse one `ConnectionForm` component for create and edit.

**Checkpoint:** manual smoke steps 1–3 from SPEC §15 pass in the browser.

## Phase 5 — Exports, auth, hardening (SPEC §9, §11.4)
- [x] CSV (streamed) and JSON exports; print view.
- [x] Basic auth middleware + prod startup guard.
- [x] Upload size limits; error sanitizer; confirm no secret appears in any API response or log (add a test that scans responses for the seeded passwords).
- [x] Empty/loading/error states across pages.

**Checkpoint:** `npm test && npm run test:integration && npm run lint && npm run build` all pass.

## Phase 6 — Docker & AWS (SPEC §13)
- [x] Multi-stage `Dockerfile`, `docker/entrypoint.sh`, `.dockerignore`.
- [x] `infra/ecs-task-definition.json` (placeholders), `docs/deploy-aws.md` (ECR push, RDS, Secrets Manager, ALB, SG rules, Snowflake egress / network policy, scaling note).
- [x] `docs/snowflake-setup.md`: SQL for the data team to create a `TYPE=SERVICE` user with an RSA public key, a read-only role, and a small auto-suspend warehouse for DVT.
- [x] Add `dvt` service to compose using the built image.

**Checkpoint:** `docker build --platform linux/amd64 -t dvt .` succeeds; `docker compose up dvt` → migrations run → `/api/health` ok → smoke step 2 passes against the container.

## Phase 7 — Stretch (only if time remains)
- [x] Oracle connector (thin mode) + test.
- [x] Duplicate project action (D-143): `POST /api/projects/:id/duplicate`, "Duplicate project" in the project menu; `test/integration/project-duplicate.test.ts`, `e2e/workspace.spec.ts`.
