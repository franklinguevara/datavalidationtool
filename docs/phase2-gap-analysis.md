# Phase 2 gap analysis

Stage P2.0. Phase 1 (commit `d1c519f`, branch `main`) compared with `SPEC_PHASE2.md` ("P2 §n"). Phase 1 has **no server actions** (`grep "use server"` finds none): every mutation goes through a route handler, so the route table below covers every write path.

Legend for "Phase 2 permission": the permission from P2 §1.2 checked with `requirePermission`, and how the scope (`buId`, `projectId`) is resolved **from the database**.

## 1. Cross-cutting gaps

| Area | Phase 1 today | Phase 2 needs | Size |
|------|---------------|---------------|------|
| Identity | One shared Basic Auth login (`src/proxy.ts`, `src/lib/auth.ts`, D-036/D-037); no user records | Better Auth with Entra (single tenant) + break-glass local account with TOTP; DB sessions with idle/absolute timeouts (P2 §3) | L |
| Authorization | None: anyone past Basic Auth can do everything | `src/lib/authz` (matrix, `getActor`, `can`, `requirePermission`), 404 outside reach, 403 inside (P2 §4) | L |
| Data access | Prisma imported directly by 3 routes (`connections/test`, `projects/[id]/runs`, `health`) and by `src/lib/projects/service.ts`, `runs/*`, `jobs/*`, `demo/seed.ts` | Prisma only in `src/lib/repos/**` and `src/lib/jobs/**`, enforced by ESLint `no-restricted-imports`; scoped list helpers (P2 §4 rule 4) | M |
| Tenancy | No BU; `Project.name` is globally unique | `BusinessUnit`, `BuMembership`, `ProjectAccess`; every project in one BU; Default BU migration (P2 §2, §7) | M |
| URLs | `/`, `/projects/new`, `/projects/[id]`, `/projects/[id]/runs/[runId]` | `/bu/[slug]/…` for everything; Phase 1 URLs redirect to the Default BU equivalent (P2 §8.1) | M |
| Audit | Only pino logs; nothing user-attributed | `AuditEvent` written in the same transaction as each change, also to stdout; UI + CSV (P2 §6) | L |
| Reports | Read + export only; hard delete by retention | Acceptance (+ rules), effective vs raw status, comments, sign-off, soft delete/restore/purge (P2 §5.2–5.3) | L |
| Saved views | — | `SavedView` + 5 widgets + CSV/print (P2 §5.4) | M |
| Admin | — | `/admin`: BUs, users, system admins, deleted reports, audit, status (P2 §8.3) | M |
| Directory | — | Graph client-credentials, people picker, daily sync job (P2 §3.4) | M |
| Security headers / rate limits | None beyond Basic Auth | HSTS, CSP, nosniff, Referrer-Policy, frame-ancestors; limits on sign-in, directory search, exports (P2 §10) | S |
| Config | `DVT_AUTH_USER/PASSWORD/DISABLED` | Removed; new `BETTER_AUTH_*`, `ENTRA_*`, `DVT_BREAKGLASS_*`, session and retention vars (P2 §11) | S |
| Tests | Unit + integration call route handlers directly, no identity | Test-only auth bypass (`NODE_ENV=test` + `DVT_TEST_AUTH=true`), authorization matrix test with route discovery, IDOR tests, Playwright E2E (P2 §12) | L |
| Docs / infra | `deploy-aws.md` assumes Basic Auth, HTTP ALB allowed | HTTPS ALB, new secrets, outbound to `login.microsoftonline.com` / `graph.microsoft.com`; new `entra-setup.md`, `roles-and-permissions.md`, `break-glass.md`, `data-handling.md` | S |

## 2. API routes (every Phase 1 route handler)

