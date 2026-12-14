# CLAUDE.md — Data Validation Tool (DVT)

You are building **DVT**, an internal tool that validates data after a database migration by running paired SQL checks against a source and a target database, comparing the results, and reporting every mismatch.

## Source of truth
- `SPEC.md` — what to build. Section numbers (e.g., "SPEC §8.2") are referenced everywhere.
- `BUILD_PLAN.md` — the order to build it in, with a checkpoint per phase.
- `examples/` — sample checks files showing the `.sql` format (SPEC §5).
- **Phase 2 (branch `phase-2`):** `SPEC_PHASE2.md` ("P2 §n") extends SPEC.md and **wins where they differ**. `BUILD_PLAN_PHASE2.md` gives the stages (P2.0–P2.9), `docs/phase2-gap-analysis.md` maps every Phase 1 route/page to its Phase 2 permission.

- **Monitors & rules (branch `monitors-and-rules`):** `SPEC_MONITORS_AND_RULES.md` ("MR §n") extends SPEC.md and SPEC_PHASE2.md and **wins where they differ**. `BUILD_PLAN_MONITORS_AND_RULES.md` gives the stages (MR0–MR7); `docs/monitors-gap-analysis.md` is the change list from the current code.
- **Flow health (branch `flow-health`):** `SPEC_FLOW_HEALTH.md` ("FH §n") extends all of the above and **wins where they differ**. `BUILD_PLAN_FLOW_HEALTH.md` gives the stages (FH0–FH6); `docs/flow-health-schema-notes.md` maps each flow stage to real tables in Ascend, the Vertrax parallel tenant and SmartDrops. Example flow: `examples/fuel-order-flow.yaml`.

If SPEC and this file disagree, SPEC wins. If SPEC is ambiguous, pick the simplest option that satisfies the acceptance criteria (SPEC §16), note the decision in `docs/decisions.md`, and keep going — do not stop to ask unless the choice would be hard to undo.

## How to work
1. Read `SPEC.md` fully once, then follow `BUILD_PLAN.md` phase by phase.
2. Tick checkboxes in `BUILD_PLAN.md` as you complete items.
3. At the end of each phase run the checkpoint commands. Fix failures before moving on. Commit per phase.
4. Build the pure logic (parser, comparator, crypto, schedule) **test-first** — it is the heart of the tool and the easiest place for silent bugs.
5. Prefer fewer, well-tested features over many half-done ones. Stretch goals (Phase 7) only after everything else passes.

## Hard rules
- **Never write to the source or target databases.** Only SELECT/WITH, inside read-only transactions where the engine supports it (SPEC §6.2).
- **Never expose secrets**: not in API responses, logs, error messages, run snapshots or exports (SPEC §9).
- Numeric values from validated databases are compared as decimals (strings + `decimal.js`), never as JS floats. For Snowflake this means `fetchAsString` for numbers (SPEC §6.5).
- Snowflake auth is key pair or programmatic access token only — no password option (SPEC §6.5).
- Every connector and SSH tunnel is closed in a `finally` block.
- One failing check must not abort a run; one failing run must not crash the worker.
- Keep `src/lib/compare` and `src/lib/sql-parser` free of I/O and framework imports.
- Check the installed version's docs for Next.js, Prisma, pg-boss and Better Auth APIs — these change between majors.

## Authorization hard rules (Phase 2 — the critical path)
- **Every route handler, page and server action goes through `src/lib/authz`** (`getActor` → `requirePermission`). Hiding a button is never the check.
- **Resolve the BU and project from the database, never from the client.** Load the run/check result/defect/comment/view/rule/project by ID, read its `buId`/`projectId`, then check. A `buId` in a body is only a *target* to verify against the actor's memberships.
- **404 for anything outside the actor's reach**; 403 only when they can see it but not do it.
- Code checks **permissions** (`report:run`), never role names. The matrix in `src/lib/authz/permissions.ts` is the single source of truth (P2 §1.3).
- Prisma is imported only in `src/lib/repos/**`, `src/lib/jobs/**` and worker/CLI code (ESLint enforced); list queries use actor-scoped repo helpers.
- **No stage is done until the authorization matrix test covers its routes** (`test/integration/authz-matrix.test.ts`, routes discovered from the filesystem).
- Every audited action (P2 §6) writes its `AuditEvent` in the same transaction as the change; audit details never contain secrets.
- The test-only auth bypass works only with `NODE_ENV=test` **and** `DVT_TEST_AUTH=true`; the app refuses to boot otherwise if `DVT_TEST_AUTH` is set.
- Match Entra users by `oid` + `tid`, never by email.

