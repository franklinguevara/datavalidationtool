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

## Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Next.js dev server (worker included) |
| `npm test` | Vitest unit tests |
| `npm run test:integration` | Tests against docker-compose fixtures (SQL Server tests skip unless the `mssql` profile is up; Snowflake suite skips without `SNOWFLAKE_TEST_*` — load `fixtures/snowflake/setup.sql` first) |
| `npm run test:e2e` | Playwright end-to-end journeys (test auth bypass; needs `docker compose up -d`) |
| `npm run lint` | ESLint + `tsc --noEmit` |
| `npm run build` | Production build |
| `npm run dvt:seed-demo` | Create/refresh demo workspaces pointing at the fixtures (PG→PG, PG→MySQL, PG via SSH→PG, MySQL→PG, and a three-monitor workspace), each with the example rule set |
| `npm run dvt:run -- "<project name or id>" ["<monitor>"]` | Run a monitor headless (no queue; the project's first monitor by default) and print the result |

## Fixture ports (host)

| Service | Port | Notes |
|---------|------|-------|
| app-db (DVT's own DB) | 5433 | `dvt` / `dvt_app_pw` |
| fixture-source-pg | 5434 | db `dvt_source`, read-only user `dvt_reader` |
| fixture-target-pg | 5435 | db `dvt_target`, read-only user `dvt_reader` |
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
| `docs/roles-and-permissions.md` | What each role can do, member rules, permission names (for BU Owners/Admins) |
| `docs/break-glass.md` | The emergency account: setup, sign-in, password rotation, authenticator replacement |
| `docs/data-handling.md` | What is stored, retention, secrets, personal data |
| `docs/snowflake-setup.md` | Snowflake service user, read-only role, warehouse |
| `docs/oracle-setup.md` | Oracle read-only user, connection settings, how Oracle values compare |
| `docs/decisions.md` | Implementation decisions (D-xxx) |