| Route | Phase 1 behavior | Phase 2 permission and scope source | Other gaps |
|-------|------------------|--------------------------------------|------------|
| `GET /api/health` | Public; DB + worker check | Stays public (P2 §3.5) | Must not reveal auth config |
| `GET /api/projects` | All projects | `project:read`; `?bu=slug` → BU looked up by slug, then `listProjectsForActor` (Readers: assigned only) | Missing BU param; filter |
| `POST /api/projects` | Creates project | `project:create` on body `buId`, verified against the actor's memberships | Name uniqueness per BU; audit `project.created`, `checks.fileUploaded` |
| `GET /api/projects/[id]` | Project detail incl. check SQL | `project:read`, BU from the project row | Readers: no check SQL, no schedule edit data (P2 §1.3 note); connection summary needs `connection:readSummary` |
| `PATCH /api/projects/[id]` | Edit name/description/schedule/enabled | `project:update` | Audit `project.updated` (field diff), `schedule.updated` |
| `DELETE /api/projects/[id]` | Hard delete with history | `project:delete` | Audit `project.deleted` |
| `PUT /api/projects/[id]/connections/[role]` | Save connection | `project:update` | Audit `connection.updated` (secrets as "changed") |
| `POST /api/projects/[id]/connections/[role]/sql` | Upload checks file | `project:update` | Audit `checks.fileUploaded` |
| `PATCH /api/projects/[id]/checks/[checkId]` | Toggle check | `project:update`; check must belong to the project (already enforced) | Audit `check.toggled` |
| `GET /api/projects/[id]/runs` | Paged history | `report:read` | Hide soft-deleted runs; filter "signed-off only" |
| `POST /api/projects/[id]/runs` | Run now (202/409/422) | `report:run` | Record `triggeredByUserId`; audit `run.started` |
| `GET /api/runs/[runId]` | Run detail | `report:read`, project/BU from the run row; soft-deleted → 404 | Effective + raw status, sign-off, acceptance counts |
| `GET /api/runs/[runId]/checks/[checkResultId]/defects` | Paged defects | `report:read`; check result must belong to the run | Defect status/acceptance fields |
| `GET /api/runs/[runId]/defects.csv` | Streamed CSV | `report:export` | Rate limit 10/min/user; audit `report.exported`; acceptance columns; sign-off |
| `GET /api/runs/[runId]/report.json` | Streamed JSON | `report:export` | Same as CSV |
| `POST /api/connections/test` | Tests unsaved settings; with `projectId`+`role` merges stored secrets | `connection:test`: with `projectId` → BU from the project; without (new project form) → requires a target `buId` in the body, verified against the actor | **Conflict C-3** below |
| `POST /api/sql/parse` | Parses a `.sql` file (no DB access) | Session + `project:create` or `project:update` in at least one BU | No resource scope (pure function) |
| `POST /api/schedule/preview` | Cron preview (no DB access) | Same as `sql/parse` | — |

New endpoints (P2 §9): `/api/me`, `/api/bus[/:id[/owner|/members[/:memberId]|/views]]`, `/api/directory/users`, `/api/admin/users[/:id]`, `/api/admin/system-admins/transfer`, `/api/admin/runs/:id/restore`, `/api/projects/:id/move`, `/api/projects/:id/acceptance-rules[/:ruleId]`, `/api/runs/:id/defects/accept|unaccept`, `/api/runs/:id/sign-off`, `DELETE /api/runs/:id`, `/api/runs/bulk-delete`, `/api/check-results/:id/comments`, `/api/comments/:id`, `/api/views/:id[/data|/export.csv]`, `/api/audit[/export.csv]`, `/api/auth/*` (Better Auth).

## 3. Pages

| Page | Phase 1 | Phase 2 |
|------|---------|---------|
| `/` (projects list) | All projects, enable toggle | Redirects to last-used / only BU / BU picker; list moves to `/bu/[slug]/projects` (Readers: assigned only; "New project" needs `project:create`; toggle needs `project:update`) |
| `/projects/new` | New project form | `/bu/[slug]/projects/new`, `project:create`; old URL → Default BU |
| `/projects/[id]` | Overview, DB cards, checks (with SQL), schedule, runs | `/bu/[slug]/projects/[id]`, `project:read`; slug must match the project's BU (else 404); Reader read-only view (no SQL, no edit/test/run buttons); tabs "Accepted differences" and Readers panel; runs multi-select + bulk delete |
| `/projects/[id]/runs/[runId]` (+ `?print=1`) | Report, filters, exports, print | `/bu/[slug]/projects/[id]/runs/[runId]`, `report:read`; run must belong to the project; effective/raw status, sign-off, accept/unaccept, comments, delete; export buttons need `report:export` |
| `error.tsx`, `not-found.tsx`, `loading.tsx` | Generic | Unchanged; add `/login`, `/login/admin`, `/no-access`, `/bu/[slug]/{members,views,views/[id],audit}`, `/admin/{bus,users,system-admins,deleted-reports,audit,status}` |
| Layout top bar | Product name | BU switcher, user menu, break-glass banner for the Entra System Admin |

