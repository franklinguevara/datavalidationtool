# DVT — Data Validation Tool

Validates data after a migration: runs paired, read-only SQL checks against a **source** and a **target**
database (PostgreSQL, MySQL/MariaDB, SQL Server, Snowflake), compares the results and reports every defect.
See `SPEC.md` for the full specification and `docs/decisions.md` for implementation decisions.

## Quick start (local)

Prerequisites: Node.js ≥ 22, Docker with Compose v2.

```bash
cp .env.example .env
# fill DVT_ENCRYPTION_KEY:
echo "DVT_ENCRYPTION_KEY=$(openssl rand -base64 32)" >> .env

npm install
docker compose up -d            # app DB + fixture DBs + SSH bastion
npx prisma migrate dev          # create DVT tables
npm run dev                     # http://localhost:3000 (worker included)
curl localhost:3000/api/health  # {"status":"ok","db":"ok","worker":"running"}
```

Optional SQL Server fixture: `docker compose --profile mssql up -d`.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Next.js dev server (worker included) |
| `npm test` | Vitest unit tests |
| `npm run test:integration` | Tests against docker-compose fixtures (SQL Server tests skip unless the `mssql` profile is up; Snowflake suite skips without `SNOWFLAKE_TEST_*` — load `fixtures/snowflake/setup.sql` first) |
| `npm run lint` | ESLint + `tsc --noEmit` |
| `npm run build` | Production build |
| `npm run dvt:seed-demo` | Create/refresh demo projects pointing at the fixtures (PG→PG, PG→MySQL, PG via SSH→PG) |
| `npm run dvt:run -- "<project name or id>"` | Run a project headless (no queue) and print the result |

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

Deployment: `docs/deploy-aws.md` (ECS Fargate, RDS, Secrets Manager, ALB) and `docs/snowflake-setup.md`
(service user, read-only role, warehouse).
