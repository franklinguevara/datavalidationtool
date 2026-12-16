# DVT — Data Validation Tool

Validates data after a migration: runs paired, read-only SQL checks against a **source** and a **target**
database (PostgreSQL, MySQL/MariaDB, SQL Server, Snowflake, Oracle), compares the results and reports every
difference with a tier. See `SPEC.md` (Phase 1), `SPEC_PHASE2.md` (Phase 2: Entra sign-in, business units, roles,
audit log, report annotation and saved views) and `SPEC_MONITORS_AND_RULES.md` (monitors and rules) for the
specification and `docs/decisions.md` for implementation decisions.

**Phase 2 in short:** people sign in with Microsoft Entra ID; everything lives in **business units** with roles
(Owner, Admin, Maintainer, Reader; `docs/roles-and-permissions.md`); every change is in the **audit log**; reports can
be commented, accepted (with rules for future runs), signed off, deleted and restored; **saved views** follow results
across runs and projects.

**Monitors and rules in short:** a project is a **workspace** holding connections, query sets (checks files) and rule
sets once. **Monitors** pick a source and target connection, a query set and a rule set, and run on their own schedule,
after other monitors, or by hand, optionally over a **time window** (`{{window_start}}`/`{{window_end}}`, always bind
parameters) and after a **freshness check**. Each connection allows at most 1–3 DVT queries at once, across every
monitor and worker. A **rule set** (YAML) gives every difference a tier, **Expected**, **Review** or **Extreme**, and
the run status follows the worst tier. Analysts set tiers with a reason; consistent decisions become **rule
suggestions** that a person accepts into the rule set. Guides: `docs/monitors.md`, `docs/rules.md`.

**Flow health in short** (`SPEC_FLOW_HEALTH.md`): a project is either **Migration validation** (the monitors above)
or **Parallel environment**, chosen when it is created. A parallel environment project also follows business
processes, such as fuel orders, through the system of record (Ascend) and the parallel system (Vertrax). A **flow**
(YAML) names the stages, their time limits and the key map that links each order's IDs across systems. A flow monitor
gives every order a status (Healthy, Delayed, Diverged, Broken, Completed, Cancelled), shown on the **Flow board** and
on each order's timeline. Broken and Diverged orders get **triage** items (owner, cause, a one-business-day due
date), and **Readiness** turns go-live criteria into pass/fail evidence per region, exportable as CSV or PDF. The Flow
board, Flows, Triage and Readiness tabs appear **only on parallel environment projects**. Guides: `docs/flows.md`,
`docs/parallel-environment.md`.

## Quick start (local)

Prerequisites: Node.js ≥ 22, Docker with Compose v2.

```bash
cp .env.example .env
# fill the secrets (or edit .env):
sed -i "s|^DVT_ENCRYPTION_KEY=.*|DVT_ENCRYPTION_KEY=$(openssl rand -base64 32)|; s|^BETTER_AUTH_SECRET=.*|BETTER_AUTH_SECRET=$(openssl rand -base64 32)|; s|^DVT_BREAKGLASS_INITIAL_PASSWORD=.*|DVT_BREAKGLASS_INITIAL_PASSWORD=$(openssl rand -base64 24)|" .env

npm install
docker compose up -d            # app DB + fixture DBs + SSH bastion
npx prisma migrate dev          # create DVT tables
npm run dev                     # http://localhost:3000 (worker included)
curl localhost:3000/api/health  # {"status":"ok","db":"ok","worker":"running"}
```

Optional SQL Server fixture: `docker compose --profile mssql up -d`.

## First sign-in

Every local install has its own app DB, so each teammate sets up their own admin account. Without an Entra app
registration (the usual case on a laptop), you sign in with the **emergency admin** (break-glass) account, which is a
System Admin and sees every business unit.

1. **Have the values in `.env`** (the `sed` line in Quick start fills the password):
   ```bash
   grep -E '^DVT_BREAKGLASS_(USERNAME|INITIAL_PASSWORD|ENABLED)=' .env
   ```
   `DVT_BREAKGLASS_USERNAME` defaults to `breakglass`, the initial password must be at least 16 characters, and
   `DVT_BREAKGLASS_ENABLED` must be `true`.