Server components call `src/lib/projects/service.ts` directly; they must go through the same actor-aware repository functions as the routes (P2 §4 rule 5), not only hide buttons.

## 4. Background jobs

| Job | Phase 2 change |
|-----|----------------|
| `run-project` (scheduled + manual) | Runs as the system actor; apply acceptance rules to new defects; compute raw + effective status; audit `run.started`/`run.completed` (actor `system` for scheduled) |
| `dvt-maintenance` (stale recovery + retention) | Retention audited as `system`; skip runs already soft-deleted; new purge of soft-deleted runs after `DVT_DELETED_REPORT_RETENTION_DAYS`; audit retention `DVT_AUDIT_RETENTION_DAYS` with one `audit.purged` event |
| New: Entra sync | `DVT_ENTRA_SYNC_CRON`, Graph `$batch`, disable + delete sessions |
| New: break-glass bootstrap | On boot: create the local account if missing; bootstrap the Entra System Admin from `DVT_BOOTSTRAP_SYSTEM_ADMIN_OID` |

## 5. Conflicts with Phase 1 (and how this branch resolves them)

| # | Conflict | Resolution |
|---|----------|------------|
| C-1 | `Project.name` is globally unique (SPEC §10); with BUs two teams may reasonably use the same name, and a global check would leak other BUs' project names through a 409. | Unique per BU (`@@unique([buId, name])`). Reversible migration. Recorded as a decision. |
| C-2 | Basic Auth (D-036) and the startup guard for "production without auth" (D-037) are replaced. | Proxy checks for a session cookie and redirects/401s; real validation happens in `getActor`. The startup guard now requires the Better Auth/Entra variables in production and refuses `DVT_TEST_AUTH` outside `NODE_ENV=test`. |
| C-3 | `POST /api/connections/test` works without a project (new-project form), so it has no BU to scope `connection:test`. | Body gains `buId` for unsaved connections (checked against the actor); saved connections take the BU from the project. |
| C-4 | P2 §4 rule 4 bans Prisma outside `src/lib/repos/**` and `src/lib/jobs/**`, but Phase 1 queries live in `src/lib/projects/service.ts` and `src/lib/runs/*` (execute, create, export). | Move queries into `src/lib/repos/`; `runs/execute-run.ts`, `create-run.ts` and `demo/seed.ts` are worker/CLI code and are added to the allow-list together with `jobs`. Route handlers and pages never import Prisma. |
| C-5 | Phase 1 run retention hard-deletes runs; P2 adds soft delete. | Retention keeps hard-deleting by age (now audited). Soft-deleted runs are purged by the new retention window, whichever comes first. |
| C-6 | `Run.status` meaning changes to "effective status" (P2 §5.2). Phase 1 code that sets status (worker, stale recovery, overlap SKIPPED) must also set `rawStatus`. | Both columns written together in one helper; backfill `rawStatus = status`. |
| C-7 | Phase 1 integration tests call route handlers without identity. | Run them through the test auth bypass as a System Admin, so all Phase 1 tests keep passing (acceptance criterion 11). |
| C-8 | Phase 1 run snapshots and exports have no BU or user fields. | Not rewritten; BU comes from the project at read time. Exports gain acceptance and sign-off columns (new format version `dvt-run-report/v2`; CSV adds columns at the end). |
| C-9 | `BUILD_PLAN_PHASE2.md` is referenced but was not provided. | `BUILD_PLAN_PHASE2.md` is drafted from P2 §12–13 with one checkpoint per stage; replace it if the team has its own. |
| C-10 | The AWS deployment (Phase 6) is not live yet and assumes an HTTP ALB with Basic Auth. | `deploy-aws.md` is updated for HTTPS + Entra before anyone deploys Phase 2; the Phase 1 image can still be deployed from `main`. |

## 6. Risks

- **Better Auth + Prisma 7 (`prisma-client` generator, driver adapter):** must be checked against the installed versions before the data model stage; the Better Auth `user` table becomes DVT's user table (P2 §7).
- **No Entra tenant for automated tests:** all automated tests use the test-only bypass; the Microsoft sign-in path is covered by unit tests of the profile/claims mapping and the manual checklist (P2 §12).
- **Authorization regressions:** mitigated by the matrix test that discovers routes from the filesystem and fails when a route has no row.