## Monitors & rules hard rules
- **The rules engine (`src/lib/rules`) and the pattern detector (`src/lib/rules/patterns.ts`) are pure**: no I/O, no framework or Prisma imports, like `compare` and `sql-parser`.
- **Every query DVT sends to a validated database holds a connection slot** (checks, freshness queries, Test connection), released in a `finally` block (MR §3).
- **Window values are always bind parameters** (`{{window_start}}`/`{{window_end}}` → the engine's bind syntax), never string substitution into SQL (MR A6).
- **Rule suggestions never auto-apply**: a person accepts each one, and accepting writes a new rule set version (MR §9).
- A project is a workspace: connections have no source/target role; schedules, overlap protection and windows belong to the **monitor**; checks belong to a **query set**.

## Flow health hard rules
- **The flow engine (`src/lib/flows/`) is pure and clock-injected**: no I/O, no framework or Prisma imports, and never `Date.now()` / `new Date()` without an argument inside it; the caller passes `now`. Same evaluation input → same statuses (FH §11).
- **Every flow instance change writes a `FlowTransition`** with from/to status and tier and a reason, in the same transaction as the change.
- **Flow instances never close or disappear without a recorded reason** (completed, cancelled, timed out, triage accepted…), not even on retention clean-up without an audit record.
- **Never guess real-system column names** (Ascend, Vertrax, SmartDrops): use only what `docs/flow-health-schema-notes.md` marks as confirmed; anything else is an open question for the user.
- Every FH §8 action is audited; every FH §9 route joins the route authorization test.

## Project layout (target)
```
src/
  app/                      # Next.js routes (UI + /api)
  components/               # UI components (ConnectionForm, ScheduleForm, StatusBadge, DefectTable…)
  lib/
    authz/                  # P2 §4: permissions matrix, getActor, can, requirePermission, member rules
    repos/                  # P2 §4: actor-scoped data access (only place routes get data from)
    audit/                  # P2 §6
    env.ts  logger.ts  crypto.ts  db.ts (Prisma client)
    sql-parser/             # SPEC §5
    compare/                # SPEC §8.2–8.3
    connectors/             # SPEC §6 (postgres, mysql, mssql, snowflake, oracle, ssh-tunnel)
    runs/                   # SPEC §8.1
    jobs/                   # pg-boss, schedules, recovery, retention (SPEC §7)
    schedule.ts             # UI config ↔ cron (SPEC §7.1)
  instrumentation.ts        # starts worker
prisma/                     # schema + migrations
fixtures/                   # seeded source/target DBs + checks + expected.json
docker/entrypoint.sh
infra/ecs-task-definition.json
docs/deploy-aws.md  docs/snowflake-setup.md  docs/decisions.md
docs/entra-setup.md  docs/roles-and-permissions.md  docs/break-glass.md  docs/data-handling.md   # Phase 2
```

## Commands (create these npm scripts)
| Command | Purpose |
|---------|---------|
| `npm run dev` | Next.js dev server (worker included) |
| `npm test` | Vitest unit tests |
| `npm run test:integration` | Tests against docker-compose fixtures |
| `npm run lint` | ESLint + `tsc --noEmit` |
| `npm run build` | Production build |
| `npm run dvt:seed-demo` | Create a demo project pointing at fixtures |
| `docker compose up -d` | Start app DB + fixture DBs + SSH server |
| `npm run test:e2e` | Playwright end-to-end tests (Phase 2, test auth bypass) |

## Conventions
- TypeScript strict; zod at every API boundary; shared schemas in `src/lib/validation/`.
- Server-only modules import `'server-only'`.
- Route handlers return `{ error: { code, message } }` on failure with proper HTTP status.
- UI: shadcn/ui components, Tailwind, status badges always include text (not color only).
- Commit messages: `feat(scope): …`, `fix(scope): …`, `test(scope): …`.