2. **Start the app** (`npm run dev`). On first boot it creates the account from those values; the log says
   `break-glass account created`. The account is created only once: changing `.env` later does not change it.
3. **Open http://localhost:3000/login → Emergency admin sign-in** (or go straight to http://localhost:3000/login/admin)
   and enter the username and the initial password.
4. **Set a new password** (at least 16 characters). Keep it in your password manager; the initial one stops working.
5. **Enroll an authenticator app** (Microsoft Authenticator, Google Authenticator, 1Password…): add the setup key
   shown on screen as a time-based (TOTP) account, then enter the 6-digit code.
6. You land on the start page. From now on sign-in is **username → password → 6-digit code**.

Then:

- **See data:** `npm run dvt:seed-demo` creates demo projects (pointing at the fixtures) in the **Default** business
  unit. Run one from its project page.
- **Your own projects:** create a business unit in **Admin → Business units**, or use **Default**.

Good to know:

- Emergency sessions last at most **1 hour**, and every sign-in is in the audit log with severity HIGH.
- 5 wrong attempts in 15 minutes lock sign-in for 15 minutes.
- **Lost the authenticator (local dev):** reset it, then sign in with your password and enroll again:
  ```bash
  docker compose exec app-db psql -U dvt -d dvt -c "DELETE FROM \"twoFactor\" WHERE \"userId\" = (SELECT id FROM \"user\" WHERE \"authType\" = 'LOCAL'); UPDATE \"user\" SET \"twoFactorEnabled\" = false WHERE \"authType\" = 'LOCAL';"
  ```
- **Forgot the password (local dev only, never on a shared server):** delete the account and restart `npm run dev`;
  it is created again from `DVT_BREAKGLASS_INITIAL_PASSWORD` and you start again at step 3:
  ```bash
  docker compose exec app-db psql -U dvt -d dvt -c "DELETE FROM \"user\" WHERE \"authType\" = 'LOCAL';"
  ```
- **Microsoft sign-in** (shared or production installs): fill `ENTRA_*` and `DVT_BOOTSTRAP_SYSTEM_ADMIN_OID`
  (`docs/entra-setup.md`). People must be assigned to the DVT app in Entra; after their first Microsoft sign-in they
  see *No access yet* until a BU Owner/Admin adds them (**Members → Add member**, `docs/roles-and-permissions.md`).
- Full details of the emergency account: `docs/break-glass.md`.

## Try flow health locally

