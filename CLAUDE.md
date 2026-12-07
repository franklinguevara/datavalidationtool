# CLAUDE.md — Data Validation Tool (DVT)

You are building **DVT**, an internal tool that validates data after a database migration by running paired SQL checks against a source and a target database, comparing the results, and reporting every mismatch.

## Source of truth
- `SPEC.md` — what to build. Section numbers (e.g., "SPEC §8.2") are referenced everywhere.
- `BUILD_PLAN.md` — the order to build it in, with a checkpoint per phase.
- `examples/` — sample checks files showing the `.sql` format (SPEC §5).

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
- Check the installed version's docs for Next.js, Prisma and pg-boss APIs — these change between majors.

## Project layout (target)
```
src/
  app/                      # Next.js routes (UI + /api)
  components/               # UI components (ConnectionForm, ScheduleForm, StatusBadge, DefectTable…)
  lib/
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

## Conventions
- TypeScript strict; zod at every API boundary; shared schemas in `src/lib/validation/`.
- Server-only modules import `'server-only'`.
- Route handlers return `{ error: { code, message } }` on failure with proper HTTP status.
- UI: shadcn/ui components, Tailwind, status badges always include text (not color only).
- Commit messages: `feat(scope): …`, `fix(scope): …`, `test(scope): …`.