Uses three synthetic databases that stand in for Ascend, SmartDrops (the key map) and the Vertrax parallel tenant. **Their
table and column names are invented**; they are not the real systems' schemas. Allow about 10 minutes, after
[Quick start](#quick-start-local) and [First sign-in](#first-sign-in).

1. **Start the fixture databases** (already running if you did `docker compose up -d`):
   ```bash
   docker compose up -d fixture-source-pg fixture-target-pg
   ```
2. **Check that the flow data are there.** You should get `17`:
   ```bash
   docker exec -e PGPASSWORD=src-Reader-pw-7f3a dvt-fixture-source-pg-1 \
     psql -h localhost -U dvt_reader dvt_source -Atc "SELECT count(*) FROM flow_smartdrops.orders"
   ```
   If you get *relation does not exist* or a smaller number, your fixture volumes are older than the flow data
   (Postgres loads `fixtures/*/` only when a volume is created). Reload just the flow schemas:
   ```bash
   docker exec -i dvt-fixture-source-pg-1 psql -q -U fixture_admin dvt_source -c 'DROP SCHEMA IF EXISTS flow_ascend, flow_smartdrops CASCADE; DROP FUNCTION IF EXISTS public.flow_h(numeric);'
   docker exec -i dvt-fixture-source-pg-1 psql -q -U fixture_admin dvt_source < fixtures/source/02_flows_ascend_smartdrops.sql
   docker exec -i dvt-fixture-target-pg-1 psql -q -U fixture_admin dvt_target -c 'DROP SCHEMA IF EXISTS flow_vertrax CASCADE; DROP FUNCTION IF EXISTS public.flow_h(numeric);'
   docker exec -i dvt-fixture-target-pg-1 psql -q -U fixture_admin dvt_target < fixtures/target/04_flows_vertrax.sql
   ```
   (Container names are `dvt-…-1` when the repository folder is called `DVT`; check yours with `docker ps`.)
3. **Bring your app DB up to date** after pulling: `npx prisma migrate dev`, then restart `npm run dev`.
4. **Create the demo project and replay the test clock:**
   ```bash
   npm run dvt:seed-flow-demo
   ```
   It prints one line per run and ends with `orders: HEALTHY 4, DIVERGED 1, BROKEN 5, COMPLETED 7`. The runs say
   FAILED because some scenarios are broken on purpose.
5. **Look at it:** open **Projects → Demo: parallel environment (fuel orders, synthetic)**. It opens on the **Flow board**:
   - KPIs: Healthy 4, Diverged 1, Broken 3 open, Overdue triage 7. Choose a KPI to filter the list.
   - **Stages**: Ascend vs Vertrax per stage. Choose a red (missing) bar to list those orders.
   - **Orders**: set *Show* to *All orders* to see the completed ones too. Open **K5** (totals differ), **K9** (placeholder
     driver, value difference), **K2** (never created in Vertrax) and **K10** (clean, completed in both).
   - **Flows** tab: the flow YAML, its stage diagram and versions.
   - **Triage** tab: one item per order that went Broken or Diverged, with owner, cause and a one-business-day due
     date (all overdue: the test clock is in the past). Filter by *region* and assign several at once. **K17** broke
     at 52 h (no Vertrax order ID yet) and is Healthy at 54 h, so it shows *Ready to resolve*.
   - **Readiness** tab: the go-live criteria per region (`by: [region]`, 30-day window). Every region fails at first;
     **Darwin** fails only on overdue review. Open K17, set its triage status to *Resolved* and save: Darwin passes,
     while the project stays *Not ready*. Export the result as CSV or PDF (audited). Edit the criteria at the bottom.
   - **Settings → Triage settings**: workdays, holidays and whether Delayed orders also open triage.
6. **New orders, live:** `npm run dvt:demo-live` moves the test clock 2 h on, adds 4 new orders (one with a problem) and
   runs the monitor; refresh the board to see them arrive and, over the next ticks, move through the stages.
   `-- --every 60` keeps doing it every minute until Ctrl+C. Options and scenarios: `fixtures/flows/README.md` §4b.
7. **Start over** whenever you like: `npm run dvt:seed-flow-demo -- --fresh` (deletes the demo project, audited,
   removes live orders and rebuilds it). `-- --all` also runs the last test hour (80 h), where every order ends or
   times out.

The data sit on a test clock (1–4 Dec 2026), so the monitor is manual. To run it yourself, use **Run now → custom
window** with the window **ending** at the hour to test, for example `2026-12-02 02:00 UTC` for hour 26. Building the same
project by hand in the UI, what each order K1–K17 tests, the connection details and how to add scenarios:
**`fixtures/flows/README.md`**.

Automated checks over the same data: `npx vitest run --project integration test/integration/flows.test.ts` and
`npx playwright test e2e/flows.spec.ts` (after `npm run build`; see `npm run test:e2e`).

**No Flow board or Flows tab on a project?** It is a *Migration validation* project (every project made before flow
health, including the `dvt:seed-demo` ones). A System Admin can switch it in **Settings → Project type** (audited).
Teammates who are not System Admins create a new project and choose **Parallel environment**.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Next.js dev server (worker included) |
| `npm test` | Vitest unit tests |
| `npm run test:integration` | Tests against docker-compose fixtures (SQL Server tests skip unless the `mssql` profile is up; Snowflake suite skips without `SNOWFLAKE_TEST_*` — load `fixtures/snowflake/setup.sql` first) |
| `npm run test:e2e` | Playwright end-to-end journeys (test auth bypass; needs `docker compose up -d`) |
| `npm run lint` | ESLint + `tsc --noEmit` |
| `npm run build` | Production build |
| `npm run dvt:seed-flow-demo` | Create the flow health demo (parallel environment, synthetic fuel orders) and replay the test clock; `--fresh`, `--all` |
| `npm run dvt:demo-live` | Flow demo, live: advance the test clock, add new synthetic orders and run the flow monitor; `--every <s>`, `--orders`, `--problems`, `--hours`, `--scenario`, `--no-run`, `--reset` |
| `npm run dvt:seed-demo` | Create/refresh demo workspaces pointing at the fixtures (PG→PG, PG→MySQL, PG via SSH→PG, MySQL→PG, and a three-monitor workspace), each with the example rule set |
| `npm run dvt:run -- "<project name or id>" ["<monitor>"]` | Run a monitor headless (no queue; the project's first monitor by default) and print the result |

## Fixture ports (host)

| Service | Port | Notes |
|---------|------|-------|
| app-db (DVT's own DB) | 5433 | `dvt` / `dvt_app_pw` |
| fixture-source-pg | 5434 | db `dvt_source`, read-only user `dvt_reader`; flow schemas `flow_ascend`, `flow_smartdrops` |
| fixture-target-pg | 5435 | db `dvt_target`, read-only user `dvt_reader`; flow schema `flow_vertrax` |
| fixture-target-mysql | 3307 | db `dvt_target`, read-only user `dvt_reader` |
| fixture-mssql (profile `mssql`) | 14330 | db `dvt_target`, login `dvt_reader` |
| fixture-ssh | 2222 | user `dvt`, key `fixtures/ssh/id_ed25519`; reaches `fixture-source-pg:5432` |

Fixture passwords are in the seed files under `fixtures/`; they are test-only.

## Docker image

```bash
docker build --platform linux/amd64 -t dvt .   # --platform matters on Apple Silicon (Fargate is amd64)
docker compose up dvt                          # app DB + DVT container on http://localhost:3000
```

- Behind a TLS-inspecting proxy (Zscaler), copy its root CA into `docker/certs/` first (`docker/certs/README.md`).
- The container runs `prisma migrate deploy`, then the server, as non-root user `nextjs`; health check `/api/health`.
- Sign-in: Microsoft Entra ID (set `ENTRA_*` in `.env`, docs/entra-setup.md) and the break-glass account at `/login/admin` (`DVT_BREAKGLASS_USERNAME` / `DVT_BREAKGLASS_INITIAL_PASSWORD`, docs/break-glass.md)
  in `.env`. Inside the container the fixtures are reached by service name (`fixture-source-pg:5432`,
  `fixture-target-pg:5432`, `fixture-target-mysql:3306`, SSH `fixture-ssh:2222`), not `localhost`.
- Stop `npm run dev` first (both use port 3000 and the same app DB), or set `DVT_PORT`.

## Documentation

| Doc | For |
|-----|-----|
| `docs/deploy-aws.md` | ECS Fargate, RDS, Secrets Manager, HTTPS ALB, egress to Microsoft |
| `docs/entra-setup.md` | Entra app registration, permissions, admin consent, assignment, directory sync |
| `docs/monitors.md` | Designing monitors: schedules, time windows, chaining, freshness checks, connection slots |
| `docs/rules.md` | Rule set YAML reference: scopes, transforms, numeric conditions, ordering, suggestions |
| `docs/flows.md` | Writing a flow: key map, stages, endings, health rules, setting up a flow monitor |
| `docs/parallel-environment.md` | Running a parallel run: board, daily triage, readiness evidence, who can do what, troubleshooting |
| `examples/reference-data-sync/` | Hourly reference data monitor (customers, locations, equipment) with its rule set; placeholders until the schema questions are answered |
| `docs/roles-and-permissions.md` | What each role can do, member rules, permission names (for BU Owners/Admins) |
| `docs/break-glass.md` | The emergency account: setup, sign-in, password rotation, authenticator replacement |
| `docs/data-handling.md` | What is stored, retention, secrets, personal data |
| `docs/snowflake-setup.md` | Snowflake service user, read-only role, warehouse |
| `docs/oracle-setup.md` | Oracle read-only user, connection settings, how Oracle values compare |
| `docs/decisions.md` | Implementation decisions (D-xxx) |
